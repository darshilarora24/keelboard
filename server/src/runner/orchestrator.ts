import fs from "node:fs";
import path from "node:path";
import type { Run, RunStatus } from "@keelboard/shared";
import { TERMINAL_TASK_STATUSES } from "@keelboard/shared";
import { SYSTEM } from "../actor.js";
import type { TokenSigner } from "../auth.js";
import { conflict } from "../errors.js";
import { newId, nowIso } from "../ids.js";
import type { MemoryStore } from "../memory.js";
import type { DomainEvent, Store } from "../store.js";
import { buildRunPrompt, buildSystemPrompt } from "./prompt.js";
import type { RunExecutor } from "./types.js";

export interface OrchestratorOptions {
  home: string;
  maxConcurrentRuns: number;
  runTimeoutMs: number;
  /** Resolved lazily because the port is only known once the server listens. */
  apiUrl: () => string;
}

/**
 * Decides when agents wake, keeps at most one run per agent, and drives runs through an executor.
 * Wake rules:
 *  - a task is assigned to an agent by someone other than that agent
 *  - every sub-task of a task is finished, which wakes the parent's assignee
 *  - the board comments on a task assigned to an agent
 */
export class Orchestrator {
  private active = new Map<string, AbortController>();
  private ticking = false;
  private stopped = false;

  constructor(
    private readonly store: Store,
    private readonly memory: MemoryStore,
    private readonly signer: TokenSigner,
    private readonly executor: RunExecutor,
    private readonly opts: OrchestratorOptions,
  ) {
    store.onDomainEvent((e) => this.onDomainEvent(e));
  }

  /** Marks runs left over from a previous process as failed, then starts queued work. */
  start(): void {
    const orphaned = this.store.db
      .prepare(`SELECT id, company_id FROM runs WHERE status = 'running'`)
      .all() as Array<{ id: string; company_id: string }>;
    for (const r of orphaned) {
      this.finish(r.id, "failed", { error: "server stopped while the run was in progress", exitCode: null });
    }
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const c of this.active.values()) c.abort();
    const deadline = Date.now() + 5000;
    while (this.active.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  }

  /** Resolves once no run is queued or running (used by tests and scripts). */
  async idle(timeoutMs = 60000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const busy = this.store.db
        .prepare(`SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued', 'running')`)
        .get() as { n: number };
      if (Number(busy.n) === 0 && this.active.size === 0) return;
      if (Date.now() > deadline) throw new Error("timed out waiting for runs to finish");
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private onDomainEvent(e: DomainEvent): void {
    const self = (agentId: string | null) => e.actor.type === "agent" && e.actor.agentId === agentId;
    if (e.type === "task.assigned") {
      const { task } = e;
      if (task.assigneeAgentId && !self(task.assigneeAgentId) && !TERMINAL_TASK_STATUSES.includes(task.status)) {
        this.wake(task.companyId, task.assigneeAgentId, task.id, `${task.identifier} was assigned to you`);
      }
    } else if (e.type === "task.status_changed") {
      const { task } = e;
      if (!task.parentId || !TERMINAL_TASK_STATUSES.includes(task.status)) return;
      const parent = this.store.getTask(task.companyId, task.parentId);
      if (!parent.assigneeAgentId || TERMINAL_TASK_STATUSES.includes(parent.status) || self(parent.assigneeAgentId)) {
        return;
      }
      const siblings = this.store.listTasks(task.companyId, { parentId: parent.id });
      if (siblings.every((s) => TERMINAL_TASK_STATUSES.includes(s.status))) {
        this.wake(task.companyId, parent.assigneeAgentId, parent.id, `all sub-tasks of ${parent.identifier} are finished`);
      }
    } else if (e.type === "comment.created") {
      const { task } = e;
      if (e.actor.type === "board" && task.assigneeAgentId && !TERMINAL_TASK_STATUSES.includes(task.status)) {
        this.wake(task.companyId, task.assigneeAgentId, task.id, `the board commented on ${task.identifier}`);
      }
    }
  }

  /**
   * Queues a run for an agent. If one is already queued it absorbs this wake-up (its prompt lists all open
   * tasks anyway). Returns the queued run, or null when the agent is paused.
   */
  wake(companyId: string, agentId: string, taskId: string | null, reason: string): Run | null {
    const agent = this.store.getAgent(companyId, agentId);
    if (agent.status !== "active") {
      this.store.logSystemActivity(companyId, "run.skipped", "agent", agentId, { reason, why: "agent is paused" });
      return null;
    }
    const queued = this.store.db
      .prepare(`SELECT id, reason FROM runs WHERE agent_id = ? AND status = 'queued' LIMIT 1`)
      .get(agentId) as { id: string; reason: string } | undefined;
    if (queued) {
      this.store.db
        .prepare(`UPDATE runs SET reason = ?, task_id = COALESCE(task_id, ?) WHERE id = ?`)
        .run(`${queued.reason}; ${reason}`, taskId, queued.id);
      this.publishRun(this.store.getRun(companyId, queued.id));
      return this.store.getRun(companyId, queued.id);
    }
    const id = newId();
    this.store.db
      .prepare(`INSERT INTO runs (id, company_id, agent_id, task_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?)`)
      .run(id, companyId, agentId, taskId, reason, nowIso());
    this.store.logSystemActivity(companyId, "run.queued", "run", id, { agentId, taskId, reason });
    const run = this.store.getRun(companyId, id);
    this.publishRun(run);
    this.schedule();
    return run;
  }

  cancel(companyId: string, runId: string): Run {
    const run = this.store.getRun(companyId, runId);
    if (run.status === "queued") {
      this.finish(run.id, "cancelled", { exitCode: null, error: "cancelled by the board" });
    } else if (run.status === "running") {
      this.active.get(run.id)?.abort();
    } else {
      throw conflict(`run is already ${run.status}`);
    }
    return this.store.getRun(companyId, runId);
  }

  /** True while the run is executing; tokens are only honoured for running runs. */
  isRunning(runId: string): boolean {
    return this.active.has(runId);
  }

  private schedule(): void {
    if (this.stopped) return;
    setImmediate(() => this.tick());
  }

  private tick(): void {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      while (this.active.size < this.opts.maxConcurrentRuns) {
        const next = this.store.db
          .prepare(
            `SELECT q.id, q.company_id FROM runs q
             WHERE q.status = 'queued'
               AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.agent_id = q.agent_id AND r.status = 'running')
             ORDER BY q.created_at, q.rowid LIMIT 1`,
          )
          .get() as { id: string; company_id: string } | undefined;
        if (!next) break;
        this.begin(next.company_id, next.id);
      }
    } finally {
      this.ticking = false;
    }
  }

