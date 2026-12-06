import type { Agent, Approval, BudgetPayload, HirePayload } from "@keelboard/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Badge, ErrorBox, Loading, agentLabel, timeAgo, useAgents, useCompanyId } from "../components";
import { Markdown } from "../Markdown";
import { usd } from "./Budgets";

type View = "pending" | "decided";

const KIND_LABEL: Record<Approval["kind"], string> = { hire: "Hire", budget: "Budget", decision: "Decision" };

export function ApprovalsPage() {
  const companyId = useCompanyId();
  const agents = useAgents(companyId);
  const tasks = useQuery({ queryKey: ["tasks", companyId], queryFn: () => api.tasks(companyId) });
  const all = useQuery({ queryKey: ["approvals", companyId], queryFn: () => api.approvals(companyId) });
  const [view, setView] = useState<View>("pending");

  const pending = all.data?.filter((a) => a.status === "pending") ?? [];
  const decided = all.data?.filter((a) => a.status !== "pending") ?? [];
  const shown = view === "pending" ? pending : decided;
  const taskIdent = (id: string | null) => tasks.data?.find((t) => t.id === id)?.identifier ?? null;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p className="sub">Agents ask the board before hiring, spending more or making a call that is yours to make.</p>
        </div>
        <div className="segmented" role="group" aria-label="Which requests">
          <button className={view === "pending" ? "on" : ""} aria-pressed={view === "pending"} onClick={() => setView("pending")}>
            Waiting ({pending.length})
          </button>
          <button className={view === "decided" ? "on" : ""} aria-pressed={view === "decided"} onClick={() => setView("decided")}>
            Decided
          </button>
        </div>
      </div>
      <ErrorBox error={all.error} />
      {all.isLoading ? (
        <Loading />
      ) : shown.length === 0 ? (
        <div className="panel empty">
          {view === "pending"
            ? "Nothing is waiting for you. Agents file requests here when they need to hire, spend more or get a decision."
            : "No decisions yet."}
        </div>
      ) : (
        shown.map((a) => (
          <ApprovalCard key={a.id} approval={a} agents={agents.data} companyId={companyId} taskIdent={taskIdent(a.taskId)} />
        ))
      )}
    </div>
  );
}

function ApprovalCard({
  approval: a,
  agents,
  companyId,
  taskIdent,
}: {
  approval: Approval;
  agents: Agent[] | undefined;
  companyId: string;
  taskIdent: string | null;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: (approve: boolean) => api.decideApproval(companyId, a.id, approve, note.trim()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["approvals", companyId] });
      qc.invalidateQueries({ queryKey: ["agents", companyId] });
      qc.invalidateQueries({ queryKey: ["budget", companyId] });
    },
  });
  const hiredId = (a.result as { agentId?: string } | null)?.agentId;

  return (
    <article className="panel stack approval" style={{ gap: 10 }} aria-label={a.title}>
      <div className="row" style={{ marginTop: 0, justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <div className="row small sub" style={{ marginTop: 0 }}>
            <span className="tag">{KIND_LABEL[a.kind]}</span>
            <span>
              {a.requestedByAgentId ? agentLabel(agents, a.requestedByAgentId) : "A former agent"} · {timeAgo(a.createdAt)}
            </span>
            {taskIdent && <Link to={`/c/${companyId}/tasks/${taskIdent}`}>{taskIdent}</Link>}
          </div>
          <h2 style={{ margin: "6px 0 0" }}>{a.title}</h2>
        </div>
        {a.status !== "pending" && <Badge value={a.status} />}
      </div>

      {a.details && (
        <Markdown text={a.details} />
      )}
      {a.kind === "hire" && <HireSummary p={a.payload as HirePayload} agents={agents} />}
      {a.kind === "budget" && <BudgetSummary p={a.payload as BudgetPayload} />}

      {a.status === "pending" ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate(true);
          }}
        >
          <label>
            Note to the agent (optional)
            <textarea value={note} onChange={(e) => setNote(e.target.value)} style={{ minHeight: 56 }} placeholder="Why, or what to do instead." />
          </label>
          <ErrorBox error={decide.error} />
          <div className="form-foot">
            <button type="button" className="danger" disabled={decide.isPending} onClick={() => decide.mutate(false)}>
              Reject
            </button>
            <button type="submit" className="primary" disabled={decide.isPending}>
              {a.kind === "hire" ? "Approve and hire" : a.kind === "budget" ? "Approve and raise budget" : "Approve"}
            </button>
          </div>
        </form>
      ) : (
        <p className="small sub" style={{ margin: 0 }}>
          {a.status === "approved" ? "Approved" : "Rejected"} {timeAgo(a.decidedAt)}
          {a.decisionNote ? ` · “${a.decisionNote}”` : ""}
          {hiredId && (
            <>
              {" · "}
              <Link to={`/c/${companyId}/org`}>see {agentLabel(agents, hiredId)} on the org chart</Link>
            </>
          )}
        </p>
      )}
    </article>
  );
}

function HireSummary({ p, agents }: { p: HirePayload; agents: Agent[] | undefined }) {
  return (
    <dl className="facts">
      <dt>Role</dt>
      <dd>
        {p.name} · {p.title}
      </dd>
      <dt>Reports to</dt>
      <dd>{p.reportsTo ? agentLabel(agents, p.reportsTo) : "The board (top level)"}</dd>
      <dt>Monthly budget</dt>
      <dd>{p.budgetMonthlyUsd == null ? "No cap" : usd(p.budgetMonthlyUsd)}</dd>
      {p.model && (
        <>
          <dt>Model</dt>
          <dd>{p.model}</dd>
        </>
      )}
      {p.instructions && (
        <>
          <dt>Instructions</dt>
          <dd style={{ whiteSpace: "pre-wrap" }}>{p.instructions}</dd>
        </>
      )}
    </dl>
  );
}

function BudgetSummary({ p }: { p: BudgetPayload }) {
  return (
    <dl className="facts">
      <dt>Monthly budget</dt>
      <dd>
        {p.fromUsd == null ? "No cap" : usd(p.fromUsd)} → <strong>{usd(p.toUsd)}</strong>
      </dd>
    </dl>
  );
}
