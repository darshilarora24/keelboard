// Manual check: starts Codex with the exact arguments Keelboard uses and prints its JSON events.
// Usage: node --import tsx scripts/probe-codex.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mcpEnv, resolveCli, runCli } from "../src/runner/cli.js";
import { buildCodexArgs } from "../src/runner/codex.js";
import type { RunContext } from "../src/runner/types.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-codex-"));
const ctx = {
  run: { id: "probe" },
  agent: { model: process.argv[2] ?? "" },
  company: { id: "probe-company" },
  apiUrl: "http://127.0.0.1:9",
  token: "probe-token",
  systemPrompt: 'You are "Ava", CEO.\nUse the keelboard tools.\\ Back\\slash and "quotes" survive.',
  prompt: "Call the keelboard whoami tool, then reply with one word.",
  workspaceDir: dir,
  runDir: dir,
  maxBudgetUsd: null,
} as unknown as RunContext;

const cli = resolveCli("codex");
if (!cli) throw new Error("codex not found");
const controller = new AbortController();
setTimeout(() => controller.abort(), Number(process.env.PROBE_MS ?? 30000));
const res = await runCli({
  cli,
  args: buildCodexArgs(ctx),
  cwd: dir,
  env: { ...process.env, ...mcpEnv(ctx) },
  stdin: ctx.prompt,
  hooks: { emit: (k, t) => console.log(`[${k}] ${t.slice(0, 300)}`), signal: controller.signal },
  onLine: (l) => console.log(l.slice(0, 400)),
});
console.log("exit", res.exitCode, res.spawnError ?? "");