  private begin(companyId: string, runId: string): void {
    const startedAt = nowIso();
    this.store.db.prepare(`UPDATE runs SET status = 'running', started_at = ? WHERE id = ?`).run(startedAt, runId);
    const controller = new AbortController();
    this.active.set(runId, controller);
    const run = this.store.getRun(companyId, runId);
    this.publishRun(run);
    this.store.logSystemActivity(companyId, "run.started", "run", runId, { agentId: run.agentId, taskId: run.taskId });
    void this.execute(run, controller).catch((err) => {
      this.finish(runId, "failed", { exitCode: null, error: `runner error: ${(err as Error).message}` });
    });
  }

  private async execute(run: Run, controller: AbortController): Promise<void> {
    const { store } = this;
    const company = store.getCompany(run.companyId);
    const agent = store.getAgent(run.companyId, run.agentId);
    const agents = store.listAgents(run.companyId);

    let focus = run.taskId ? store.getTaskDetail(run.companyId, run.taskId) : null;
    if (focus && focus.status === "todo" && focus.assigneeAgentId === agent.id) {
      store.updateTask(run.companyId, focus.id, { status: "in_progress" }, SYSTEM);
      focus = store.getTaskDetail(run.companyId, focus.id);
    }
    const openTasks = store
      .listTasks(run.companyId, { assigneeAgentId: agent.id })
      .filter((t) => !TERMINAL_TASK_STATUSES.includes(t.status))
      .map((t) => store.getTaskDetail(run.companyId, t.id));
    if (!focus && openTasks.length) focus = openTasks[0];

    const about = [focus?.title, focus?.description, focus?.parent?.title, agent.title].filter(Boolean).join(" ");
    const memories = this.memory.forPrompt(company.id, about);
    const promptInput = { company, agent, agents, reason: run.reason, focus, openTasks, memories };
    const workspaceDir = path.join(this.opts.home, "workspaces", agent.id);
    const runDir = path.join(this.opts.home, "runs", run.id);
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(runDir, { recursive: true });

    const ttlSeconds = Math.ceil(this.opts.runTimeoutMs / 1000) + 120;
    const token = this.signer.sign({ rid: run.id, aid: agent.id, cid: company.id }, ttlSeconds);
    const timer = setTimeout(() => {
      this.emitEvent(run, "system", `run timed out after ${Math.round(this.opts.runTimeoutMs / 1000)}s`);
      controller.abort();
    }, this.opts.runTimeoutMs);

    try {
      const outcome = await this.executor.execute(
        {
          run,
          agent,
          company,
          apiUrl: this.opts.apiUrl(),
          token,
          systemPrompt: buildSystemPrompt(promptInput),
          prompt: buildRunPrompt(promptInput, store),
          workspaceDir,
          runDir,
        },
        { emit: (kind, text) => this.emitEvent(run, kind, text), signal: controller.signal },
      );
      const status: RunStatus = controller.signal.aborted ? "cancelled" : outcome.ok ? "succeeded" : "failed";
      this.finish(run.id, status, {
        exitCode: outcome.exitCode,
        error: status === "cancelled" ? (outcome.error ?? "run was stopped") : (outcome.error ?? null),
        summary: outcome.summary ?? null,
        costUsd: outcome.costUsd ?? null,
      });
    } finally {
      clearTimeout(timer);
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }

  private emitEvent(run: Run, kind: string, text: string): void {
    const ts = nowIso();
    const res = this.store.db
      .prepare(`INSERT INTO run_events (run_id, ts, kind, text) VALUES (?, ?, ?, ?)`)
      .run(run.id, ts, kind, text);
    this.store.bus.publish(run.companyId, {
      type: "run.event",
      runId: run.id,
      event: { id: Number(res.lastInsertRowid), runId: run.id, ts, kind, text },
    });
  }

  private finish(
    runId: string,
    status: RunStatus,
    result: { exitCode: number | null; error?: string | null; summary?: string | null; costUsd?: number | null },
  ): void {
    this.store.db
      .prepare(`UPDATE runs SET status = ?, finished_at = ?, exit_code = ?, error = ?, summary = ?, cost_usd = ? WHERE id = ?`)
      .run(
        status,
        nowIso(),
        result.exitCode,
        result.error ?? null,
        result.summary ?? null,
        result.costUsd ?? null,
        runId,
      );
    this.active.delete(runId);
    const run = this.store.findRunById(runId);
    if (run) {
      this.store.logSystemActivity(run.companyId, `run.${status}`, "run", runId, {
        agentId: run.agentId,
        taskId: run.taskId,
        error: run.error,
      });
      this.publishRun(run);
    }
    this.schedule();
  }

  private publishRun(run: Run): void {
    this.store.bus.publish(run.companyId, { type: "run.changed", runId: run.id, agentId: run.agentId, status: run.status });
  }
}
