import type {
  ActivityEntry,
  Agent,
  Approval,
  Comment,
  Company,
  CreateAgentInput,
  CreateCompanyInput,
  CreateTaskInput,
  HireTeamInput,
  Run,
  RunEvent,
  RunStatus,
  Task,
  TaskCost,
  TaskDetail,
  TaskStatus,
  UpdateTaskInput,
} from "@keelboard/shared";
import { TERMINAL_TASK_STATUSES } from "@keelboard/shared";
import { type Actor, actorId, actorRunId } from "./actor.js";
import type { Bus } from "./bus.js";
import { type Db, transaction } from "./db.js";
import { checkTeamGraph } from "./designer.js";
import { badRequest, forbidden, notFound } from "./errors.js";
import { newId, nowIso } from "./ids.js";

type Row = Record<string, unknown>;

/** Changes the orchestrator reacts to (wake-ups). Emitted after the write commits. */
export type DomainEvent =
  | { type: "task.assigned"; task: Task; actor: Actor }
  | { type: "task.status_changed"; task: Task; from: TaskStatus; actor: Actor }
  | { type: "comment.created"; comment: Comment; task: Task; actor: Actor }
  | { type: "budget.changed"; companyId: string; actor: Actor }
  | { type: "agent.resumed"; agent: Agent; actor: Actor }
  | { type: "approval.decided"; approval: Approval };

const str = (v: unknown) => (v == null ? null : String(v));

function toCompany(r: Row): Company {
  return {
    id: String(r.id),
    name: String(r.name),
    prefix: String(r.prefix),
    mission: String(r.mission),
    budgetMonthlyUsd: r.budget_monthly_usd == null ? null : Number(r.budget_monthly_usd),
    createdAt: String(r.created_at),
  };
}

function toAgent(r: Row): Agent {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    name: String(r.name),
    title: String(r.title),
    reportsTo: str(r.reports_to),
    instructions: String(r.instructions),
    model: String(r.model),
    provider: (r.provider ?? "claude") as Agent["provider"],
    status: r.status as Agent["status"],
    pausedReason: (r.paused_reason ?? null) as Agent["pausedReason"],
    budgetMonthlyUsd: r.budget_monthly_usd == null ? null : Number(r.budget_monthly_usd),
    createdAt: String(r.created_at),
  };
}

function toTask(r: Row): Task {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    identifier: `${r.prefix}-${r.number}`,
    title: String(r.title),
    description: String(r.description),
    status: r.status as TaskStatus,
    assigneeAgentId: str(r.assignee_agent_id),
    parentId: str(r.parent_id),
    createdByType: r.created_by_type as Task["createdByType"],
    createdByAgentId: str(r.created_by_agent_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    completedAt: str(r.completed_at),
  };
}

function toComment(r: Row): Comment {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    taskId: String(r.task_id),
    authorType: r.author_type as Comment["authorType"],
    authorAgentId: str(r.author_agent_id),
    runId: str(r.run_id),
    body: String(r.body),
    createdAt: String(r.created_at),
  };
}

function toActivity(r: Row): ActivityEntry {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    actorType: r.actor_type as ActivityEntry["actorType"],
    actorId: str(r.actor_id),
    runId: str(r.run_id),
    action: String(r.action),
    entityType: String(r.entity_type),
    entityId: String(r.entity_id),
    details: JSON.parse(String(r.details)),
    createdAt: String(r.created_at),
  };
}

function toRun(r: Row): Run {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    agentId: String(r.agent_id),
    taskId: str(r.task_id),
    reason: String(r.reason),
    status: r.status as RunStatus,
    createdAt: String(r.created_at),
    startedAt: str(r.started_at),
    finishedAt: str(r.finished_at),
    exitCode: r.exit_code == null ? null : Number(r.exit_code),
    error: str(r.error),
    summary: str(r.summary),
    costUsd: r.cost_usd == null ? null : Number(r.cost_usd),
    provider: (r.provider ?? null) as Run["provider"],
    inputTokens: r.input_tokens == null ? null : Number(r.input_tokens),
    outputTokens: r.output_tokens == null ? null : Number(r.output_tokens),
  };
}

