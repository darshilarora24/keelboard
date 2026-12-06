import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RunContext, RunExecutor, RunHooks, RunOutcome } from "./types.js";

const MCP_SCRIPT = fileURLToPath(new URL("../mcp/keelboard-mcp.mjs", import.meta.url));
const isWindows = process.platform === "win32";

/**
 * Finds the Claude Code executable. On Windows, npm installs a `claude.cmd` shim; .cmd files can only be
 * started through cmd.exe, which mangles arguments, so we read the shim and launch the real claude.exe.
 */
export function resolveClaudeBin(configured: string): string | null {
  if (configured) return fs.existsSync(configured) ? configured : null;
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const names = isWindows ? ["claude.exe", "claude.cmd"] : ["claude"];
  for (const dir of dirs) {
    for (const n of names) {
      const candidate = path.join(dir, n);
      if (!fs.existsSync(candidate)) continue;
      if (!candidate.endsWith(".cmd")) return candidate;
      const target = exeFromCmdShim(candidate);
      if (target) return target;
    }
  }
  return null;
}

export function exeFromCmdShim(cmdFile: string): string | null {
  const text = fs.readFileSync(cmdFile, "utf8");
  const m = /"%dp0%\\([^"]+?\.exe)"/i.exec(text);
  if (!m) return null;
  const exe = path.join(path.dirname(cmdFile), m[1]);
  return fs.existsSync(exe) ? exe : null;
}

export function claudeVersion(bin: string): string | null {
  const res = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 20000, windowsHide: true });
  return res.status === 0 ? res.stdout.trim() : null;
}

/** Tools an agent may not use in this version: it works on the board only, through the Keelboard MCP tools. */
const DISALLOWED_TOOLS = ["Bash", "Edit", "Write", "NotebookEdit"];

export function buildClaudeArgs(ctx: RunContext, mcpConfigPath: string, maxTurns: number): string[] {
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--mcp-config",
    mcpConfigPath,
    "--strict-mcp-config",
    "--allowedTools",
    "mcp__keelboard",
    "--disallowedTools",
    ...DISALLOWED_TOOLS,
    "--max-turns",
    String(maxTurns),
    "--append-system-prompt",
    ctx.systemPrompt,
  ];
  if (ctx.agent.model) args.push("--model", ctx.agent.model);
  if (ctx.maxBudgetUsd != null) args.push("--max-budget-usd", Math.max(ctx.maxBudgetUsd, 0.0001).toFixed(4));
  return args;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
  } else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}… (${s.length - n} more chars)` : s;
}

/** Turns one line of `--output-format stream-json` into run-log events. Returns the final result, if any. */
export function handleStreamLine(
  line: string,
  emit: RunHooks["emit"],
): { result?: string; costUsd?: number; isError?: boolean; subtype?: string } | undefined {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    emit("stdout", line);
    return;
  }
  if (msg.type === "system" && msg.subtype === "init") {
    emit("system", `session started · model ${msg.model ?? "default"} · ${msg.tools?.length ?? 0} tools`);
  } else if (msg.type === "assistant") {
    for (const block of msg.message?.content ?? []) {
      if (block.type === "text" && block.text?.trim()) emit("assistant", block.text);
      if (block.type === "tool_use") {
        emit("tool_call", `${String(block.name).replace(/^mcp__keelboard__/, "")} ${truncate(JSON.stringify(block.input), 2000)}`);
      }
    }
  } else if (msg.type === "user") {
    for (const block of msg.message?.content ?? []) {
      if (block.type !== "tool_result") continue;
      const text = Array.isArray(block.content)
        ? block.content.map((c: any) => c.text ?? "").join("\n")
        : String(block.content ?? "");
      emit(block.is_error ? "tool_error" : "tool_result", truncate(text, 2000));
    }
  } else if (msg.type === "result") {
    const result = typeof msg.result === "string" ? msg.result : "";
    emit("result", `${msg.subtype ?? "done"} · ${msg.num_turns ?? "?"} turns${msg.total_cost_usd != null ? ` · $${Number(msg.total_cost_usd).toFixed(4)}` : ""}`);
    return {
      result,
      costUsd: msg.total_cost_usd,
      isError: Boolean(msg.is_error) || msg.subtype !== "success",
      subtype: msg.subtype,
    };
  }
  return;
}

export class ClaudeCliExecutor implements RunExecutor {
  readonly name = "claude-cli";

  constructor(
    private readonly opts: { claudeBin: string; maxTurns: number },
  ) {}

  async execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome> {
    const bin = resolveClaudeBin(this.opts.claudeBin);
    if (!bin) {
      const error = "Claude Code CLI not found. Install it, or set KEELBOARD_CLAUDE_BIN to its path.";
      hooks.emit("system", error);
      return { ok: false, exitCode: null, error };
    }
    const mcpConfigPath = path.join(ctx.runDir, "mcp.json");
    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          keelboard: {
            type: "stdio",
            command: process.execPath,
            args: [MCP_SCRIPT],
            env: {
              KEELBOARD_API_URL: ctx.apiUrl,
              KEELBOARD_RUN_TOKEN: ctx.token,
              KEELBOARD_COMPANY_ID: ctx.company.id,
            },
          },
        },
      }),
      { mode: 0o600 },
    );

    const args = buildClaudeArgs(ctx, mcpConfigPath, this.opts.maxTurns);
    hooks.emit("system", `starting ${path.basename(bin)} in ${ctx.workspaceDir}`);

    return new Promise<RunOutcome>((resolve) => {
      const child = spawn(bin, args, {
        cwd: ctx.workspaceDir,
        env: { ...process.env, KEELBOARD_RUN_TOKEN: ctx.token, KEELBOARD_API_URL: ctx.apiUrl },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: !isWindows,
      });
      let final: ReturnType<typeof handleStreamLine>;
      let stdoutBuf = "";
      let stderrTail = "";

      const onAbort = () => {
        hooks.emit("system", "stopping run");
        killTree(child.pid);
      };
      hooks.signal.addEventListener("abort", onAbort, { once: true });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuf += chunk;
        let nl: number;
        while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (line) final = handleStreamLine(line, hooks.emit) ?? final;
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-4000);
        for (const l of chunk.split(/\r?\n/)) if (l.trim()) hooks.emit("stderr", l);
      });
      child.on("error", (err) => {
        hooks.signal.removeEventListener("abort", onAbort);
        resolve({ ok: false, exitCode: null, error: `could not start Claude Code: ${err.message}` });
      });
      child.on("close", (code) => {
        hooks.signal.removeEventListener("abort", onAbort);
        if (stdoutBuf.trim()) final = handleStreamLine(stdoutBuf.trim(), hooks.emit) ?? final;
        const ok = code === 0 && !final?.isError;
        resolve({
          ok,
          exitCode: code,
          summary: final?.result || undefined,
          costUsd: final?.costUsd,
          error: ok
            ? undefined
            : final?.subtype === "error_max_budget_usd"
              ? "stopped: the run reached what was left of its budget"
              : final?.subtype === "error_max_turns"
                ? "stopped: the run reached its turn limit"
                : final?.isError
                  ? `Claude Code reported an error: ${final.result || final.subtype || "unknown"}`
                  : stderrTail.trim() || `exited with code ${code}`,
        });
      });

      child.stdin.end(ctx.prompt);
    });
  }
}
