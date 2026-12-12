import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import type { ProviderStatus } from "@keelboard/shared";
import {
  createAgentSchema,
  createCommentSchema,
  createCompanySchema,
  APPROVAL_STATUSES,
  type ApprovalStatus,
  createMemorySchema,
  decideApprovalSchema,
  requestBudgetSchema,
  requestDecisionSchema,
  requestHireSchema,
  createTaskSchema,
  hireTeamSchema,
  orgDesignRequestSchema,
  TASK_STATUSES,
  type TaskStatus,
  updateAgentSchema,
  updateCompanySchema,
  updateMemorySchema,
  updateTaskSchema,
} from "@keelboard/shared";
import { type Actor, BOARD } from "./actor.js";
import { companyAnalytics } from "./analytics.js";
import type { Approvals } from "./approvals.js";
import type { Budgets } from "./budget.js";
import type { TokenSigner } from "./auth.js";
import { transaction } from "./db.js";
import type { OrgDesigner } from "./designer.js";
import type { MemoryStore } from "./memory.js";
import { HttpError, badRequest, forbidden, unauthorized } from "./errors.js";
import type { Orchestrator } from "./runner/orchestrator.js";
import type { Store } from "./store.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      actor: Actor;
    }
  }
}

export interface AppDeps {
  store: Store;
  signer: TokenSigner;
  orchestrator: Orchestrator;
  memory: MemoryStore;
  designer: OrgDesigner;
  budgets: Budgets;
  approvals: Approvals;
  /**
   * When true, requests without a token act as the board. Only safe while the server listens on loopback,
   * which is the default; see README "Security model".
   */
  trustLocalBoard: boolean;
  /** Which agent CLIs are installed and signed in on this machine. */
  providers: () => ProviderStatus[] | Promise<ProviderStatus[]>;
}

