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
  createdAt: string;
}

export interface Agent {
  id: string;
  companyId: string;
  name: string;
  title: string;
  reportsTo: string | null;
  instructions: string;
  model: string;
  status: AgentStatus;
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
  costUsd: number | null;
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
}

/** Events pushed over the company server-sent-events stream. */
export type StreamEvent =
  | { type: "task.changed"; taskId: string }
  | { type: "comment.added"; taskId: string; commentId: string }
  | { type: "agent.changed"; agentId: string }
  | { type: "run.changed"; runId: string; agentId: string; status: RunStatus }
  | { type: "run.event"; runId: string; event: RunEvent }
  | { type: "activity.added"; activityId: string };
