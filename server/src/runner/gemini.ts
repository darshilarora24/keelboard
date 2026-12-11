import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mcpEnv, resolveCli, runCli, truncate } from "./cli.js";
import type { RunContext, RunExecutor, RunHooks, RunOutcome } from "./types.js";

const MCP_SCRIPT = fileURLToPath(new URL("../mcp/keelboard-mcp.mjs", import.meta.url));

/**
 * Gemini CLI built-in tools kept away from agents: they work on the board only, through the Keelboard MCP tools.
 * (In headless mode a tool that needs approval is refused anyway; this also hides the read-only ones.)
 */
export const GEMINI_EXCLUDED_TOOLS = [
  "run_shell_command",
  "write_file",
  "replace",
  "read_file",
  "read_many_files",
  "list_directory",
  "glob",
  "grep_search",
  "search_file_content",
  "web_fetch",
  "google_web_search",
  "save_memory",
];

/** Workspace settings for one run: only the Keelboard MCP server, trusted so its tools run without prompts. */
export function geminiSettings(maxTurns: number): object {
  const env = Object.fromEntries(Object.keys(mcpEnv({ apiUrl: "", token: "", company: { id: "" } })).map((k) => [k, `$${k}`]));
  return {
    mcpServers: {
      // The values are $VAR references, so the run token is never written to disk.
      keelboard: { command: process.execPath, args: [MCP_SCRIPT], env, trust: true, timeout: 120000 },
    },
    mcp: { allowed: ["keelboard"] },
    tools: { exclude: GEMINI_EXCLUDED_TOOLS },
    model: { maxSessionTurns: maxTurns },
  };
}

export function buildGeminiArgs(ctx: RunContext): string[] {
  const args = [
    "--output-format",
    "stream-json",
    "--approval-mode",
    "default",
    "--allowed-mcp-server-names",
    "keelboard",
    // The agent's workspace holds this run's settings; trust it for this run only.
    "--skip-trust",
  ];
  if (ctx.agent.model) args.push("--model", ctx.agent.model);
  // The full prompt goes on stdin; -p is appended to it and makes the run non-interactive.
  args.push("--prompt", "Do the work described above now, using the keelboard tools.");
  return args;
}

/** Gemini CLI has no way to add to its system prompt, so the agent's role leads the prompt. */
export function geminiPrompt(ctx: RunContext): string {
  return `# Who you are and how to work\n\n${ctx.systemPrompt}\n\n# This run\n\n${ctx.prompt}\n`;
}

export interface GeminiResult {
  lastMessage?: string;
  status?: string;
  error?: string;
  inputTokens?: number;
  outputTokens?: number;
}

/** Parses `--output-format stream-json`. Assistant text arrives in chunks, so it is buffered into whole messages. */
export class GeminiStream {
  readonly state: GeminiResult = {};
  private text = "";

  constructor(private readonly emit: RunHooks["emit"]) {}

  private flush(): void {
    if (this.text.trim()) {
      this.state.lastMessage = this.text.trim();
      this.emit("assistant", this.state.lastMessage);
    }
    this.text = "";
  }

  line(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      this.emit("stdout", line);
      return;
    }
    if (msg.type === "message") {
      if (msg.role === "assistant") this.text += String(msg.content ?? "");
      return;
    }
    this.flush();
    switch (msg.type) {
      case "init":
        this.emit("system", `Gemini session started · model ${msg.model ?? "default"}`);
        break;
      case "tool_use":
        this.emit("tool_call", `${String(msg.tool_name).replace(/^mcp_keelboard_/, "")} ${truncate(JSON.stringify(msg.parameters ?? {}), 2000)}`);
        break;
      case "tool_result":
        if (msg.status === "error") this.emit("tool_error", truncate(String(msg.error?.message ?? "tool failed"), 2000));
        else this.emit("tool_result", truncate(String(msg.output ?? "done"), 2000));
        break;
      case "error":
        this.emit("system", `${msg.severity ?? "error"}: ${msg.message ?? ""}`);
        break;
      case "result": {
        const s = msg.stats ?? {};
        this.state.status = msg.status;
        if (msg.status !== "success") this.state.error = String(msg.error?.message ?? "the run failed");
        if (s.input_tokens != null) this.state.inputTokens = Number(s.input_tokens) || 0;
        if (s.output_tokens != null) this.state.outputTokens = Number(s.output_tokens) || 0;
        this.emit(
          "result",
          `${msg.status ?? "done"}${s.tool_calls != null ? ` · ${s.tool_calls} tool calls` : ""}${s.total_tokens != null ? ` · ${s.total_tokens} tokens` : ""}`,
        );
        break;
      }
    }
  }

  end(): GeminiResult {
    this.flush();
    return this.state;
  }
}

/** Where Gemini CLI keeps its sign-in (GEMINI_CLI_HOME moves the whole .gemini folder). */
export function geminiSignedIn(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_GENAI_USE_VERTEXAI) return true;
  const home = env.GEMINI_CLI_HOME || os.homedir();
  return fs.existsSync(path.join(home, ".gemini", "oauth_creds.json"));
}

const GEMINI_EXIT: Record<number, string> = {
  42: "Gemini CLI rejected the input or its arguments",
  53: "stopped: the run reached its turn limit",
};

/** Runs an agent through Google's Gemini CLI, signed in with the user's Google account (or an API key). */
export class GeminiCliExecutor implements RunExecutor {
  readonly name = "gemini-cli";

  constructor(private readonly opts: { geminiBin: string; maxTurns: number }) {}

  async execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome> {
    const cli = resolveCli("gemini", this.opts.geminiBin);
    if (!cli) {
      const error = "Gemini CLI not found. Install it with `npm install -g @google/gemini-cli`, or set KEELBOARD_GEMINI_BIN.";
      hooks.emit("system", error);
      return { ok: false, exitCode: null, error };
    }
    if (!geminiSignedIn()) {
      const error = "Gemini CLI is not signed in. Run `gemini` once and choose Sign in with Google.";
      hooks.emit("system", error);
      return { ok: false, exitCode: null, error };
    }
    if (ctx.maxBudgetUsd != null) {
      hooks.emit("system", "Gemini CLI does not report dollar costs, so the budget cap does not apply to this run");
    }

    const settingsDir = path.join(ctx.workspaceDir, ".gemini");
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify(geminiSettings(this.opts.maxTurns), null, 2), {
      mode: 0o600,
    });

    hooks.emit("system", `starting Gemini CLI in ${ctx.workspaceDir}`);
    const stream = new GeminiStream(hooks.emit);
    const { exitCode, stderrTail, spawnError } = await runCli({
      cli,
      args: buildGeminiArgs(ctx),
      cwd: ctx.workspaceDir,
      env: { ...process.env, ...mcpEnv(ctx), GEMINI_CLI_TRUST_WORKSPACE: "true" },
      stdin: geminiPrompt(ctx),
      hooks,
      onLine: (line) => stream.line(line),
    });
    if (spawnError) return { ok: false, exitCode: null, error: `could not start Gemini CLI: ${spawnError}` };
    const result = stream.end();
    const ok = exitCode === 0 && result.status === "success";
    return {
      ok,
      exitCode,
      summary: result.lastMessage,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      error: ok
        ? undefined
        : result.error
          ? `Gemini CLI reported an error: ${result.error}`
          : (exitCode != null && GEMINI_EXIT[exitCode]) || stderrTail.trim().split(/\r?\n/).at(-1) || `exited with code ${exitCode}`,
    };
  }
}
