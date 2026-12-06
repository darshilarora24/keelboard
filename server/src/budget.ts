import type { BudgetLine, BudgetStatus, PauseReason } from "@keelboard/shared";
import type { Store } from "./store.js";

/** Budgets run by calendar month in UTC. */
export function monthStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

const round = (n: number) => Math.round(n * 10000) / 10000;

export function budgetLine(budgetUsd: number | null, spentUsd: number): BudgetLine {
  const spent = round(spentUsd);
  if (budgetUsd == null) return { budgetUsd: null, spentUsd: spent, remainingUsd: null, usedRatio: null };
  return {
    budgetUsd,
    spentUsd: spent,
    remainingUsd: round(Math.max(0, budgetUsd - spent)),
    usedRatio: budgetUsd === 0 ? 1 : round(spent / budgetUsd),
  };
}

/** Share of a budget at which a one-time warning is logged each month. */
export const WARN_AT = 0.8;

export type BudgetCheck =
  | { ok: true; capUsd: number | null }
  | { ok: false; scope: "agent" | "company"; reason: PauseReason };

/** Reads spend against monthly budgets. Enforcement (pausing, stopping runs) lives in the orchestrator. */
export class Budgets {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date = () => new Date(),
  ) {}

  spent(companyId: string, agentId?: string): number {
    const since = monthStart(this.now());
    const row = (
      agentId
        ? this.store.db
            .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM runs WHERE company_id = ? AND agent_id = ? AND created_at >= ?`)
            .get(companyId, agentId, since)
        : this.store.db
            .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM runs WHERE company_id = ? AND created_at >= ?`)
            .get(companyId, since)
    ) as { s: number };
    return Number(row.s);
  }

  status(companyId: string): BudgetStatus {
    const company = this.store.getCompany(companyId);
    return {
      monthStart: monthStart(this.now()),
      company: budgetLine(company.budgetMonthlyUsd, this.spent(companyId)),
      agents: this.store.listAgents(companyId).map((a) => ({
        agentId: a.id,
        status: a.status,
        pausedReason: a.pausedReason,
        ...budgetLine(a.budgetMonthlyUsd, this.spent(companyId, a.id)),
      })),
    };
  }

  /**
   * Whether an agent may start a run now, and the most the run may spend: the smaller of what is left of the
   * agent's budget and of the company's. A null cap means no budget applies.
   */
  check(companyId: string, agentId: string): BudgetCheck {
    const company = this.store.getCompany(companyId);
    const agent = this.store.getAgent(companyId, agentId);
    const companyLine = budgetLine(company.budgetMonthlyUsd, this.spent(companyId));
    if (companyLine.remainingUsd !== null && companyLine.remainingUsd <= 0) {
      return { ok: false, scope: "company", reason: "company_budget" };
    }
    const agentLine = budgetLine(agent.budgetMonthlyUsd, this.spent(companyId, agentId));
    if (agentLine.remainingUsd !== null && agentLine.remainingUsd <= 0) {
      return { ok: false, scope: "agent", reason: "agent_budget" };
    }
    const caps = [companyLine.remainingUsd, agentLine.remainingUsd].filter((x): x is number => x !== null);
    return { ok: true, capUsd: caps.length ? Math.min(...caps) : null };
  }

  /** Logs a warning the first time this month that spend passes WARN_AT of a budget. */
  warnIfNeeded(companyId: string, agentId: string): void {
    const since = monthStart(this.now());
    const warned = (entityId: string) =>
      this.store.db
        .prepare(`SELECT 1 FROM activity WHERE company_id = ? AND action = 'budget.warning' AND entity_id = ? AND created_at >= ?`)
        .get(companyId, entityId, since) !== undefined;
    const company = this.store.getCompany(companyId);
    const c = budgetLine(company.budgetMonthlyUsd, this.spent(companyId));
    if (c.usedRatio !== null && c.usedRatio >= WARN_AT && c.usedRatio < 1 && !warned(companyId)) {
      this.store.logSystemActivity(companyId, "budget.warning", "company", companyId, { scope: "company", ...c });
    }
    const agent = this.store.getAgent(companyId, agentId);
    const a = budgetLine(agent.budgetMonthlyUsd, this.spent(companyId, agentId));
    if (a.usedRatio !== null && a.usedRatio >= WARN_AT && a.usedRatio < 1 && !warned(agentId)) {
      this.store.logSystemActivity(companyId, "budget.warning", "agent", agentId, { scope: "agent", agentId, ...a });
    }
  }
}
