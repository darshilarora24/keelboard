import { PROVIDER_LABELS, type ActivityEntry, type Agent, type Provider } from "@keelboard/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ErrorBox, Loading, agentLabel, timeAgo, useAgents, useCompanyId } from "../components";

const money = (v: unknown) => (typeof v === "number" ? `$${v.toFixed(2)}` : "no cap");

function describe(a: ActivityEntry, agents: Agent[] | undefined): string {
  const d = a.details as Record<string, any>;
  const who = (id: unknown) => agentLabel(agents, (id as string) ?? null);
  switch (a.action) {
    case "company.created":
      return `created the company ${d.name}`;
    case "company.updated":
      return "budgetMonthlyUsd" in d
        ? `set the company's monthly budget to ${money(d.budgetMonthlyUsd)}`
        : "updated the company";
    case "agent.created":
      return `hired ${d.name} as ${d.title}`;
    case "agent.updated":
      if (d.status === "paused" && d.pausedReason && d.pausedReason !== "board")
        return `paused ${who(a.entityId)}: ${d.pausedReason === "agent_budget" ? "its" : "the company's"} budget is used up`;
      if (d.status === "active" && a.actorType === "system") return `resumed ${who(a.entityId)}: budget available again`;
      if (d.status) return `set ${who(a.entityId)} to ${d.status}`;
      if (typeof d.provider === "string") return `switched ${who(a.entityId)} to ${PROVIDER_LABELS[d.provider as Provider] ?? d.provider}`;
      if ("budgetMonthlyUsd" in d) return `set ${who(a.entityId)}'s monthly budget to ${money(d.budgetMonthlyUsd)}`;
      return `updated ${who(a.entityId)}`;
    case "budget.warning":
      return `${d.scope === "company" ? "the company" : who(d.agentId)} has used ${Math.round(d.usedRatio * 100)}% of ${d.scope === "company" ? "its" : "their"} monthly budget (${money(d.spentUsd)} of ${money(d.budgetUsd)})`;
    case "budget.exhausted":
      return d.scope === "company"
        ? `the company's monthly budget is used up; paused ${d.paused?.length ?? 0} agent(s)`
        : `${who(d.agentId)}'s monthly budget is used up; paused them`;
    case "approval.requested":
      return `asked the board: "${d.title}"`;
    case "approval.approved":
      return `approved "${d.title}"${d.note ? `: ${d.note}` : ""}`;
    case "approval.rejected":
      return `rejected "${d.title}"${d.note ? `: ${d.note}` : ""}`;
    case "task.created":
      return `created ${d.identifier} "${d.title}"${d.assigneeAgentId ? ` for ${who(d.assigneeAgentId)}` : ""}`;
    case "task.updated": {
      const parts = Object.entries(d.changes ?? {}).map(([k, v]: [string, any]) =>
        k === "assigneeAgentId" ? `assigned to ${who(v.to)}` : k === "status" ? `${v.from} → ${v.to}` : `changed ${k}`,
      );
      return `updated ${d.identifier}: ${parts.join(", ")}`;
    }
    case "comment.created":
      return `commented on ${d.identifier}: "${d.excerpt}${String(d.excerpt).length >= 140 ? "…" : ""}"`;
    case "run.queued":
      return `queued a run for ${who(d.agentId)} (${d.reason})`;
    case "run.started":
      return `started a run for ${who(d.agentId)}`;
    case "run.succeeded":
      return `run for ${who(d.agentId)} finished`;
    case "run.failed":
      return `run for ${who(d.agentId)} failed${d.error ? `: ${d.error}` : ""}`;
    case "run.cancelled":
      return `run for ${who(d.agentId)} was stopped`;
    case "memory.created":
      return `saved to memory: "${d.title}"`;
    case "memory.updated":
      return `updated memory "${d.title}"`;
    case "memory.deleted":
      return `deleted memory "${d.title}"`;
    case "run.skipped":
      return `did not wake ${who(a.entityId)}: ${d.why}`;
    default:
      return a.action;
  }
}

export function ActivityPage() {
  const companyId = useCompanyId();
  const agents = useAgents(companyId);
  const activity = useQuery({ queryKey: ["activity", companyId], queryFn: () => api.activity(companyId) });
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Activity</h1>
          <p className="sub">Every change, by the board, by agents during their runs, and by the system.</p>
        </div>
      </div>
      <ErrorBox error={activity.error} />
      <div className="panel" style={{ padding: 0 }}>
        {activity.isLoading ? (
          <Loading />
        ) : (
          <table>
            <tbody>
              {activity.data?.map((a) => (
                <tr key={a.id}>
                  <td className="small sub" style={{ width: 90 }} title={a.createdAt}>
                    {timeAgo(a.createdAt)}
                  </td>
                  <td className="small" style={{ width: 200 }}>
                    <strong>{a.actorType === "agent" ? agentLabel(agents.data, a.actorId) : a.actorType === "board" ? "Board" : "System"}</strong>
                  </td>
                  <td className="small">
                    {describe(a, agents.data)}
                    {a.runId && (
                      <>
                        {" · "}
                        <Link to={`/c/${companyId}/runs/${a.runId}`}>run</Link>
                      </>
                    )}
                    {a.entityType === "approval" && (
                      <>
                        {" · "}
                        <Link to={`/c/${companyId}/approvals`}>view</Link>
                      </>
                    )}
                    {a.entityType === "run" && (
                      <>
                        {" · "}
                        <Link to={`/c/${companyId}/runs/${a.entityId}`}>view</Link>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
