// Shared domain types for the Keelboard API and UI.

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ["done", "cancelled"];

export const AGENT_STATUSES = ["active", "paused"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const RUN_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export type ActorType = "board" | "agent" | "system";

export interface Company {
  id: string;
  name: string;
  prefix: string;
  mission: string;
  /** Monthly spending cap for the whole company in USD, or null for no cap. */
  budgetMonthlyUsd: number | null;
  createdAt: string;
}

/** Why an agent is paused: by the board, or automatically when a budget ran out. */
export type PauseReason = "board" | "agent_budget" | "company_budget";

/** The command-line agent a run goes through, signed in with the user's own subscription. */
export const PROVIDERS = ["claude", "codex", "gemini", "local"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_LABELS: Record<Provider, string> = {
  claude: "Claude (Claude Code)",
  codex: "ChatGPT (Codex)",
  gemini: "Google (Gemini CLI)",
  local: "Local model (Ollama, LM Studio)",
};

export interface Agent {
  id: string;
  companyId: string;
  name: string;
  title: string;
  reportsTo: string | null;
  instructions: string;
  model: string;
  /** Which CLI runs this agent. */
  provider: Provider;
  status: AgentStatus;
  pausedReason: PauseReason | null;
  /** Monthly spending cap for this agent in USD, or null for no cap. */
  budgetMonthlyUsd: number | null;
  createdAt: string;
}

export interface Task {
  id: string;
  companyId: string;
  identifier: string;
  title: string;
  description: string;
  status: TaskStatus;
  assigneeAgentId: string | null;
  parentId: string | null;
  createdByType: ActorType;
  createdByAgentId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface Comment {
  id: string;
  companyId: string;
  taskId: string;
  authorType: ActorType;
  authorAgentId: string | null;
  runId: string | null;
  body: string;
  createdAt: string;
}

export interface ActivityEntry {
  id: string;
  companyId: string;
  actorType: ActorType;
  actorId: string | null;
  runId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface Run {
  id: string;
  companyId: string;
  agentId: string;
  taskId: string | null;
  reason: string;
  status: RunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  summary: string | null;
  /** Reported by Claude Code only; ChatGPT and Gemini subscription runs report tokens, not dollars. */
  costUsd: number | null;
  /** Provider that ran it (set when the run starts). */
  provider: Provider | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Whether a provider's CLI is installed and signed in on this machine. */
export interface ProviderStatus {
  id: Provider;
  label: string;
  installed: boolean;
  version: string | null;
  signedIn: boolean | null;
  /** What to do next when it is not ready. */
  hint: string | null;
  /** Models the provider offers, when it can list them (local model servers). */
  models?: string[];
}

export interface RunEvent {
  id: number;
  runId: string;
  ts: string;
  kind: string;
  text: string;
}

export interface TaskDetail extends Task {
  comments: Comment[];
  subtasks: Task[];
  parent: Task | null;
  cost: TaskCost;
}

export interface Memory {
  id: string;
  companyId: string;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  createdByType: ActorType;
  createdByAgentId: string | null;
  sourceTaskId: string | null;
  runId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskCost {
  /** Cost of runs whose focus was this task. */
  ownUsd: number;
  /** This task plus every sub-task below it. */
  totalUsd: number;
  runs: number;
}

export interface AgentScorecard {
  agentId: string;
  runs: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  /** succeeded / finished runs, 0..1, null when no run has finished */
  successRate: number | null;
  costUsd: number;
  avgRunSeconds: number | null;
  tasksCompleted: number;
  openTasks: number;
  /** Median hours from a task's creation to its completion, for tasks this agent completed. */
  medianHoursToDone: number | null;
  /** Times one of this agent's tasks was reopened after being marked done. */
  reopened: number;
  memoriesSaved: number;
}

export interface CompanyAnalytics {
  since: string;
  totals: {
    runs: number;
    succeeded: number;
    failed: number;
    costUsd: number;
    tasksCompleted: number;
    openTasks: number;
    avgRunSeconds: number | null;
  };
  agents: AgentScorecard[];
  /** One entry per day in the window, oldest first. */
  daily: Array<{ date: string; costUsd: number; runs: number }>;
  /** The most expensive top-level tasks, cost rolled up over their sub-tasks. */
  topTasks: Array<{ taskId: string; identifier: string; title: string; status: TaskStatus; totalUsd: number }>;
}

export interface OrgDesignAgent {
  /** Short handle used for reportsTo inside the design, e.g. "ceo". */
  key: string;
  name: string;
  title: string;
  reportsTo: string | null;
  instructions: string;
  model: string;
}

export interface OrgDesign {
  companyName: string;
  mission: string;
  rationale: string;
  agents: OrgDesignAgent[];
}

export interface BudgetLine {
  budgetUsd: number | null;
  spentUsd: number;
  /** null when there is no cap */
  remainingUsd: number | null;
  /** spent / budget, null when there is no cap */
  usedRatio: number | null;
}

export interface BudgetStatus {
  /** First instant of the current budget month (UTC). */
  monthStart: string;
  company: BudgetLine;
  agents: Array<BudgetLine & { agentId: string; status: AgentStatus; pausedReason: PauseReason | null }>;
}

export const APPROVAL_KINDS = ["hire", "budget", "decision"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export interface HirePayload {
  name: string;
  title: string;
  reportsTo: string | null;
  instructions: string;
  model: string;
  budgetMonthlyUsd: number | null;
}

export interface BudgetPayload {
  agentId: string;
  fromUsd: number | null;
  toUsd: number;
}

export interface Approval {
  id: string;
  companyId: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  title: string;
  details: string;
  payload: HirePayload | BudgetPayload | Record<string, never>;
  requestedByAgentId: string | null;
  runId: string | null;
  taskId: string | null;
  decisionNote: string | null;
  /** What approving did, e.g. the id of the agent that was hired. */
  result: Record<string, unknown> | null;
  createdAt: string;
  decidedAt: string | null;
}

/** Events pushed over the company server-sent-events stream. */
export type StreamEvent =
  | { type: "task.changed"; taskId: string }
  | { type: "comment.added"; taskId: string; commentId: string }
  | { type: "agent.changed"; agentId: string }
  | { type: "run.changed"; runId: string; agentId: string; status: RunStatus }
  | { type: "run.event"; runId: string; event: RunEvent }
  | { type: "activity.added"; activityId: string }
  | { type: "memory.changed"; memoryId: string }
  | { type: "approval.changed"; approvalId: string }
  | { type: "company.changed" };
