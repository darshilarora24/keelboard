import os from "node:os";
import path from "node:path";

export interface Config {
  /** Folder for the database, the signing secret and agent workspaces. */
  home: string;
  host: string;
  port: number;
  /** Path to the Claude Code CLI, or "" to look it up on PATH. */
  claudeBin: string;
  /** Path to the Codex CLI (codex.cmd, codex.js or an executable), or "" to look it up on PATH. */
  codexBin: string;
  /** Path to the Gemini CLI, or "" to look it up on PATH. */
  geminiBin: string;
  /** OpenAI-compatible endpoint of a local model server, e.g. Ollama's http://127.0.0.1:11434/v1. */
  localUrl: string;
  /** API key for the local model server, if it wants one (Ollama and LM Studio do not). */
  localApiKey: string;
  /** Model local agents use when they name none, or "" for the first model the server lists. */
  localModel: string;
  /** Most agent runs allowed at once across the instance. */
  maxConcurrentRuns: number;
  /** A run is stopped after this many milliseconds. */
  runTimeoutMs: number;
  /** Max agentic turns per run passed to the CLI. */
  maxTurns: number;
  /** Model the org designer uses, or "" for the Claude Code default. */
  designerModel: string;
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(): Config {
  return {
    home: path.resolve(process.env.KEELBOARD_HOME || path.join(os.homedir(), ".keelboard")),
    host: process.env.KEELBOARD_HOST || "127.0.0.1",
    port: intFromEnv("KEELBOARD_PORT", 3737),
    claudeBin: process.env.KEELBOARD_CLAUDE_BIN || "",
    codexBin: process.env.KEELBOARD_CODEX_BIN || "",
    geminiBin: process.env.KEELBOARD_GEMINI_BIN || "",
    localUrl: (process.env.KEELBOARD_LOCAL_URL || "http://127.0.0.1:11434/v1").replace(/\/+$/, ""),
    localApiKey: process.env.KEELBOARD_LOCAL_API_KEY || "",
    localModel: process.env.KEELBOARD_LOCAL_MODEL || "",
    maxConcurrentRuns: intFromEnv("KEELBOARD_MAX_CONCURRENT_RUNS", 3),
    runTimeoutMs: intFromEnv("KEELBOARD_RUN_TIMEOUT_MS", 15 * 60 * 1000),
    maxTurns: intFromEnv("KEELBOARD_MAX_TURNS", 40),
    designerModel: process.env.KEELBOARD_DESIGNER_MODEL || "",
  };
}
