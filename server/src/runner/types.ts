import type { Agent, Company, Run } from "@keelboard/shared";

export interface RunContext {
  run: Run;
  agent: Agent;
  company: Company;
  /** Base URL of this server's API, e.g. http://127.0.0.1:3737 */
  apiUrl: string;
  /** Short-lived bearer token scoped to this run's agent and company. */
  token: string;
  systemPrompt: string;
  prompt: string;
  /** Private working folder for the agent. */
  workspaceDir: string;
  /** Scratch folder for this run, deleted afterwards. */
  runDir: string;
  /** Most this run may spend in USD (what is left of the budgets), or null for no cap. */
  maxBudgetUsd: number | null;
}

export interface RunOutcome {
  ok: boolean;
  exitCode: number | null;
  summary?: string;
  error?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface RunHooks {
  emit(kind: string, text: string): void;
  signal: AbortSignal;
}

/** Something that carries out one agent run, e.g. the Claude Code CLI. */
export interface RunExecutor {
  readonly name: string;
  execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome>;
}
