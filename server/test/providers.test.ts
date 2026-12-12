import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import supertest from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandFromCmdShim, resolveCli } from "../src/runner/cli.js";
import { buildCodexArgs, CODEX_DISABLED_FEATURES, CodexCliExecutor, handleCodexLine } from "../src/runner/codex.js";
import { GeminiCliExecutor, GeminiStream } from "../src/runner/gemini.js";
import { ProviderRouter } from "../src/runner/providers.js";
import type { RunContext } from "../src/runner/types.js";
import { ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
const FAKE_GEMINI = fileURLToPath(new URL("./fixtures/fake-gemini.mjs", import.meta.url));

let kb: Awaited<ReturnType<typeof startTestServer>> | undefined;
let record: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  record = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kb-fake-")), "record.json");
  process.env.FAKE_RECORD = record;
  process.env.GEMINI_API_KEY = "test-key"; // counts as signed in for Gemini CLI
});
afterEach(async () => {
  await kb?.stop();
  kb = undefined;
  for (const k of ["FAKE_RECORD", "FAKE_FAIL", "FAKE_SIGNED_OUT", "GEMINI_API_KEY"]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function setup() {
  const claude = new ScriptedExecutor({});
  kb = await startTestServer(
    new ProviderRouter({
      claude,
      codex: new CodexCliExecutor({ codexBin: FAKE_CODEX }),
      gemini: new GeminiCliExecutor({ geminiBin: FAKE_GEMINI, maxTurns: 12 }),
      local: new ScriptedExecutor({}),
    }),
  );
  const request = supertest.agent(kb.app);
  const seed = await seedCompany(request);
  const base = `/api/companies/${seed.company.id}`;
  return { claude, request, base, ...seed };
}

async function runAs(t: Awaited<ReturnType<typeof setup>>, provider: string) {
  await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ provider }).expect(200);
  const task = (await t.request.post(`${t.base}/tasks`).send({ title: "Write the launch post", assigneeAgentId: t.cmo.id }).expect(201)).body;
  await kb!.orchestrator.idle();
  const [run] = (await t.request.get(`${t.base}/runs`).expect(200)).body;
  const detail = (await t.request.get(`${t.base}/tasks/${task.id}`).expect(200)).body;
  const events = (await t.request.get(`${t.base}/runs/${run.id}`).expect(200)).body.events as { kind: string; text: string }[];
  return { task, run, detail, events };
}

describe("agent providers", () => {
  it("stores each agent's provider, defaulting to Claude", async () => {
    const t = await setup();
    expect(t.ceo.provider).toBe("claude");
    const made = (
      await t.request.post(`${t.base}/agents`).send({ name: "Gil", title: "Researcher", reportsTo: t.ceo.id, provider: "gemini" }).expect(201)
    ).body;
    expect(made.provider).toBe("gemini");
    await t.request.patch(`${t.base}/agents/${made.id}`).send({ provider: "codex" }).expect(200);
    expect((await t.request.get(`${t.base}/agents/${made.id}`)).body.provider).toBe("codex");
    await t.request.patch(`${t.base}/agents/${made.id}`).send({ provider: "grok" }).expect(400);
    // Claude agents still go to the Claude executor.
    await t.request.post(`${t.base}/tasks`).send({ title: "x", assigneeAgentId: t.ceo.id }).expect(201);
    await kb!.orchestrator.idle();
    expect(t.claude.calls).toHaveLength(1);
  });

  it("runs an agent through Codex with only the Keelboard tools", async () => {
    const t = await setup();
    const { run, detail, events } = await runAs(t, "codex");

    expect(run).toMatchObject({
      status: "succeeded",
      provider: "codex",
      summary: "Finished the task.",
      inputTokens: 1200,
      outputTokens: 300,
      costUsd: null,
    });
    expect(detail.status).toBe("done");
    expect(detail.comments).toMatchObject([{ body: "Done by Codex.", authorAgentId: t.cmo.id }]);
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(["tool_call", "tool_result", "assistant", "result"]));
    expect(t.claude.calls).toHaveLength(0);

    const rec = JSON.parse(fs.readFileSync(record, "utf8"));
    expect(rec.argv.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(rec.argv).toEqual(expect.arrayContaining(["--ignore-user-config", "--sandbox", "read-only", "--ephemeral"]));
    expect(rec.disabled).toEqual(CODEX_DISABLED_FEATURES);
    expect(rec.disabled).toContain("shell_tool");
    expect(rec.config).toMatchObject({
      approval_policy: "never",
      web_search: "disabled",
      "mcp_servers.keelboard.default_tools_approval_mode": "approve",
      "mcp_servers.keelboard.env_vars": ["KEELBOARD_API_URL", "KEELBOARD_RUN_TOKEN", "KEELBOARD_COMPANY_ID"],
    });
    expect(rec.config.developer_instructions).toContain("Mira");
    expect(rec.prompt).toContain("Focus task");
    // The run token travels in the environment, never on the command line.
    expect(JSON.stringify(rec.argv)).not.toMatch(/kbr_/);
  });

  it("reports a Codex failure and a missing sign-in clearly", async () => {
    const t = await setup();
    process.env.FAKE_FAIL = "1";
    const failed = await runAs(t, "codex");
    expect(failed.run).toMatchObject({ status: "failed", error: "Codex reported an error: usage limit reached" });

    delete process.env.FAKE_FAIL;
    process.env.FAKE_SIGNED_OUT = "1";
    const t2 = await setup();
    const out = await runAs(t2, "codex");
    expect(out.run.status).toBe("failed");
    expect(out.run.error).toMatch(/not signed in.*codex login/);
  });

  it("runs an agent through Gemini CLI with the role in the prompt and the token kept off disk", async () => {
    const t = await setup();
    const { run, detail } = await runAs(t, "gemini");

    expect(run).toMatchObject({ status: "succeeded", provider: "gemini", summary: "Finished the task.", inputTokens: 1500, outputTokens: 500 });
    expect(detail.status).toBe("done");
    expect(detail.comments).toMatchObject([{ body: "Done by Gemini.", authorAgentId: t.cmo.id }]);

    const rec = JSON.parse(fs.readFileSync(record, "utf8"));
    expect(rec.argv).toEqual(expect.arrayContaining(["--output-format", "stream-json", "--skip-trust", "--allowed-mcp-server-names", "keelboard"]));
    expect(rec.prompt.startsWith("# Who you are and how to work")).toBe(true);
    expect(rec.prompt).toContain("Mira");
    expect(rec.settings.mcpServers.keelboard).toMatchObject({ trust: true, env: { KEELBOARD_RUN_TOKEN: "$KEELBOARD_RUN_TOKEN" } });
    expect(rec.settings.tools.exclude).toContain("run_shell_command");
    expect(rec.settings.model.maxSessionTurns).toBe(12);
    const onDisk = fs.readFileSync(path.join(rec.cwd, ".gemini", "settings.json"), "utf8");
    expect(onDisk).not.toMatch(/kbr_/);
  });

  it("reports a Gemini CLI failure", async () => {
    const t = await setup();
    process.env.FAKE_FAIL = "1";
    const { run } = await runAs(t, "gemini");
    expect(run).toMatchObject({ status: "failed", error: "Gemini CLI reported an error: quota exceeded" });
  });

  it("says when a budget cannot be enforced for a provider that reports no dollar cost", async () => {
    const t = await setup();
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 2 }).expect(200);
    const { run, events } = await runAs(t, "codex");
    expect(run.status).toBe("succeeded");
    expect(events.some((e) => /budget cap does not apply/.test(e.text))).toBe(true);
  });
});

