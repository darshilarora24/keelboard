import type {
  ActivityEntry,
  Agent,
  Approval,
  ApprovalStatus,
  BudgetStatus,
  Comment,
  Company,
  CompanyAnalytics,
  Memory,
  OrgDesign,
  OrgDesignAgent,
  Provider,
  ProviderStatus,
  Run,
  RunEvent,
  Task,
  TaskDetail,
  TaskStatus,
} from "@keelboard/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `${method} ${path} failed (${res.status})`);
  return data as T;
}

const c = (companyId: string) => `/companies/${companyId}`;

export const api = {
  companies: () => request<Company[]>("GET", "/companies"),
  company: (id: string) => request<Company>("GET", c(id)),
  updateCompany: (id: string, patch: { name?: string; mission?: string; budgetMonthlyUsd?: number | null }) =>
    request<Company>("PATCH", c(id), patch),

  providers: () => request<ProviderStatus[]>("GET", "/providers"),
  budget: (cid: string) => request<BudgetStatus>("GET", `${c(cid)}/budget`),
  approvals: (cid: string, status?: ApprovalStatus) =>
    request<Approval[]>("GET", `${c(cid)}/approvals${status ? `?status=${status}` : ""}`),
  decideApproval: (cid: string, id: string, approve: boolean, note: string) =>
    request<Approval>("POST", `${c(cid)}/approvals/${id}/${approve ? "approve" : "reject"}`, { note }),
  createCompany: (input: { name: string; mission?: string; prefix?: string; team?: OrgDesignAgent[] }) =>
    request<Company>("POST", "/companies", input),
  designOrg: (description: string, size: "small" | "medium" | "large") =>
    request<OrgDesign>("POST", "/org-designs", { description, size }),
  hireTeam: (cid: string, agents: OrgDesignAgent[]) => request<Agent[]>("POST", `${c(cid)}/agents/bulk`, { agents }),

  analytics: (cid: string, days: number) => request<CompanyAnalytics>("GET", `${c(cid)}/analytics?days=${days}`),

  memories: (cid: string, q = "") =>
    request<Memory[]>("GET", `${c(cid)}/memories${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`),
  createMemory: (cid: string, input: { title?: string; content: string; tags?: string[]; pinned?: boolean }) =>
    request<Memory>("POST", `${c(cid)}/memories`, input),
  updateMemory: (cid: string, id: string, patch: { title?: string; content?: string; tags?: string[]; pinned?: boolean }) =>
    request<Memory>("PATCH", `${c(cid)}/memories/${id}`, patch),
  deleteMemory: (cid: string, id: string) => request<null>("DELETE", `${c(cid)}/memories/${id}`),

  agents: (cid: string) => request<Agent[]>("GET", `${c(cid)}/agents`),
  createAgent: (
    cid: string,
    input: {
      name: string;
      title: string;
      reportsTo: string | null;
      instructions?: string;
      model?: string;
      provider?: Provider;
      budgetMonthlyUsd?: number | null;
    },
  ) => request<Agent>("POST", `${c(cid)}/agents`, input),
  updateAgent: (cid: string, id: string, patch: Partial<Agent>) =>
    request<Agent>("PATCH", `${c(cid)}/agents/${id}`, patch),
  wakeAgent: (cid: string, id: string) => request<Run>("POST", `${c(cid)}/agents/${id}/wake`),

  tasks: (cid: string) => request<Task[]>("GET", `${c(cid)}/tasks`),
  task: (cid: string, ref: string) => request<TaskDetail>("GET", `${c(cid)}/tasks/${encodeURIComponent(ref)}`),
  createTask: (
    cid: string,
    input: { title: string; description?: string; assigneeAgentId: string | null; parentId?: string | null },
  ) => request<Task>("POST", `${c(cid)}/tasks`, input),
  updateTask: (
    cid: string,
    ref: string,
    patch: { status?: TaskStatus; assigneeAgentId?: string | null; title?: string; description?: string },
  ) => request<Task>("PATCH", `${c(cid)}/tasks/${encodeURIComponent(ref)}`, patch),
  addComment: (cid: string, ref: string, body: string) =>
    request<Comment>("POST", `${c(cid)}/tasks/${encodeURIComponent(ref)}/comments`, { body }),

  activity: (cid: string) => request<ActivityEntry[]>("GET", `${c(cid)}/activity`),
  runs: (cid: string, filter: { taskId?: string; agentId?: string } = {}) => {
    const qs = new URLSearchParams(filter as Record<string, string>).toString();
    return request<Run[]>("GET", `${c(cid)}/runs${qs ? `?${qs}` : ""}`);
  },
  run: (cid: string, id: string) => request<Run & { events: RunEvent[] }>("GET", `${c(cid)}/runs/${id}`),
  cancelRun: (cid: string, id: string) => request<Run>("POST", `${c(cid)}/runs/${id}/cancel`),
};

/** Creates a ready-to-demo company: a CEO with a Creative Director and a CMO reporting to them. */
export async function createDemoCompany(name: string, mission: string): Promise<Company> {
  const company = await api.createCompany({ name, mission });
  const ceo = await api.createAgent(company.id, {
    name: "Ava",
    title: "CEO",
    reportsTo: null,
    instructions:
      "You set direction and delegate. For any task that needs creative and marketing input, give the Creative " +
      "Director and the CMO one sub-task each, then combine their results into a single plan with clear next steps.",
  });
  await api.createAgent(company.id, {
    name: "Cole",
    title: "Creative Director",
    reportsTo: ceo.id,
    instructions: "You own brand, visual identity and creative concepts. Deliver concrete concepts, not generalities.",
  });
  await api.createAgent(company.id, {
    name: "Mira",
    title: "CMO",
    reportsTo: ceo.id,
    instructions: "You own positioning, channels and launch messaging. Deliver a concise, prioritised plan.",
  });
  return company;
}
