import type { Task } from "@keelboard/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { AgentSelect, Badge, ErrorBox, Loading, agentLabel, timeAgo, useAgents, useCompanyId } from "../components";

export function TasksPage() {
  const companyId = useCompanyId();
  const company = useQuery({ queryKey: ["company", companyId], queryFn: () => api.company(companyId) });
  const tasks = useQuery({ queryKey: ["tasks", companyId], queryFn: () => api.tasks(companyId) });
  const agents = useAgents(companyId);
  const [showForm, setShowForm] = useState(false);

  const top = tasks.data?.filter((t) => !t.parentId) ?? [];
  const childrenOf = (id: string) => tasks.data?.filter((t) => t.parentId === id) ?? [];
  const rows: Array<{ task: Task; depth: number }> = [];
  const walk = (t: Task, depth: number) => {
    rows.push({ task: t, depth });
    for (const c of childrenOf(t.id)) walk(c, depth + 1);
  };
  [...top].reverse().forEach((t) => walk(t, 0));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{company.data?.name ?? "Tasks"}</h1>
          <p className="sub">{company.data?.mission || "Tasks and the sub-tasks agents create for each other."}</p>
        </div>
        <button className="primary" onClick={() => setShowForm((v) => !v)}>
          {showForm ? "Close" : "New task"}
        </button>
      </div>
      {showForm && <NewTaskForm companyId={companyId} onDone={() => setShowForm(false)} />}
      <ErrorBox error={tasks.error} />
      <div className="panel" style={{ padding: 0 }}>
        {tasks.isLoading ? (
          <Loading />
        ) : rows.length === 0 ? (
          <div className="empty">
            No tasks yet. {agents.data?.length ? "Create one and assign it to an agent to get them working." : "Add agents in the Org chart first."}
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 90 }}>ID</th>
                <th>Title</th>
                <th style={{ width: 120 }}>Status</th>
                <th style={{ width: 220 }}>Assignee</th>
                <th style={{ width: 100 }}>Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ task, depth }) => (
                <tr key={task.id} className={depth ? "child" : ""}>
                  <td className="ident" style={{ paddingLeft: 10 + depth * 18 }}>
                    {depth > 0 && "↳ "}
                    {task.identifier}
                  </td>
                  <td>
                    <Link to={`/c/${companyId}/tasks/${task.identifier}`}>{task.title}</Link>
                  </td>
                  <td>
                    <Badge value={task.status} />
                  </td>
                  <td className="small">{agentLabel(agents.data, task.assigneeAgentId)}</td>
                  <td className="small sub">{timeAgo(task.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function NewTaskForm({ companyId, onDone }: { companyId: string; onDone: () => void }) {
  const navigate = useNavigate();
  const agents = useAgents(companyId);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState<string | null>(null);
  const chosen = assignee ?? agents.data?.find((a) => !a.reportsTo)?.id ?? null;

  const create = useMutation({
    mutationFn: () => api.createTask(companyId, { title: title.trim(), description: description.trim(), assigneeAgentId: chosen }),
    onSuccess: (task) => {
      onDone();
      navigate(`/c/${companyId}/tasks/${task.identifier}`);
    },
  });

  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Plan the launch of our new product" autoFocus required />
      </label>
      <label>
        Description
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What does done look like?" />
      </label>
      <label>
        Assignee
        <AgentSelect agents={agents.data} value={chosen} onChange={setAssignee} />
      </label>
      <ErrorBox error={create.error} />
      <div className="form-foot">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!title.trim() || create.isPending}>
          {create.isPending ? "Creating…" : chosen ? "Create and assign" : "Create task"}
        </button>
      </div>
    </form>
  );
}