describe("provider output parsing", () => {
  it("reads Codex JSON events", () => {
    const seen: string[] = [];
    const emit = (k: string, t: string) => seen.push(`${k}: ${t}`);
    const state = {};
    for (const e of [
      { type: "thread.started", thread_id: "x" },
      { type: "error", message: "Reconnecting... 1/5" },
      { type: "item.completed", item: { type: "reasoning", text: "thinking" } },
      { type: "item.started", item: { type: "mcp_tool_call", server: "keelboard", tool: "get_task", arguments: { task: "AR-1" } } },
      { type: "item.completed", item: { type: "mcp_tool_call", tool: "get_task", status: "failed", error: { message: "no such task" } } },
      { type: "item.completed", item: { type: "agent_message", text: "All done." } },
      { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } },
    ]) {
      handleCodexLine(JSON.stringify(e), emit, state);
    }
    handleCodexLine("not json", emit, state);
    expect(state).toEqual({ lastMessage: "All done.", completed: true, inputTokens: 10, outputTokens: 5 });
    expect(seen).toEqual([
      "system: Codex session started",
      "system: Reconnecting... 1/5",
      "thinking: thinking",
      'tool_call: get_task {"task":"AR-1"}',
      "tool_error: no such task",
      "assistant: All done.",
      "result: done · 10 input tokens · 5 output tokens",
      "stdout: not json",
    ]);
  });

  it("joins Gemini's streamed text into whole messages", () => {
    const seen: string[] = [];
    const s = new GeminiStream((k, t) => seen.push(`${k}: ${t}`));
    for (const e of [
      { type: "init", model: "gemini-2.5-pro" },
      { type: "message", role: "user", content: "ignored" },
      { type: "message", role: "assistant", content: "Look", delta: true },
      { type: "message", role: "assistant", content: "ing up.", delta: true },
      { type: "tool_use", tool_name: "mcp_keelboard_whoami", tool_id: "1", parameters: {} },
      { type: "tool_result", tool_id: "1", status: "success", output: "{}" },
      { type: "message", role: "assistant", content: "Done.", delta: true },
      { type: "result", status: "success", stats: { total_tokens: 30, input_tokens: 20, output_tokens: 10, tool_calls: 1 } },
    ]) {
      s.line(JSON.stringify(e));
    }
    expect(s.end()).toEqual({ lastMessage: "Done.", status: "success", inputTokens: 20, outputTokens: 10 });
    expect(seen).toEqual([
      "system: Gemini session started · model gemini-2.5-pro",
      "assistant: Looking up.",
      "tool_call: whoami {}",
      "tool_result: {}",
      "assistant: Done.",
      "result: success · 1 tool calls · 30 tokens",
    ]);
  });

  it("builds Codex arguments with the agent's model", () => {
    const ctx = { agent: { model: "gpt-5" }, systemPrompt: 'Say "hi"\n', workspaceDir: "C:\\w", apiUrl: "", token: "", company: { id: "c" } } as unknown as RunContext;
    const args = buildCodexArgs(ctx);
    expect(args.slice(-3)).toEqual(["--model", "gpt-5", "-"]);
    expect(args).toContain(`developer_instructions="Say \\"hi\\"\\n"`);
  });

  it("finds the real program behind npm .cmd shims", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-shim-"));
    fs.mkdirSync(path.join(dir, "node_modules", "tool", "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "tool", "bin", "tool.js"), "");
    // The shape npm writes for Node scripts: a bundled node.exe check first, then the script.
    fs.writeFileSync(
      path.join(dir, "tool.cmd"),
      `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\tool\\bin\\tool.js" %*\r\n`,
    );
    expect(commandFromCmdShim(path.join(dir, "tool.cmd"))).toEqual({
      command: process.execPath,
      prefixArgs: [path.join(dir, "node_modules", "tool", "bin", "tool.js")],
    });
    expect(resolveCli("tool", path.join(dir, "node_modules", "tool", "bin", "tool.js"))?.command).toBe(process.execPath);
    expect(resolveCli("tool", path.join(dir, "missing.cmd"))).toBeNull();
  });
});
