import type { Approval, ApprovalKind, ApprovalStatus, BudgetPayload, HirePayload } from "@keelboard/shared";
import { type Actor, SYSTEM } from "./actor.js";
import { transaction } from "./db.js";
import { HttpError, conflict, forbidden, notFound } from "./errors.js";
import { newId, nowIso } from "./ids.js";
import type { Store } from "./store.js";

type Row = Record<string, unknown>;

function toApproval(r: Row): Approval {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    kind: r.kind as ApprovalKind,
    status: r.status as ApprovalStatus,
    title: String(r.title),
    details: String(r.details),
    payload: JSON.parse(String(r.payload)),
    requestedByAgentId: r.requested_by_agent_id == null ? null : String(r.requested_by_agent_id),
    runId: r.run_id == null ? null : String(r.run_id),
    taskId: r.task_id == null ? null : String(r.task_id),
    decisionNote: r.decision_note == null ? null : String(r.decision_note),
    result: r.result == null ? null : JSON.parse(String(r.result)),
    createdAt: String(r.created_at),
    decidedAt: r.decided_at == null ? null : String(r.decided_at),
  };
}

type AgentActor = Extract<Actor, { type: "agent" }>;
const asAgent = (actor: Actor): AgentActor => {
  if (actor.type !== "agent") throw forbidden("only agents request approvals");
  return actor;
};

/**
 * Governed actions: an agent asks, the board decides. Approving applies the effect (hiring the agent, raising the
 * budget) in the same transaction, so a request is never approved without its effect.
 */
export class Approvals {
  constructor(private readonly store: Store) {}

  list(companyId: string, filter: { status?: ApprovalStatus; agentId?: string } = {}): Approval[] {
    this.store.getCompany(companyId);
    const where = ["company_id = ?"];
    const params: string[] = [companyId];
    if (filter.status) {
      where.push("status = ?");
      params.push(filter.status);
    }
    if (filter.agentId) {
      where.push("requested_by_agent_id = ?");
      params.push(filter.agentId);
    }
    return (
      this.store.db
        .prepare(
          `SELECT * FROM approvals WHERE ${where.join(" AND ")}
           ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT 200`,
        )
        .all(...params) as Row[]
    ).map(toApproval);
  }

  get(companyId: string, id: string): Approval {
    const row = this.store.db.prepare(`SELECT * FROM approvals WHERE id = ? AND company_id = ?`).get(id, companyId) as
      | Row
      | undefined;
    if (!row) throw notFound("approval");
    return toApproval(row);
  }

  private insert(
    companyId: string,
    actor: AgentActor,
    kind: ApprovalKind,
    fields: { title: string; details: string; payload: object; taskRef: string | null },
  ): Approval {
    const taskId = fields.taskRef ? this.store.resolveTask(companyId, fields.taskRef).id : null;
    const id = newId();
    transaction(this.store.db, () => {
      this.store.db
        .prepare(
          `INSERT INTO approvals (id, company_id, kind, status, title, details, payload, requested_by_agent_id, run_id, task_id, created_at)
           VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, companyId, kind, fields.title, fields.details, JSON.stringify(fields.payload), actor.agentId, actor.runId, taskId, nowIso());
      this.store.logActivity(companyId, actor, "approval.requested", "approval", id, { kind, title: fields.title });
    });
    this.store.bus.publish(companyId, { type: "approval.changed", approvalId: id });
    return this.get(companyId, id);
  }

  requestHire(
    companyId: string,
    input: Omit<HirePayload, "reportsTo"> & { reportsTo?: string | null; reason: string; taskId: string | null },
    actor: Actor,
  ): Approval {
    const agent = asAgent(actor);
    const reportsTo = input.reportsTo === undefined ? agent.agentId : input.reportsTo;
    if (reportsTo) this.store.getAgent(companyId, reportsTo);
    const payload: HirePayload = {
      name: input.name,
      title: input.title,
      reportsTo,
      instructions: input.instructions,
      model: input.model,
      budgetMonthlyUsd: input.budgetMonthlyUsd,
    };
    return this.insert(companyId, agent, "hire", {
      title: `Hire ${input.name} as ${input.title}`,
      details: input.reason,
      payload,
      taskRef: input.taskId,
    });
  }

  requestBudget(companyId: string, input: { toUsd: number; reason: string; taskId: string | null }, actor: Actor): Approval {
    const agent = asAgent(actor);
    const pending = this.list(companyId, { status: "pending", agentId: agent.agentId }).find((a) => a.kind === "budget");
    if (pending) throw conflict("you already have a budget request waiting for the board");
    const current = this.store.getAgent(companyId, agent.agentId);
    const payload: BudgetPayload = { agentId: agent.agentId, fromUsd: current.budgetMonthlyUsd, toUsd: input.toUsd };
    return this.insert(companyId, agent, "budget", {
      title: `Raise ${current.name}'s monthly budget to $${input.toUsd.toFixed(2)}`,
      details: input.reason,
      payload,
      taskRef: input.taskId,
    });
  }

  requestDecision(companyId: string, input: { title: string; details: string; taskId: string | null }, actor: Actor): Approval {
    return this.insert(companyId, asAgent(actor), "decision", {
      title: input.title,
      details: input.details,
      payload: {},
      taskRef: input.taskId,
    });
  }

  /** Approves or rejects a pending request; approving applies its effect. */
  decide(companyId: string, id: string, approve: boolean, note: string, actor: Actor): Approval {
    if (actor.type !== "board") throw forbidden("only the board decides approvals");
    const approval = this.get(companyId, id);
    if (approval.status !== "pending") throw conflict(`this request was already ${approval.status}`);
    const status: ApprovalStatus = approve ? "approved" : "rejected";

    transaction(this.store.db, () => {
      let result: Record<string, unknown> | null = null;
      if (approve && approval.kind === "hire") {
        const p = approval.payload as HirePayload;
        if (p.reportsTo) {
          try {
            this.store.getAgent(companyId, p.reportsTo);
          } catch {
            throw new HttpError(409, "the manager for this hire no longer exists");
          }
        }
        const hired = this.store.createAgent(companyId, { ...p }, actor);
        result = { agentId: hired.id };
      } else if (approve && approval.kind === "budget") {
        const p = approval.payload as BudgetPayload;
        this.store.updateAgent(companyId, p.agentId, { budgetMonthlyUsd: p.toUsd }, actor);
        result = { agentId: p.agentId, budgetMonthlyUsd: p.toUsd };
      }
      this.store.db
        .prepare(`UPDATE approvals SET status = ?, decision_note = ?, result = ?, decided_at = ? WHERE id = ?`)
        .run(status, note || null, result ? JSON.stringify(result) : null, nowIso(), id);
      this.store.logActivity(companyId, actor, `approval.${status}`, "approval", id, {
        kind: approval.kind,
        title: approval.title,
        note: note || null,
      });
      if (approval.taskId) {
        const verdict = approve ? "approved" : "rejected";
        this.store.createComment(
          companyId,
          approval.taskId,
          `The board ${verdict} the request "${approval.title}".${note ? `\n\nNote from the board: ${note}` : ""}`,
          SYSTEM,
        );
      }
    });
    const decided = this.get(companyId, id);
    this.store.bus.publish(companyId, { type: "approval.changed", approvalId: id });
    this.store.emitDomainEvent({ type: "approval.decided", approval: decided });
    return decided;
  }
}