const TASK_SELECT = `SELECT t.*, c.prefix FROM tasks t JOIN companies c ON c.id = t.company_id`;

function derivePrefix(name: string): string {
  const letters = name.toUpperCase().replace(/[^A-Z0-9 ]/g, "");
  const words = letters.split(/\s+/).filter(Boolean);
  let prefix = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "");
  prefix = prefix.replace(/^[0-9]+/, "").slice(0, 4);
  if (prefix.length < 2) prefix = (prefix + "CO").slice(0, 2);
  return prefix;
}

export class Store {
  private listeners: Array<(e: DomainEvent) => void> = [];

  constructor(
    readonly db: Db,
    readonly bus: Bus,
  ) {}

  onDomainEvent(listener: (e: DomainEvent) => void): void {
    this.listeners.push(listener);
  }

  private emit(events: DomainEvent[]): void {
    for (const e of events) for (const l of this.listeners) l(e);
  }

  /** Lets modules built on the store (approvals) raise events the orchestrator reacts to. */
  emitDomainEvent(event: DomainEvent): void {
    this.emit([event]);
  }

  // ---------------------------------------------------------------- activity

  logActivity(
    companyId: string,
    actor: Actor,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown> = {},
  ): ActivityEntry {
    const entry: ActivityEntry = {
      id: newId(),
      companyId,
      actorType: actor.type,
      actorId: actorId(actor),
      runId: actorRunId(actor),
      action,
      entityType,
      entityId,
      details,
      createdAt: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO activity (id, company_id, actor_type, actor_id, run_id, action, entity_type, entity_id, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        companyId,
        entry.actorType,
        entry.actorId,
        entry.runId,
        action,
        entityType,
        entityId,
        JSON.stringify(details),
        entry.createdAt,
      );
    this.bus.publish(companyId, { type: "activity.added", activityId: entry.id });
    return entry;
  }

  listActivity(companyId: string, limit = 200): ActivityEntry[] {
    return (
      this.db
        .prepare(`SELECT * FROM activity WHERE company_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(companyId, limit) as Row[]
    ).map(toActivity);
  }

  /** Activity written by the runner (run started/finished), attributed to the system. */
  logSystemActivity(companyId: string, action: string, entityType: string, entityId: string, details = {}) {
    return this.logActivity(companyId, { type: "system" }, action, entityType, entityId, details);
  }

  // --------------------------------------------------------------- companies

  listCompanies(): Company[] {
    return (this.db.prepare(`SELECT * FROM companies ORDER BY created_at`).all() as Row[]).map(toCompany);
  }

  getCompany(id: string): Company {
    const row = this.db.prepare(`SELECT * FROM companies WHERE id = ?`).get(id) as Row | undefined;
    if (!row) throw notFound("company");
    return toCompany(row);
  }

  createCompany(input: CreateCompanyInput, actor: Actor): Company {
    const company: Company = {
      id: newId(),
      name: input.name,
      prefix: input.prefix ?? derivePrefix(input.name),
      mission: input.mission ?? "",
      budgetMonthlyUsd: null,
      createdAt: nowIso(),
    };
    transaction(this.db, () => {
      this.db
        .prepare(`INSERT INTO companies (id, name, prefix, mission, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(company.id, company.name, company.prefix, company.mission, company.createdAt);
      this.logActivity(company.id, actor, "company.created", "company", company.id, { name: company.name });
    });
    return company;
  }

  updateCompany(
    id: string,
    patch: { name?: string; mission?: string; budgetMonthlyUsd?: number | null },
    actor: Actor,
  ): Company {
    const current = this.getCompany(id);
    const next = { ...current, ...patch };
    transaction(this.db, () => {
      this.db
        .prepare(`UPDATE companies SET name = ?, mission = ?, budget_monthly_usd = ? WHERE id = ?`)
        .run(next.name, next.mission, next.budgetMonthlyUsd, id);
      this.logActivity(id, actor, "company.updated", "company", id, patch);
    });
    this.bus.publish(id, { type: "company.changed" });
    if (patch.budgetMonthlyUsd !== undefined && patch.budgetMonthlyUsd !== current.budgetMonthlyUsd) {
      this.emit([{ type: "budget.changed", companyId: id, actor }]);
    }
    return next;
  }

  // ------------------------------------------------------------------ agents

  listAgents(companyId: string): Agent[] {
    this.getCompany(companyId);
    return (
      this.db.prepare(`SELECT * FROM agents WHERE company_id = ? ORDER BY created_at, rowid`).all(companyId) as Row[]
    ).map(toAgent);
  }

  getAgent(companyId: string, agentId: string): Agent {
    const row = this.db.prepare(`SELECT * FROM agents WHERE id = ? AND company_id = ?`).get(agentId, companyId) as
      | Row
      | undefined;
    if (!row) throw notFound("agent");
    return toAgent(row);
  }

  private assertValidManager(companyId: string, agentId: string | null, reportsTo: string | null): void {
    if (!reportsTo) return;
    if (reportsTo === agentId) throw badRequest("an agent cannot report to itself");
    let cursor: string | null = this.getAgent(companyId, reportsTo).id;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === agentId) throw badRequest("reportsTo would create a cycle in the org chart");
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = this.getAgent(companyId, cursor).reportsTo;
    }
  }