export function createApi(deps: AppDeps): express.Router {
  const { store, signer, orchestrator, memory, designer, budgets, approvals } = deps;
  const api = express.Router();
  api.use(express.json({ limit: "1mb" }));

  // ---- authentication: agent run token, or the local board
  api.use((req, _res, next) => {
    const header = req.headers.authorization;
    if (header) {
      const m = /^Bearer\s+(.+)$/i.exec(header);
      const claims = m ? signer.verify(m[1].trim()) : null;
      if (!claims) return next(unauthorized("invalid or expired token"));
      const run = store.findRunById(claims.rid);
      if (!run || run.status !== "running" || run.agentId !== claims.aid || run.companyId !== claims.cid) {
        return next(unauthorized("token belongs to a run that is no longer active"));
      }
      req.actor = { type: "agent", agentId: claims.aid, companyId: claims.cid, runId: claims.rid };
      return next();
    }
    if (!deps.trustLocalBoard) return next(unauthorized());
    req.actor = BOARD;
    next();
  });

  const boardOnly = (req: Request, _res: Response, next: NextFunction) => {
    if (req.actor.type !== "board") return next(forbidden("only the board can do this"));
    next();
  };

  api.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // ---- companies
  api.get("/companies", (req, res) => {
    const all = store.listCompanies();
    res.json(req.actor.type === "agent" ? all.filter((c) => c.id === (req.actor as { companyId: string }).companyId) : all);
  });
  // Optionally hires a whole team in the same transaction (used by the org designer).
  const createCompanyWithTeam = createCompanySchema.extend({ team: hireTeamSchema.shape.agents.optional() });
  api.post("/companies", boardOnly, (req, res) => {
    const { team, ...input } = createCompanyWithTeam.parse(req.body);
    const company = transaction(store.db, () => {
      const created = store.createCompany(input, req.actor);
      if (team) store.hireTeam(created.id, { agents: team }, req.actor);
      return created;
    });
    res.status(201).json(company);
  });

  api.get("/providers", boardOnly, async (_req, res) => {
    res.json(await deps.providers());
  });

  api.post("/org-designs", boardOnly, async (req, res) => {
    const { description, size } = orgDesignRequestSchema.parse(req.body);
    res.json(await designer.design(description, size));
  });

  // Every /companies/:companyId/... route checks the company exists and the caller belongs to it.
  const company = express.Router({ mergeParams: true });
  api.use("/companies/:companyId", (req, _res, next) => {
    const id = req.params.companyId as string;
    if (req.actor.type === "agent" && req.actor.companyId !== id) {
      return next(forbidden("agents can only access their own company"));
    }
    store.getCompany(id);
    next();
  }, company);
  const cid = (req: Request) => req.params.companyId as string;

  company.get("/", (req, res) => {
    res.json(store.getCompany(cid(req)));
  });
  company.patch("/", boardOnly, (req, res) => {
    res.json(store.updateCompany(cid(req), updateCompanySchema.parse(req.body), req.actor));
  });

  company.get("/me", (req, res) => {
    if (req.actor.type !== "agent") throw forbidden("only agents have a /me");
    const agents = store.listAgents(cid(req));
    const me = agents.find((a) => a.id === (req.actor as { agentId: string }).agentId)!;
    res.json({
      agent: me,
      company: store.getCompany(cid(req)),
      runId: req.actor.runId,
      manager: agents.find((a) => a.id === me.reportsTo) ?? null,
      directReports: agents.filter((a) => a.reportsTo === me.id),
    });
  });

  // ---- agents
  company.get("/agents", (req, res) => {
    res.json(store.listAgents(cid(req)));
  });
  company.post("/agents", boardOnly, (req, res) => {
    res.status(201).json(store.createAgent(cid(req), createAgentSchema.parse(req.body), req.actor));
  });
  company.post("/agents/bulk", boardOnly, (req, res) => {
    res.status(201).json(store.hireTeam(cid(req), hireTeamSchema.parse(req.body), req.actor));
  });
  company.get("/agents/:agentId", (req, res) => {
    res.json(store.getAgent(cid(req), req.params.agentId as string));
  });
  company.patch("/agents/:agentId", boardOnly, (req, res) => {
    res.json(store.updateAgent(cid(req), req.params.agentId as string, updateAgentSchema.parse(req.body), req.actor));
  });
  company.post("/agents/:agentId/wake", boardOnly, (req, res) => {
    const agentId = req.params.agentId as string;
    store.getAgent(cid(req), agentId);
    const run = orchestrator.wake(cid(req), agentId, null, "the board asked you to check your work");
    if (!run) throw badRequest("agent is paused");
    res.status(202).json(run);
  });

  // ---- tasks
  company.get("/tasks", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    let assigneeAgentId = q.assignee;
    if (assigneeAgentId === "me") {
      if (req.actor.type !== "agent") throw badRequest("assignee=me needs an agent token");
      assigneeAgentId = req.actor.agentId;
    }
    if (q.status && !TASK_STATUSES.includes(q.status as TaskStatus)) throw badRequest("unknown status");
    res.json(
      store.listTasks(cid(req), {
        assigneeAgentId,
        parentId: q.parentId === "none" ? null : q.parentId,
        status: q.status as TaskStatus | undefined,
      }),
    );
  });
  company.post("/tasks", (req, res) => {
    const input = createTaskSchema.parse(req.body);
    if (input.parentId) input.parentId = store.resolveTask(cid(req), input.parentId).id;
    res.status(201).json(store.createTask(cid(req), input, req.actor));
  });
  company.get("/tasks/:taskRef", (req, res) => {
    res.json(store.getTaskDetail(cid(req), req.params.taskRef as string));
  });
  company.patch("/tasks/:taskRef", (req, res) => {
    res.json(store.updateTask(cid(req), req.params.taskRef as string, updateTaskSchema.parse(req.body), req.actor));
  });
  company.get("/tasks/:taskRef/comments", (req, res) => {
    const task = store.resolveTask(cid(req), req.params.taskRef as string);
    res.json(store.listComments(cid(req), task.id));
  });
  company.post("/tasks/:taskRef/comments", (req, res) => {
    const { body } = createCommentSchema.parse(req.body);
    res.status(201).json(store.createComment(cid(req), req.params.taskRef as string, body, req.actor));
  });

  // ---- activity and runs
  company.get("/activity", (req, res) => {
    res.json(store.listActivity(cid(req), Math.min(Number(req.query.limit) || 200, 1000)));
  });
  company.get("/runs", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(store.listRuns(cid(req), { agentId: q.agentId, taskId: q.taskId, limit: Math.min(Number(q.limit) || 100, 500) }));
  });
  company.get("/runs/:runId", (req, res) => {
    const run = store.getRun(cid(req), req.params.runId as string);
    res.json({ ...run, events: store.listRunEvents(run.id) });
  });
  company.post("/runs/:runId/cancel", boardOnly, (req, res) => {
    res.json(orchestrator.cancel(cid(req), req.params.runId as string));
  });

  // ---- analytics
  company.get("/analytics", (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    res.json(companyAnalytics(store, cid(req), days));
  });

  // ---- budgets
  company.get("/budget", (req, res) => {
    res.json(budgets.status(cid(req)));
  });

  // ---- approvals: agents ask, the board decides
  company.get("/approvals", (req, res) => {
    const status = req.query.status as string | undefined;
    if (status && !APPROVAL_STATUSES.includes(status as ApprovalStatus)) throw badRequest("unknown status");
    res.json(approvals.list(cid(req), { status: status as ApprovalStatus | undefined }));
  });
  company.get("/approvals/:approvalId", (req, res) => {
    res.json(approvals.get(cid(req), req.params.approvalId as string));
  });
  company.post("/approvals/hire", (req, res) => {
    res.status(201).json(approvals.requestHire(cid(req), requestHireSchema.parse(req.body), req.actor));
  });
  company.post("/approvals/budget", (req, res) => {
    res.status(201).json(approvals.requestBudget(cid(req), requestBudgetSchema.parse(req.body), req.actor));
  });
  company.post("/approvals/decision", (req, res) => {
    res.status(201).json(approvals.requestDecision(cid(req), requestDecisionSchema.parse(req.body), req.actor));
  });
  company.post("/approvals/:approvalId/approve", boardOnly, (req, res) => {
    const { note } = decideApprovalSchema.parse(req.body ?? {});
    res.json(approvals.decide(cid(req), req.params.approvalId as string, true, note, req.actor));
  });
  company.post("/approvals/:approvalId/reject", boardOnly, (req, res) => {
    const { note } = decideApprovalSchema.parse(req.body ?? {});
    res.json(approvals.decide(cid(req), req.params.approvalId as string, false, note, req.actor));
  });

  // ---- company memory
  company.get("/memories", (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : undefined;
    res.json(memory.list(cid(req), { query: q, limit: Number(req.query.limit) || 100 }));
  });
  company.post("/memories", (req, res) => {
    res.status(201).json(memory.create(cid(req), createMemorySchema.parse(req.body), req.actor));
  });
  company.patch("/memories/:memoryId", (req, res) => {
    res.json(memory.update(cid(req), req.params.memoryId as string, updateMemorySchema.parse(req.body), req.actor));
  });
  company.delete("/memories/:memoryId", (req, res) => {
    memory.delete(cid(req), req.params.memoryId as string, req.actor);
    res.status(204).end();
  });

  // ---- live updates (server-sent events)
  company.get("/stream", (req, res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write("retry: 2000\n\n");
    const unsubscribe = store.bus.subscribe(cid(req), (event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  api.use((_req, _res, next) => next(new HttpError(404, "no such API route")));
  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const msg = err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
      return res.status(400).json({ error: msg });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err && typeof err === "object" && "type" in err && (err as { type: string }).type === "entity.parse.failed") {
      return res.status(400).json({ error: "request body is not valid JSON" });
    }
    console.error(err);
    res.status(500).json({ error: "internal error" });
  });
  return api;
}
