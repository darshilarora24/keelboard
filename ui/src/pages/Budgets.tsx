import { PROVIDER_LABELS, type Agent, type BudgetLine, type PauseReason } from "@keelboard/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api";
import { ErrorBox, Loading, useAgents, useCompanyId } from "../components";

export const usd = (n: number) => (n >= 1000 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`);

export function pauseLabel(reason: PauseReason | null): string {
  if (reason === "agent_budget") return "paused · out of budget";
  if (reason === "company_budget") return "paused · company out of budget";
  return "paused";
}

/** How much of a budget is used: a thin bar plus the figures in text, so it never relies on colour alone. */
export function BudgetMeter({ line }: { line: BudgetLine }) {
  if (line.budgetUsd == null || line.usedRatio == null) return <span className="small sub">No cap · {usd(line.spentUsd)} spent</span>;
  const ratio = line.usedRatio;
  const tone = ratio >= 1 ? "over" : ratio >= 0.8 ? "warn" : "";
  return (
    <div className="meter-wrap">
      <div
        className={`meter ${tone}`}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={line.budgetUsd}
        aria-valuenow={Math.min(line.spentUsd, line.budgetUsd)}
        aria-label="Budget used"
      >
        <span style={{ width: `${Math.min(1, ratio) * 100}%` }} />
      </div>
      <span className="small">
        {usd(line.spentUsd)} of {usd(line.budgetUsd)}
        <span className={tone ? "warn-text" : "sub"}> · {ratio >= 1 ? "used up" : `${Math.round(ratio * 100)}% used`}</span>
      </span>
    </div>
  );
}

/** A dollar amount the board can set or clear; empty means no cap. */
function BudgetEditor({
  value,
  onSave,
  saving,
  label,
}: {
  value: number | null;
  onSave: (v: number | null) => void;
  saving: boolean;
  label: string;
}) {
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => setText(value == null ? "" : String(value)), [value]);
  const parsed = text.trim() === "" ? null : Number(text);
  const valid = parsed === null || (Number.isFinite(parsed) && parsed >= 0);
  const dirty = valid && parsed !== value;
  return (
    <form
      className="row"
      style={{ marginTop: 0, flexWrap: "nowrap" }}
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) onSave(parsed);
      }}
    >
      <span className="money-input">
        $
        <input
          aria-label={label}
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="No cap"
          aria-invalid={!valid}
        />
      </span>
      <button type="submit" className="small" disabled={!dirty || saving}>
        Save
      </button>
    </form>
  );
}

export function BudgetsPage() {
  const companyId = useCompanyId();
  const qc = useQueryClient();
  const agents = useAgents(companyId);
  const company = useQuery({ queryKey: ["company", companyId], queryFn: () => api.company(companyId) });
  const status = useQuery({ queryKey: ["budget", companyId], queryFn: () => api.budget(companyId) });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["budget", companyId] });
    qc.invalidateQueries({ queryKey: ["company", companyId] });
    qc.invalidateQueries({ queryKey: ["agents", companyId] });
  };
  const setCompany = useMutation({
    mutationFn: (v: number | null) => api.updateCompany(companyId, { budgetMonthlyUsd: v }),
    onSuccess: refresh,
  });
  const setAgent = useMutation({
    mutationFn: ({ id, v }: { id: string; v: number | null }) => api.updateAgent(companyId, id, { budgetMonthlyUsd: v }),
    onSuccess: refresh,
  });

  const month = status.data
    ? new Date(status.data.monthStart).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" })
    : "";
  const byId = new Map<string, Agent>(agents.data?.map((a) => [a.id, a]));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Budgets</h1>
          <p className="sub">
            Monthly spending caps. Each run may spend only what is left; an agent that runs out is paused until you raise its
            budget or a new month starts.
          </p>
        </div>
      </div>
      <ErrorBox error={status.error ?? company.error ?? setCompany.error ?? setAgent.error} />
      {status.isLoading || !status.data || !company.data ? (
        <Loading />
      ) : (
        <>
          <div className="panel stack" style={{ gap: 10 }}>
            <div className="row" style={{ marginTop: 0, justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <h2 style={{ margin: 0 }}>Company budget · {month}</h2>
                <p className="small sub" style={{ margin: "4px 0 0" }}>
                  Covers every agent. When it runs out, all agents pause and running work stops.
                </p>
              </div>
              <BudgetEditor
                label="Company monthly budget in US dollars"
                value={company.data.budgetMonthlyUsd}
                saving={setCompany.isPending}
                onSave={(v) => setCompany.mutate(v)}
              />
            </div>
            <BudgetMeter line={status.data.company} />
          </div>

          <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
            <h2 style={{ padding: "14px 16px 0" }}>Agents</h2>
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th style={{ width: 300 }}>This month</th>
                  <th style={{ width: 210 }}>Monthly budget</th>
                </tr>
              </thead>
              <tbody>
                {status.data.agents.map((line) => {
                  const agent = byId.get(line.agentId);
                  return (
                    <tr key={line.agentId}>
                      <td>
                        <strong>{agent?.name ?? "Unknown agent"}</strong>
                        <div className="small sub">
                          {agent?.title}
                          {agent && agent.provider !== "claude" && ` · ${PROVIDER_LABELS[agent.provider]}`}
                        </div>
                        {line.status === "paused" && (
                          <span className="badge paused" style={{ marginTop: 4 }}>
                            {pauseLabel(line.pausedReason)}
                          </span>
                        )}
                      </td>
                      <td>
                        <BudgetMeter line={line} />
                      </td>
                      <td>
                        <BudgetEditor
                          label={`Monthly budget for ${agent?.name ?? "agent"} in US dollars`}
                          value={line.budgetUsd}
                          saving={setAgent.isPending}
                          onSave={(v) => setAgent.mutate({ id: line.agentId, v })}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="small sub">
            Spend is checked between an agent's steps, so a run can go over its cap by the cost of one step. Dollar
            budgets limit Claude agents only: ChatGPT (Codex) and Gemini agents run on your plan, which reports tokens
            rather than dollars, so they count against that plan's own limits instead. Local models run on your own
            computer and cost nothing, so they never use up a budget.
          </p>
        </>
      )}
    </div>
  );
}
