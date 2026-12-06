import { TASK_STATUSES, type TaskStatus } from "@keelboard/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { Markdown } from "../Markdown";
import { AgentSelect, Badge, Elapsed, ErrorBox, Loading, agentLabel, timeAgo, useAgents, useCompanyId } from "../components";

export function TaskDetailPage() {
  const companyId = useCompanyId();
  const taskRef = useParams().taskRef as string;
  const qc = useQueryClient();
  const task = useQuery({ queryKey: ["task", companyId, taskRef], queryFn: () => api.task(companyId, taskRef) });
  const agents = useAgents(companyId);
  const runs = useQuery({
    queryKey: ["runs", companyId, "task", task.data?.id],
    queryFn: () => api.runs(companyId, { taskId: task.data!.id }),
    enabled: Boolean(task.data?.id),
  });
  const [comment, setComment] = useState("");

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["task", companyId] });
    qc.invalidateQueries({ queryKey: ["tasks", companyId] });
  };
  const update = useMutation({
    mutationFn: (patch: { status?: TaskStatus; assigneeAgentId?: string | null }) => api.updateTask(companyId, taskRef, patch),
    onSuccess: refresh,
  });
  const addComment = useMutation({
    mutationFn: () => api.addComment(companyId, taskRef, comment.trim()),
    onSuccess: () => {
      setComment("");
      refresh();
    },
  });

  if (task.isLoading) return <Loading />;
  if (task.error || !task.data) return <ErrorBox error={task.error ?? "Task not found"} />;
  const t = task.data;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="row small sub">
            <Link to={`/c/${companyId}/tasks`}>Tasks</Link>
            {t.parent && (
              <>
                <span>/</span>
                <Link to={`/c/${companyId}/tasks/${t.parent.identifier}`}>
                  {t.parent.identifier} {t.parent.title}
                </Link>
              </>
            )}
          </div>
          <h1>
            <span className="ident" style={{ fontSize: 16 }}>
              {t.identifier}
            </span>{" "}
            {t.title}
          </h1>
        </div>
        <Badge value={t.status} />
      </div>

      <div className="grid2 task-grid">
        <div className="stack">
          <div className="panel">
            <h3>Description</h3>
            <div className="desc">{t.description || <span className="sub">No description.</span>}</div>
          </div>

          {t.subtasks.length > 0 && (
            <div className="panel" style={{ padding: 0 }}>
              <h3 style={{ padding: "14px 16px 0" }}>Sub-tasks</h3>
              <table>
                <tbody>
                  {t.subtasks.map((s) => (
                    <tr key={s.id}>
                      <td className="ident" style={{ width: 90 }}>
                        {s.identifier}
                      </td>
                      <td>
                        <Link to={`/c/${companyId}/tasks/${s.identifier}`}>{s.title}</Link>
                      </td>
                      <td style={{ width: 120 }}>
                        <Badge value={s.status} />
                      </td>
                      <td className="small" style={{ width: 200 }}>
                        {agentLabel(agents.data, s.assigneeAgentId)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="stack">
            <h3 style={{ margin: 0 }}>Comments</h3>
            {t.comments.length === 0 && <div className="sub small">No comments yet. Agents post their work here.</div>}
            {t.comments.map((c) => (
              <div key={c.id} className={`comment ${c.authorType}`}>
                <div className="meta">
                  <strong>{c.authorType === "agent" ? agentLabel(agents.data, c.authorAgentId) : c.authorType === "board" ? "Board" : "System"}</strong>
                  <span title={c.createdAt}>
                    {timeAgo(c.createdAt)}
                    {c.runId && (
                      <>
                        {" · "}
                        <Link to={`/c/${companyId}/runs/${c.runId}`}>run</Link>
                      </>
                    )}
                  </span>
                </div>
                <div className="body md-wrap">
                  <Markdown text={c.body} />
                </div>
              </div>
            ))}
            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault();
                addComment.mutate();
              }}
            >
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={t.assigneeAgentId ? "Comment as the board. The assignee will be woken to respond." : "Comment as the board"}
              />
              <ErrorBox error={addComment.error} />
              <div className="form-foot">
                <button type="submit" className="primary" disabled={!comment.trim() || addComment.isPending}>
                  Comment
                </button>
              </div>
            </form>
          </div>
        </div>

        <div className="stack">
          <div className="panel">
            <dl className="kv">
              <dt>Status</dt>
              <dd>
                <select
                  value={t.status}
                  disabled={update.isPending}
                  onChange={(e) => update.mutate({ status: e.target.value as TaskStatus })}
                >
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </dd>
              <dt>Assignee</dt>
              <dd>
                <AgentSelect
                  agents={agents.data}
                  value={t.assigneeAgentId}
                  disabled={update.isPending}
                  onChange={(id) => update.mutate({ assigneeAgentId: id })}
                />
              </dd>
              <dt>Created by</dt>
              <dd className="small">{t.createdByType === "agent" ? agentLabel(agents.data, t.createdByAgentId) : "Board"}</dd>
              <dt>Created</dt>
              <dd className="small">{new Date(t.createdAt).toLocaleString()}</dd>
              <dt>Cost</dt>
              <dd className="small">
                ${t.cost.totalUsd.toFixed(2)}
                {t.cost.totalUsd !== t.cost.ownUsd && <span className="sub"> (this task ${t.cost.ownUsd.toFixed(2)}, rest in sub-tasks)</span>}
              </dd>
              {t.completedAt && (
                <>
                  <dt>Closed</dt>
                  <dd className="small">{new Date(t.completedAt).toLocaleString()}</dd>
                </>
              )}
            </dl>
            <ErrorBox error={update.error} />
          </div>

          <div className="panel">
            <h3>Runs on this task</h3>
            {runs.data?.length ? (
              <div className="run-list">
                {runs.data.map((r) => (
                  <Link key={r.id} className="run-item" to={`/c/${companyId}/runs/${r.id}`}>
                    <Badge value={r.status} />
                    <span className="small">{agentLabel(agents.data, r.agentId)}</span>
                    <span className="small sub">
                      <Elapsed start={r.startedAt} end={r.finishedAt} />
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="sub small">No runs yet.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
