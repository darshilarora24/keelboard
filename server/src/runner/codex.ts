import { fileURLToPath } from "node:url";
import { type CliCommand, mcpEnv, resolveCli, runCli, runQuick, truncate } from "./cli.js";
import type { RunContext, RunExecutor, RunHooks, RunOutcome } from "./types.js";

const MCP_SCRIPT = fileURLToPath(new URL("../mcp/keelboard-mcp.mjs", import.meta.url));

/**
 * Codex features turned off for agent runs. Agents work on the board only, through the Keelboard MCP tools, so
 * the shell, browsers, computer use, plugins and sub-agents stay off (as Bash and Edit are off for Claude Code).
 */
export const CODEX_DISABLED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "image_generation",
  "apps",
  "plugins",
  "remote_plugin",
  "multi_agent",
  "goals",
  "tool_suggest",
  "skill_mcp_dependency_install",
  "hooks",
  "workspace_dependencies",
];

/** A TOML value for `-c key=value`. JSON strings and string arrays are valid TOML. */
const toml = (v: string | string[]) => JSON.stringify(v);

export function buildCodexArgs(ctx: RunContext): string[] {
  const args = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    // The user's own config.toml (their MCP servers, profiles, hooks) stays out of agent runs. Sign-in still comes
    // from CODEX_HOME.
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--cd",
    ctx.workspaceDir,
    "-c",
    `approval_policy=${toml("never")}`,
    "-c",
    `web_search=${toml("disabled")}`,
    "-c",
    `developer_instructions=${toml(ctx.systemPrompt)}`,
    "-c",
    `mcp_servers.keelboard.command=${toml(process.execPath)}`,
    "-c",
    `mcp_servers.keelboard.args=${toml([MCP_SCRIPT])}`,
    // The run token reaches the MCP server through the environment, not the command line.
    "-c",
    `mcp_servers.keelboard.env_vars=${toml(Object.keys(mcpEnv(ctx)))}`,
    "-c",
    `mcp_servers.keelboard.default_tools_approval_mode=${toml("approve")}`,
    "-c",
    "mcp_servers.keelboard.tool_timeout_sec=120",
  ];
  for (const f of CODEX_DISABLED_FEATURES) args.push("--disable", f);
  if (ctx.agent.model) args.push("--model", ctx.agent.model);
  args.push("-");
  return args;
}

export interface CodexResult {
  lastMessage?: string;
  failed?: string;
  completed?: boolean;
  inputTokens?: number;
  outputTokens?: number;
}

const toolName = (item: any) => `${item.server && item.server !== "keelboard" ? `${item.server}.` : ""}${item.tool ?? "tool"}`;

function toolResultText(result: any): string {
  if (result == null) return "";
  if (typeof result === "string") return result;
  if (Array.isArray(result.content)) return result.content.map((c: any) => c.text ?? JSON.stringify(c)).join("\n");
  return JSON.stringify(result);
}

/** Turns one line of `codex exec --json` into run-log events, updating the run's result as it goes. */
export function handleCodexLine(line: string, emit: RunHooks["emit"], state: CodexResult): void {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    emit("stdout", line);
    return;
  }
  const item = msg.item ?? {};
  switch (msg.type) {
    case "thread.started":
      emit("system", "Codex session started");
      break;
    case "item.started":
      if (item.type === "mcp_tool_call") emit("tool_call", `${toolName(item)} ${truncate(JSON.stringify(item.arguments ?? {}), 2000)}`);
      break;
    case "item.completed":
      if (item.type === "agent_message" && item.text?.trim()) {
        state.lastMessage = item.text;
        emit("assistant", item.text);
      } else if (item.type === "reasoning" && item.text?.trim()) {
        emit("thinking", truncate(item.text, 2000));
      } else if (item.type === "mcp_tool_call") {
        const failed = item.status === "failed" || item.error;
        const text = failed ? (item.error?.message ?? toolResultText(item.result)) : toolResultText(item.result);
        emit(failed ? "tool_error" : "tool_result", truncate(text, 2000));
      } else if (item.type === "command_execution") {
        emit("tool_call", `shell ${truncate(String(item.command ?? ""), 500)}`);
      } else if (item.type === "error") {
        emit("system", String(item.message ?? "error"));
      }
      break;
    case "turn.completed": {
      state.completed = true;
      const u = msg.usage ?? {};
      state.inputTokens = (state.inputTokens ?? 0) + (Number(u.input_tokens) || 0);
      state.outputTokens = (state.outputTokens ?? 0) + (Number(u.output_tokens) || 0);
      emit("result", `done · ${state.inputTokens} input tokens · ${state.outputTokens} output tokens`);
      break;
    }
    case "turn.failed":
      state.failed = String(msg.error?.message ?? "the turn failed");
      emit("result", `failed · ${state.failed}`);
      break;
    case "error":
      // Codex reports retries here ("Reconnecting... 2/5"); the outcome comes from turn.completed or turn.failed.
      emit("system", String(msg.message ?? "error"));
      break;
  }
}

export function codexSignedIn(cli: CliCommand): boolean {
  return runQuick(cli, ["login", "status"]).status === 0;
}

/** Runs an agent through the OpenAI Codex CLI, signed in with the user's ChatGPT plan (or an API key). */
export class CodexCliExecutor implements RunExecutor {
  readonly name = "codex-cli";
  private signedInUntil = 0;

  constructor(private readonly opts: { codexBin: string }) {}

  async execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome> {
    const cli = resolveCli("codex", this.opts.codexBin);
    if (!cli) {
      const error = "Codex CLI not found. Install it with `npm install -g @openai/codex`, or set KEELBOARD_CODEX_BIN.";
      hooks.emit("system", error);
      return { ok: false, exitCode: null, error };
    }
    // A signed-out run spends about 20 seconds retrying before it fails, so check first (and remember a pass).
    if (Date.now() > this.signedInUntil) {
      if (!codexSignedIn(cli)) {
        const error = "Codex is not signed in. Run `codex login` and choose Sign in with ChatGPT.";
        hooks.emit("system", error);
        return { ok: false, exitCode: null, error };
      }
      this.signedInUntil = Date.now() + 5 * 60 * 1000;
    }
    if (ctx.maxBudgetUsd != null) {
      hooks.emit("system", "Codex does not report dollar costs, so the budget cap does not apply to this run");
    }

    hooks.emit("system", `starting Codex in ${ctx.workspaceDir}`);
    const state: CodexResult = {};
    const { exitCode, stderrTail, spawnError } = await runCli({
      cli,
      args: buildCodexArgs(ctx),
      cwd: ctx.workspaceDir,
      env: { ...process.env, ...mcpEnv(ctx) },
      stdin: ctx.prompt,
      hooks,
      onLine: (line) => handleCodexLine(line, hooks.emit, state),
    });
    if (spawnError) return { ok: false, exitCode: null, error: `could not start Codex: ${spawnError}` };
    const ok = exitCode === 0 && !state.failed && Boolean(state.completed);
    return {
      ok,
      exitCode,
      summary: state.lastMessage,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      error: ok
        ? undefined
        : state.failed
          ? `Codex reported an error: ${state.failed}`
          : stderrTail.trim().split(/\r?\n/).at(-1) || `exited with code ${exitCode}`,
    };
  }
}
