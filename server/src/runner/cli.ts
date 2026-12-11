import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { RunHooks } from "./types.js";

const isWindows = process.platform === "win32";

/** How to start a CLI: the program and any arguments that come before the CLI's own. */
export interface CliCommand {
  command: string;
  prefixArgs: string[];
}

/**
 * Reads an npm `.cmd` shim and returns what it really starts. Shims run either an .exe (Claude Code) or a
 * Node script (Codex, Gemini CLI). .cmd files can only be started through cmd.exe, which mangles arguments, so
 * Keelboard starts the target directly.
 */
export function commandFromCmdShim(cmdFile: string): CliCommand | null {
  const text = fs.readFileSync(cmdFile, "utf8");
  // Shims for Node scripts first test for a bundled "%dp0%\node.exe", so the target is the last path that exists.
  const targets = [...text.matchAll(/"%dp0%\\([^"]+?\.(exe|js|mjs|cjs))"/gi)]
    .map((m) => ({ file: path.join(path.dirname(cmdFile), m[1]), exe: m[2].toLowerCase() === "exe" }))
    .filter((t) => path.basename(t.file).toLowerCase() !== "node.exe" && fs.existsSync(t.file));
  const target = targets.at(-1);
  if (!target) return null;
  return target.exe ? { command: target.file, prefixArgs: [] } : { command: process.execPath, prefixArgs: [target.file] };
}

/** Finds a CLI by name on PATH (or at a configured path), looking through npm shims on Windows. */
export function resolveCli(name: string, configured = ""): CliCommand | null {
  const fromFile = (file: string): CliCommand | null => {
    if (!fs.existsSync(file)) return null;
    if (/\.cmd$/i.test(file)) return commandFromCmdShim(file);
    if (/\.(m|c)?js$/i.test(file)) return { command: process.execPath, prefixArgs: [file] };
    return { command: file, prefixArgs: [] };
  };
  if (configured) return fromFile(configured);
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const names = isWindows ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const dir of dirs) {
    for (const n of names) {
      const found = fromFile(path.join(dir, n));
      if (found) return found;
    }
  }
  return null;
}

/** Runs a CLI briefly and returns its output, e.g. for `--version`. */
export function runQuick(cli: CliCommand, args: string[], timeoutMs = 20000): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(cli.command, [...cli.prefixArgs, ...args], { encoding: "utf8", timeout: timeoutMs, windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

export function killTree(pid: number | undefined): void {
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

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}… (${s.length - n} more chars)` : s;
}

/**
 * Starts a CLI for one run: writes the prompt to stdin, hands each stdout line to onLine, logs stderr, and
 * kills the whole process tree when the run is stopped.
 */
export function runCli(opts: {
  cli: CliCommand;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: string;
  hooks: RunHooks;
  onLine: (line: string) => void;
}): Promise<{ exitCode: number | null; stderrTail: string; spawnError?: string }> {
  const { cli, hooks } = opts;
  return new Promise((resolve) => {
    const child = spawn(cli.command, [...cli.prefixArgs, ...opts.args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: !isWindows,
    });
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
        if (line) opts.onLine(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      for (const l of chunk.split(/\r?\n/)) if (l.trim()) hooks.emit("stderr", l);
    });
    child.on("error", (err) => {
      hooks.signal.removeEventListener("abort", onAbort);
      resolve({ exitCode: null, stderrTail, spawnError: err.message });
    });
    child.on("close", (code) => {
      hooks.signal.removeEventListener("abort", onAbort);
      if (stdoutBuf.trim()) opts.onLine(stdoutBuf.trim());
      resolve({ exitCode: code, stderrTail });
    });
    child.stdin.on("error", () => {
      /* the CLI exited before reading its prompt; the close handler reports why */
    });
    child.stdin.end(opts.stdin);
  });
}

/** Environment for the Keelboard MCP server a run's CLI starts. */
export function mcpEnv(ctx: { apiUrl: string; token: string; company: { id: string } }): Record<string, string> {
  return { KEELBOARD_API_URL: ctx.apiUrl, KEELBOARD_RUN_TOKEN: ctx.token, KEELBOARD_COMPANY_ID: ctx.company.id };
}
