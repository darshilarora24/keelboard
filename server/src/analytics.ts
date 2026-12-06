import type { AgentScorecard, CompanyAnalytics, TaskStatus } from "@keelboard/shared";
import type { Store } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/** Scorecards and cost rollups for one company over the last `days` days. */
export function companyAnalytics(store: Store, companyId: string, days = 30, now = new Date()): CompanyAnalytics {
  store.getCompany(companyId);
  const { db } = store;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * DAY_MS);
  const since = start.toISOString();

  const runRows = db
    .prepare(
      `SELECT agent_id, status, cost_usd, started_at, finished_at, created_at FROM runs
       WHERE company_id = ? AND created_at >= ?`,
    )
    .all(companyId, since) as Array<{
    agent_id: string;
    status: string;
    cost_usd: number | null;
    started_at: string | null;
    finished_at: string | null;
    created_at: string;
  }>;

  const completed = db
    .prepare(
      `SELECT assignee_agent_id, created_at, completed_at FROM tasks
       WHERE company_id = ? AND status = 'done' AND completed_at >= ? AND assignee_agent_id IS NOT NULL`,
    )
    .all(companyId, since) as Array<{ assignee_agent_id: string; created_at: string; completed_at: string }>;

  const open = db
    .prepare(
      `SELECT assignee_agent_id, COUNT(*) AS n FROM tasks
       WHERE company_id = ? AND status NOT IN ('done', 'cancelled') GROUP BY assignee_agent_id`,
    )
    .all(companyId) as Array<{ assignee_agent_id: string | null; n: number }>;

  // A reopen is a status change away from done; it counts against the task's current assignee.
  const reopened = db
    .prepare(
      `SELECT t.assignee_agent_id AS agent_id, COUNT(*) AS n FROM activity a JOIN tasks t ON t.id = a.entity_id
       WHERE a.company_id = ? AND a.created_at >= ? AND a.action = 'task.updated'
         AND json_extract(a.details, '$.changes.status.from') = 'done'
         AND json_extract(a.details, '$.changes.status.to') NOT IN ('done', 'cancelled')
       GROUP BY t.assignee_agent_id`,
    )
    .all(companyId, since) as Array<{ agent_id: string | null; n: number }>;

  const memories = db
    .prepare(
      `SELECT created_by_agent_id AS agent_id, COUNT(*) AS n FROM memories
       WHERE company_id = ? AND created_at >= ? AND created_by_agent_id IS NOT NULL GROUP BY created_by_agent_id`,
    )
    .all(companyId, since) as Array<{ agent_id: string; n: number }>;

  const seconds = (r: { started_at: string | null; finished_at: string | null }) =>
    r.started_at && r.finished_at ? (Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000 : null;
  const avg = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 1) : null);

  const agents: AgentScorecard[] = store.listAgents(companyId).map((agent) => {
    const mine = runRows.filter((r) => r.agent_id === agent.id);
    const succeeded = mine.filter((r) => r.status === "succeeded").length;
    const failed = mine.filter((r) => r.status === "failed").length;
    const cancelled = mine.filter((r) => r.status === "cancelled").length;
    const finished = succeeded + failed + cancelled;
    const done = completed.filter((t) => t.assignee_agent_id === agent.id);
    return {
      agentId: agent.id,
      runs: mine.length,
      succeeded,
      failed,
      cancelled,
      successRate: finished ? round(succeeded / finished, 3) : null,
      costUsd: round(mine.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0), 4),
      avgRunSeconds: avg(mine.map(seconds).filter((s): s is number => s != null)),
      tasksCompleted: done.length,
      openTasks: Number(open.find((o) => o.assignee_agent_id === agent.id)?.n ?? 0),
      medianHoursToDone: (() => {
        const m = median(done.map((t) => (Date.parse(t.completed_at) - Date.parse(t.created_at)) / 3_600_000));
        return m == null ? null : round(m, 2);
      })(),
      reopened: Number(reopened.find((r) => r.agent_id === agent.id)?.n ?? 0),
      memoriesSaved: Number(memories.find((m) => m.agent_id === agent.id)?.n ?? 0),
    };
  });

  const daily: CompanyAnalytics["daily"] = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10);
    const today = runRows.filter((r) => r.created_at.slice(0, 10) === date);
    daily.push({ date, runs: today.length, costUsd: round(today.reduce((s, r) => s + (r.cost_usd ?? 0), 0), 4) });
  }

  const topTasks = (
    db
      .prepare(
        `WITH RECURSIVE tree(root, id) AS (
           SELECT id, id FROM tasks WHERE company_id = ? AND parent_id IS NULL
           UNION ALL SELECT tree.root, t.id FROM tasks t JOIN tree ON t.parent_id = tree.id
         )
         SELECT tree.root AS root, SUM(r.cost_usd) AS total FROM tree JOIN runs r ON r.task_id = tree.id
         WHERE r.created_at >= ? AND r.cost_usd IS NOT NULL
         GROUP BY tree.root ORDER BY total DESC LIMIT 5`,
      )
      .all(companyId, since) as Array<{ root: string; total: number }>
  ).map((row) => {
    const t = store.getTask(companyId, row.root);
    return { taskId: t.id, identifier: t.identifier, title: t.title, status: t.status as TaskStatus, totalUsd: round(row.total, 4) };
  });

  const finishedSeconds = runRows.map(seconds).filter((s): s is number => s != null);
  return {
    since,
    totals: {
      runs: runRows.length,
      succeeded: runRows.filter((r) => r.status === "succeeded").length,
      failed: runRows.filter((r) => r.status === "failed").length,
      costUsd: round(runRows.reduce((s, r) => s + (r.cost_usd ?? 0), 0), 4),
      tasksCompleted: completed.length,
      openTasks: open.reduce((s, o) => s + Number(o.n), 0),
      avgRunSeconds: avg(finishedSeconds),
    },
    agents,
    daily,
    topTasks,
  };
}