  createAgent(companyId: string, input: CreateAgentInput, actor: Actor): Agent {
    this.getCompany(companyId);
    this.assertValidManager(companyId, null, input.reportsTo);
    const agent: Agent = {
      id: newId(),
      companyId,
      name: input.name,
      title: input.title,
      reportsTo: input.reportsTo ?? null,
      instructions: input.instructions ?? "",
      model: input.model ?? "",
      provider: input.provider ?? "claude",
      status: "active",
      pausedReason: null,
      budgetMonthlyUsd: input.budgetMonthlyUsd ?? null,
      createdAt: nowIso(),
    };
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO agents (id, company_id, name, title, reports_to, instructions, model, provider, status, budget_monthly_usd, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          agent.id,
          companyId,
          agent.name,
          agent.title,
          agent.reportsTo,
          agent.instructions,
          agent.model,
          agent.provider,
          agent.status,
          agent.budgetMonthlyUsd,
          agent.createdAt,
        );
      this.logActivity(companyId, actor, "agent.created", "agent", agent.id, {
        name: agent.name,
        title: agent.title,
        reportsTo: agent.reportsTo,
        provider: agent.provider,
      });
    });
    this.bus.publish(companyId, { type: "agent.changed", agentId: agent.id });
    return agent;
  }

  /**
   * Hires several agents at once, all or nothing. reportsTo may name another key in the batch or an existing
   * agent id. Managers are created before their reports.
   */
  hireTeam(companyId: string, input: HireTeamInput, actor: Actor): Agent[] {
    this.getCompany(companyId);
    const existing = this.listAgents(companyId).map((a) => a.id);
    const problem = checkTeamGraph(input.agents, existing);
    if (problem) throw badRequest(problem);
    const ordered: HireTeamInput["agents"] = [];
    const placed = new Set<string>();
    while (ordered.length < input.agents.length) {
      for (const a of input.agents) {
        if (placed.has(a.key)) continue;
        if (!a.reportsTo || existing.includes(a.reportsTo) || placed.has(a.reportsTo)) {
          ordered.push(a);
          placed.add(a.key);
        }
      }
    }
    const idByKey = new Map<string, string>();
    return transaction(this.db, () =>
      ordered.map((a) => {
        const reportsTo = a.reportsTo ? (idByKey.get(a.reportsTo) ?? a.reportsTo) : null;
        const agent = this.createAgent(
          companyId,
          { name: a.name, title: a.title, reportsTo, instructions: a.instructions, model: a.model, budgetMonthlyUsd: null },
          actor,
        );
        idByKey.set(a.key, agent.id);
        return agent;
      }),
    );
  }

  /**
   * Changes an agent. Pausing records why (the board, unless the caller passes a budget reason); resuming clears it.
   */
  updateAgent(
    companyId: string,
    agentId: string,
    patch: Partial<Omit<Agent, "id" | "companyId" | "createdAt">>,
    actor: Actor,
  ): Agent {
    const current = this.getAgent(companyId, agentId);
    if (patch.reportsTo !== undefined) this.assertValidManager(companyId, agentId, patch.reportsTo);
    const next: Agent = { ...current, ...patch, id: current.id, companyId };
    if (patch.status === "active") next.pausedReason = null;
    if (patch.status === "paused") next.pausedReason = patch.pausedReason ?? (current.status === "paused" ? current.pausedReason : "board");
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE agents SET name = ?, title = ?, reports_to = ?, instructions = ?, model = ?, provider = ?, status = ?,
             paused_reason = ?, budget_monthly_usd = ? WHERE id = ?`,
        )
        .run(
          next.name,
          next.title,
          next.reportsTo,
          next.instructions,
          next.model,
          next.provider,
          next.status,
          next.pausedReason,
          next.budgetMonthlyUsd,
          agentId,
        );
      this.logActivity(companyId, actor, "agent.updated", "agent", agentId, patch as Record<string, unknown>);
    });
    this.bus.publish(companyId, { type: "agent.changed", agentId });
    const events: DomainEvent[] = [];
    if (current.status === "paused" && next.status === "active") events.push({ type: "agent.resumed", agent: next, actor });
    if (patch.budgetMonthlyUsd !== undefined && patch.budgetMonthlyUsd !== current.budgetMonthlyUsd) {
      events.push({ type: "budget.changed", companyId, actor });
    }
    this.emit(events);
    return next;
  }

  // ------------------------------------------------------------------- tasks

  listTasks(
    companyId: string,
    filter: { assigneeAgentId?: string; parentId?: string | null; status?: TaskStatus } = {},
  ): Task[] {
    this.getCompany(companyId);
    const where = ["t.company_id = ?"];
    const params: Array<string> = [companyId];
    if (filter.assigneeAgentId) {
      where.push("t.assignee_agent_id = ?");
      params.push(filter.assigneeAgentId);
    }
    if (filter.parentId === null) where.push("t.parent_id IS NULL");
    else if (filter.parentId) {
      where.push("t.parent_id = ?");
      params.push(filter.parentId);
    }
    if (filter.status) {
      where.push("t.status = ?");
      params.push(filter.status);
    }
    return (
      this.db.prepare(`${TASK_SELECT} WHERE ${where.join(" AND ")} ORDER BY t.number`).all(...params) as Row[]
    ).map(toTask);
  }

  getTask(companyId: string, taskId: string): Task {
    const row = this.db.prepare(`${TASK_SELECT} WHERE t.id = ? AND t.company_id = ?`).get(taskId, companyId) as
      | Row
      | undefined;
    if (!row) throw notFound("task");
    return toTask(row);
  }

  /** Looks a task up by id or by its identifier (e.g. "ACME-3"). */
  resolveTask(companyId: string, ref: string): Task {
    const m = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(ref);
    if (m) {
      const row = this.db
        .prepare(`${TASK_SELECT} WHERE t.company_id = ? AND c.prefix = ? AND t.number = ?`)
        .get(companyId, m[1].toUpperCase(), Number(m[2])) as Row | undefined;
      if (row) return toTask(row);
    }
    return this.getTask(companyId, ref);
  }

  getTaskDetail(companyId: string, ref: string): TaskDetail {
    const task = this.resolveTask(companyId, ref);
    return {
      ...task,
      comments: this.listComments(companyId, task.id),
      subtasks: this.listTasks(companyId, { parentId: task.id }),
      parent: task.parentId ? this.getTask(companyId, task.parentId) : null,
      cost: this.taskCost(task.id),
    };
  }

  /** Run cost for a task on its own and rolled up over every sub-task below it. */
  taskCost(taskId: string): TaskCost {
    const row = this.db
      .prepare(
        `WITH RECURSIVE tree(id) AS (
           SELECT ? UNION ALL SELECT t.id FROM tasks t JOIN tree ON t.parent_id = tree.id
         )
         SELECT
           COALESCE(SUM(r.cost_usd), 0) AS total,
           COALESCE(SUM(CASE WHEN r.task_id = ? THEN r.cost_usd END), 0) AS own,
           COUNT(r.id) AS runs
         FROM runs r WHERE r.task_id IN (SELECT id FROM tree)`,
      )
      .get(taskId, taskId) as { total: number; own: number; runs: number };
    return { ownUsd: Number(row.own), totalUsd: Number(row.total), runs: Number(row.runs) };
  }

  /** An agent may change a task it is assigned to, one it created, or a sub-task of a task it is assigned to. */
  private assertAgentMayEdit(actor: Actor, task: Task): void {
    if (actor.type !== "agent") return;
    if (task.assigneeAgentId === actor.agentId || task.createdByAgentId === actor.agentId) return;
    if (task.parentId) {
      const parent = this.getTask(task.companyId, task.parentId);
      if (parent.assigneeAgentId === actor.agentId) return;
    }
    throw forbidden("agents may only change tasks assigned to them, created by them, or sub-tasks of their tasks");
  }

  createTask(companyId: string, input: CreateTaskInput, actor: Actor): Task {
    const company = this.getCompany(companyId);
    if (input.assigneeAgentId) this.getAgent(companyId, input.assigneeAgentId);
    if (input.parentId) {
      const parent = this.getTask(companyId, input.parentId);
      if (actor.type === "agent" && parent.assigneeAgentId !== actor.agentId) {
        throw forbidden("agents may only add sub-tasks under tasks assigned to them");
      }
    }
    const now = nowIso();
    const id = newId();
    const status = input.status ?? "todo";
    transaction(this.db, () => {
      const { task_counter } = this.db
        .prepare(`UPDATE companies SET task_counter = task_counter + 1 WHERE id = ? RETURNING task_counter`)
        .get(companyId) as { task_counter: number };
      this.db
        .prepare(
          `INSERT INTO tasks (id, company_id, number, title, description, status, assignee_agent_id, parent_id,
             created_by_type, created_by_agent_id, created_at, updated_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          companyId,
          task_counter,
          input.title,
          input.description ?? "",
          status,
          input.assigneeAgentId ?? null,
          input.parentId ?? null,
          actor.type,
          actorId(actor),
          now,
          now,
          TERMINAL_TASK_STATUSES.includes(status) ? now : null,
        );
      this.logActivity(companyId, actor, "task.created", "task", id, {
        identifier: `${company.prefix}-${task_counter}`,
        title: input.title,
        assigneeAgentId: input.assigneeAgentId ?? null,
        parentId: input.parentId ?? null,
      });
    });
    const task = this.getTask(companyId, id);
    this.bus.publish(companyId, { type: "task.changed", taskId: id });
    if (task.parentId) this.bus.publish(companyId, { type: "task.changed", taskId: task.parentId });
    if (task.assigneeAgentId) this.emit([{ type: "task.assigned", task, actor }]);
    return task;
  }

  updateTask(companyId: string, ref: string, patch: UpdateTaskInput, actor: Actor): Task {
    const current = this.resolveTask(companyId, ref);
    this.assertAgentMayEdit(actor, current);
    if (patch.assigneeAgentId) this.getAgent(companyId, patch.assigneeAgentId);

    const next = { ...current, ...patch };
    const statusChanged = patch.status !== undefined && patch.status !== current.status;
    const assigneeChanged = patch.assigneeAgentId !== undefined && patch.assigneeAgentId !== current.assigneeAgentId;
    const now = nowIso();
    const completedAt = TERMINAL_TASK_STATUSES.includes(next.status) ? (current.completedAt ?? now) : null;

    const changes: Record<string, unknown> = {};
    for (const key of Object.keys(patch) as Array<keyof UpdateTaskInput>) {
      if (patch[key] !== current[key]) changes[key] = { from: current[key], to: patch[key] };
    }
    if (Object.keys(changes).length === 0) return current;

    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE tasks SET title = ?, description = ?, status = ?, assignee_agent_id = ?, updated_at = ?, completed_at = ?
           WHERE id = ?`,
        )
        .run(next.title, next.description, next.status, next.assigneeAgentId, now, completedAt, current.id);
      this.logActivity(companyId, actor, "task.updated", "task", current.id, {
        identifier: current.identifier,
        changes,
      });
    });
    const task = this.getTask(companyId, current.id);
    this.bus.publish(companyId, { type: "task.changed", taskId: task.id });
    if (task.parentId) this.bus.publish(companyId, { type: "task.changed", taskId: task.parentId });
    const events: DomainEvent[] = [];
    if (assigneeChanged && task.assigneeAgentId) events.push({ type: "task.assigned", task, actor });
    if (statusChanged) events.push({ type: "task.status_changed", task, from: current.status, actor });
    this.emit(events);
    return task;
  }

  // ---------------------------------------------------------------- comments

  listComments(companyId: string, taskId: string): Comment[] {
    return (
      this.db
        .prepare(`SELECT * FROM comments WHERE company_id = ? AND task_id = ? ORDER BY created_at, rowid`)
        .all(companyId, taskId) as Row[]
    ).map(toComment);
  }

  createComment(companyId: string, ref: string, body: string, actor: Actor): Comment {
    const task = this.resolveTask(companyId, ref);
    const comment: Comment = {
      id: newId(),
      companyId,
      taskId: task.id,
      authorType: actor.type,
      authorAgentId: actorId(actor),
      runId: actorRunId(actor),
      body,
      createdAt: nowIso(),
    };
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO comments (id, company_id, task_id, author_type, author_agent_id, run_id, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          comment.id,
          companyId,
          task.id,
          comment.authorType,
          comment.authorAgentId,
          comment.runId,
          body,
          comment.createdAt,
        );
      this.logActivity(companyId, actor, "comment.created", "task", task.id, {
        identifier: task.identifier,
        commentId: comment.id,
        excerpt: body.slice(0, 140),
      });
    });
    this.bus.publish(companyId, { type: "comment.added", taskId: task.id, commentId: comment.id });
    this.emit([{ type: "comment.created", comment, task, actor }]);
    return comment;
  }

  // -------------------------------------------------------------------- runs

  listRuns(companyId: string, filter: { agentId?: string; taskId?: string; limit?: number } = {}): Run[] {
    const where = ["company_id = ?"];
    const params: Array<string | number> = [companyId];
    if (filter.agentId) {
      where.push("agent_id = ?");
      params.push(filter.agentId);
    }
    if (filter.taskId) {
      where.push("task_id = ?");
      params.push(filter.taskId);
    }
    params.push(filter.limit ?? 100);
    return (
      this.db
        .prepare(`SELECT * FROM runs WHERE ${where.join(" AND ")} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(...params) as Row[]
    ).map(toRun);
  }

  getRun(companyId: string, runId: string): Run {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ? AND company_id = ?`).get(runId, companyId) as
      | Row
      | undefined;
    if (!row) throw notFound("run");
    return toRun(row);
  }

  findRunById(runId: string): Run | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(runId) as Row | undefined;
    return row ? toRun(row) : null;
  }

  listRunEvents(runId: string, afterId = 0): RunEvent[] {
    return (
      this.db.prepare(`SELECT * FROM run_events WHERE run_id = ? AND id > ? ORDER BY id`).all(runId, afterId) as Row[]
    ).map((r) => ({
      id: Number(r.id),
      runId: String(r.run_id),
      ts: String(r.ts),
      kind: String(r.kind),
      text: String(r.text),
    }));
  }
}
