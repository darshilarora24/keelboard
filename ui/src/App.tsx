import { useQuery } from "@tanstack/react-query";
import { Navigate, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { api } from "./api";
import { Loading } from "./components";
import { useCompanyStream } from "./live";
import { ActivityPage } from "./pages/Activity";
import { ApprovalsPage } from "./pages/Approvals";
import { BudgetsPage } from "./pages/Budgets";
import { MemoryPage } from "./pages/Memory";
import { ScorecardsPage } from "./pages/Scorecards";
import { NewCompanyPage } from "./pages/NewCompany";
import { OrgPage } from "./pages/Org";
import { RunsPage } from "./pages/Runs";
import { TaskDetailPage } from "./pages/TaskDetail";
import { TasksPage } from "./pages/Tasks";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/new" element={<Shell><NewCompanyPage /></Shell>} />
      <Route path="/c/:companyId/*" element={<CompanyShell />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function Home() {
  const companies = useQuery({ queryKey: ["companies"], queryFn: api.companies });
  if (companies.isLoading) return <Loading />;
  const first = companies.data?.[0];
  return <Navigate to={first ? `/c/${first.id}/tasks` : "/new"} replace />;
}

function CompanyShell() {
  const { companyId } = useParams();
  return (
    <Shell companyId={companyId}>
      <Routes>
        <Route path="tasks" element={<TasksPage />} />
        <Route path="tasks/:taskRef" element={<TaskDetailPage />} />
        <Route path="org" element={<OrgPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:runId" element={<RunsPage />} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="scorecards" element={<ScorecardsPage />} />
        <Route path="memory" element={<MemoryPage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="budgets" element={<BudgetsPage />} />
        <Route path="*" element={<Navigate to="tasks" replace />} />
      </Routes>
    </Shell>
  );
}

function Shell({ companyId, children }: { companyId?: string; children: React.ReactNode }) {
  const navigate = useNavigate();
  const companies = useQuery({ queryKey: ["companies"], queryFn: api.companies });
  const runs = useQuery({
    queryKey: ["runs", companyId],
    queryFn: () => api.runs(companyId!),
    enabled: Boolean(companyId),
  });
  const pending = useQuery({
    queryKey: ["approvals", companyId],
    queryFn: () => api.approvals(companyId!),
    enabled: Boolean(companyId),
  });
  const connected = useCompanyStream(companyId);
  const waiting = pending.data?.filter((a) => a.status === "pending").length ?? 0;
  const live = runs.data?.filter((r) => r.status === "running").length ?? 0;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <img src="/favicon.svg" alt="" />
          Keelboard
        </div>
        <select
          aria-label="Company"
          value={companyId ?? ""}
          onChange={(e) => navigate(e.target.value === "__new" ? "/new" : `/c/${e.target.value}/tasks`)}
        >
          {!companyId && <option value="">Choose a company</option>}
          {companies.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value="__new">+ New company…</option>
        </select>
        {companyId && (
          <nav className="nav">
            <NavLink to={`/c/${companyId}/tasks`}>Tasks</NavLink>
            <NavLink to={`/c/${companyId}/approvals`}>
              Approvals
              {waiting > 0 && (
                <span className="count" aria-label={`${waiting} waiting`}>
                  {waiting}
                </span>
              )}
            </NavLink>
            <NavLink to={`/c/${companyId}/org`}>Org chart</NavLink>
            <NavLink to={`/c/${companyId}/runs`}>
              Live runs
              {live > 0 && (
                <span className="row small">
                  <span className="dot pulse" /> {live}
                </span>
              )}
            </NavLink>
            <NavLink to={`/c/${companyId}/scorecards`}>Scorecards</NavLink>
            <NavLink to={`/c/${companyId}/budgets`}>Budgets</NavLink>
            <NavLink to={`/c/${companyId}/memory`}>Memory</NavLink>
            <NavLink to={`/c/${companyId}/activity`}>Activity</NavLink>
          </nav>
        )}
        {companyId && (
          <div className="foot">
            <span className={`dot ${connected ? "on" : ""}`} />
            {connected ? "Live updates on" : "Reconnecting…"}
          </div>
        )}
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
