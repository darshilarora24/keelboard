import { PROVIDER_LABELS } from "@keelboard/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { Markdown } from "../Markdown";
import { tokens, Badge, Elapsed, ErrorBox, Loading, agentLabel, timeAgo, useAgents, useCompanyId } from "../components";

export function RunsPage() {
  const companyId = useCompanyId();
  const { runId } = useParams();
  const runs = useQuery({ queryKey: ["runs", companyId], queryFn: () => api.runs(companyId) });
  const agents = useAgents(companyId);
  const tasks = useQuery({ queryKey: ["tasks", companyId], queryFn: () => api.tasks(companyId) });
  const selected = runId ?? runs.data?.find((r) => r.status === "running")?.id ?? runs.data?.[0]?.id;
  const taskLabel = (id: string | null) => {
    const t = tasks.data?.find((x) => x.id === id);
    return t ? `${t.identifier} ${t.title}` : "";
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Live runs</h1>
          <p className="sub">Every time an agent wakes up it gets a run. Logs stream here as the agent works.</p>
        </div>
      </div>
      <ErrorBox error={runs.error} />
      {runs.isLoading ? (
        <Loading />
      ) : !runs.data?.length ? (
        <div className="panel empty">No runs yet. Assign a task to an agent and its run appears here.</div>
      ) : (
        <div className="grid2" style={{ gridTemplateColumns: "minmax(280px, 1fr) minmax(0, 2fr)" }}>
          <div className="run-list">
            {runs.data.map((r) => (
              <Link key={r.id} to={`/c/${companyId}/runs/${r.id}`} className={`run-item ${r.id === selected ? "selected" : ""}`}>
                <Badge value={r.status} />
                <span style={{ minWidth: 0 }}>
                  <div className="small">
                    <strong>{agentLabel(agents.data, r.agentId)}</strong>
                  </div>
                  <div className="small sub" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {taskLabel(r.taskId) || r.reason}
                  </div>
                </span>
                <span className="small sub">{r.startedAt ? <Elapsed start={r.startedAt} end={r.finishedAt} /> : timeAgo(r.createdAt)}</span>
              </Link>
            ))}
          </div>
          {selected && <RunDetail companyId={companyId} runId={selected} taskLabel={taskLabel} />}
        </div>
      )}
    </div>
  );
}

function RunDetail({ companyId, runId, taskLabel }: { companyId: string; runId: string; taskLabel: (id: string | null) => string }) {
  const run = useQuery({ queryKey: ["run", companyId, runId], queryFn: () => api.run(companyId, runId) });
  const agents = useAgents(companyId);
  const cancel = useMutation({ mutationFn: () => api.cancelRun(companyId, runId) });
  const logRef = useRef<HTMLDivElement>(null);
  const count = run.data?.events.length ?? 0;
  useEffect(() => {
    const el = logRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [count]);

  if (run.isLoading) return <Loading />;
  if (!run.data) return <ErrorBox error={run.error ?? "Run not found"} />;
  const r = run.data;
  const task = taskLabel(r.taskId);
  const active = r.status === "running" || r.status === "queued";

  return (
    <div className="stack">
      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div className="row">
            <Badge value={r.status} />
            <strong>{agentLabel(agents.data, r.agentId)}</strong>
            {r.status === "running" && <span className="dot pulse" />}
          </div>
          {active && (
            <button className="danger" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
              Stop run
            </button>
          )}
        </div>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Why</dt>
          <dd className="small">{r.reason}</dd>
          {task && (
            <>
              <dt>Task</dt>
              <dd className="small">
                <Link to={`/c/${companyId}/tasks/${task.split(" ")[0]}`}>{task}</Link>
              </dd>
            </>
          )}
          <dt>Duration</dt>
          <dd className="small">{r.startedAt ? <Elapsed start={r.startedAt} end={r.finishedAt} /> : "waiting to start"}</dd>
          {r.provider && (
            <>
              <dt>Ran on</dt>
              <dd className="small">{PROVIDER_LABELS[r.provider]}</dd>
            </>
          )}
          {r.costUsd != null && (
            <>
              <dt>Cost</dt>
              <dd className="small">{r.provider === "local" ? "Free (local model)" : `$${r.costUsd.toFixed(4)}`}</dd>
            </>
          )}
          {r.inputTokens != null && (
            <>
              <dt>Tokens</dt>
              <dd className="small">
                {tokens(r.inputTokens)} in · {tokens(r.outputTokens ?? 0)} out
              </dd>
            </>
          )}
        </dl>
        {r.error && <div className="error" style={{ marginTop: 10 }}>{r.error}</div>}
        <ErrorBox error={cancel.error} />
      </div>
      <div className="log" ref={logRef}>
        {r.events.length === 0 && <div className="sub">{active ? "Waiting for output…" : "No output recorded."}</div>}
        {r.events.map((e) => (
          <div key={e.id} className="line">
            <span className="ts">{new Date(e.ts).toLocaleTimeString([], { hour12: false })}</span>
            <span className={`kind ${e.kind}`}>{e.kind}</span>
            <span className="text">{e.text}</span>
          </div>
        ))}
      </div>
      {r.summary && (
        <div className="panel">
          <h3>Final message</h3>
          <Markdown text={r.summary} />
        </div>
      )}
    </div>
  );
}
