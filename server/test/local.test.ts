import http from "node:http";
import type { AddressInfo } from "node:net";
import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { LocalModelExecutor, splitThinking, textToolCalls } from "../src/runner/local.js";
import { checkLocalModels, ProviderRouter } from "../src/runner/providers.js";
import { ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

/** One reply from the fake model: what /chat/completions answers for a given turn. */
type Reply = { status?: number; body?: unknown; message?: Record<string, unknown> };
type Script = (turn: number, req: any) => Reply;

interface FakeServer {
  url: string;
  requests: any[];
  headers: http.IncomingHttpHeaders[];
  close(): Promise<void>;
}

/** A stand-in for Ollama or LM Studio: OpenAI-compatible /v1/models and /v1/chat/completions. */
async function fakeModelServer(script: Script, opts: { models?: string[]; ollamaVersion?: string } = {}): Promise<FakeServer> {
  const requests: any[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/v1/models") return json(200, { object: "list", data: (opts.models ?? ["qwen3:8b", "llama3.1:8b"]).map((id) => ({ id })) });
    if (req.url === "/api/version" && opts.ollamaVersion) return json(200, { version: opts.ollamaVersion });
    if (req.url === "/v1/chat/completions") {
      const body = JSON.parse(raw);
      requests.push(body);
      headers.push(req.headers);
      const reply = script(requests.length, body);
      if (reply.status) return json(reply.status, reply.body);
      return json(200, {
        choices: [{ index: 0, message: { role: "assistant", content: "", ...reply.message }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1000, completion_tokens: 100 },
      });
    }
    json(404, { error: "not found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    headers,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

const focusOf = (req: any) => /### Focus task: ([A-Z0-9]+-\d+)/.exec(req.messages[1].content)?.[1];
const call = (id: string, name: string, args: unknown, raw = false) => ({
  id,
  type: "function",
  function: { name, arguments: raw ? args : JSON.stringify(args) },
});

let kb: Awaited<ReturnType<typeof startTestServer>> | undefined;
let fake: FakeServer | undefined;
afterEach(async () => {
  await kb?.stop();
  kb = undefined;
  await fake?.close();
  fake = undefined;
});

async function setup(baseUrl: string, opts: { apiKey?: string; model?: string; maxTurns?: number } = {}) {
  kb = await startTestServer(
    new ProviderRouter({
      claude: new ScriptedExecutor({}),
      codex: new ScriptedExecutor({}),
      gemini: new ScriptedExecutor({}),
      local: new LocalModelExecutor({ baseUrl, apiKey: opts.apiKey, model: opts.model, maxTurns: opts.maxTurns ?? 10 }),
    }),
  );
  const request = supertest.agent(kb.app);
  const seed = await seedCompany(request);
  const base = `/api/companies/${seed.company.id}`;
  return { request, base, ...seed };
}

async function runLocal(t: Awaited<ReturnType<typeof setup>>, agentPatch: Record<string, unknown> = {}) {
  await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ provider: "local", ...agentPatch }).expect(200);
  const task = (await t.request.post(`${t.base}/tasks`).send({ title: "Write the launch post", assigneeAgentId: t.cmo.id }).expect(201)).body;
  await kb!.orchestrator.idle();
  const [run] = (await t.request.get(`${t.base}/runs`).expect(200)).body;
  const detail = (await t.request.get(`${t.base}/tasks/${task.id}`).expect(200)).body;
  const events = (await t.request.get(`${t.base}/runs/${run.id}`).expect(200)).body.events as { kind: string; text: string }[];
  return { task, run, detail, events };
}

describe("local models", () => {
  it("runs an agent on a local model, with Keelboard calling the tools", async () => {
    fake = await fakeModelServer((turn, req) => {
      const task = focusOf(req);
      if (turn === 1) return { message: { tool_calls: [call("c1", "get_task", { task })] } };
      if (turn === 2) {
        return {
          message: {
            tool_calls: [call("c2", "add_comment", { task, body: "Done by a local model." }), call("c3", "update_task", { task, status: "done" })],
          },
        };
      }
      return { message: { content: "Finished the task." } };
    });
    const t = await setup(fake.url);
    const { run, detail, events } = await runLocal(t);

    expect(run).toMatchObject({
      status: "succeeded",
      provider: "local",
      summary: "Finished the task.",
      costUsd: 0,
      inputTokens: 3000,
      outputTokens: 300,
    });
    expect(detail.status).toBe("done");
    expect(detail.comments).toMatchObject([{ body: "Done by a local model.", authorAgentId: t.cmo.id }]);
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(["system", "tool_call", "tool_result", "assistant", "result"]));

    const [first, second, third] = fake.requests;
    // No model named: the first model the server lists.
    expect(first.model).toBe("qwen3:8b");
    expect(first.messages[0]).toMatchObject({ role: "system" });
    expect(first.messages[0].content).toContain("Mira");
    expect(first.messages[0].content).toContain("plain function tools");
    expect(first.tools.map((x: any) => x.function.name)).toEqual(expect.arrayContaining(["get_task", "add_comment", "update_task", "request_hire"]));
    // Tool results go back to the model, tied to the call that asked for them.
    expect(second.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(second.messages.at(-1).content).toContain("Write the launch post");
    expect(third.messages.slice(-2).map((m: any) => m.tool_call_id)).toEqual(["c2", "c3"]);
    // Ollama and LM Studio need no key, so none is sent.
    expect(fake.headers[0].authorization).toBeUndefined();
  });

  it("uses the agent's model and sends an API key when one is set", async () => {
    fake = await fakeModelServer(() => ({ message: { content: "Nothing to do." } }));
    const t = await setup(fake.url, { apiKey: "sk-local", model: "fallback-model" });
    await runLocal(t, { model: "llama3.1:8b" });
    expect(fake.requests[0].model).toBe("llama3.1:8b");
    expect(fake.headers[0].authorization).toBe("Bearer sk-local");
  });

  it("copes with weaker models: chat without tools, think tags, text tool calls and bad arguments", async () => {
    fake = await fakeModelServer((turn, req) => {
      const task = focusOf(req) ?? /([A-Z]+-\d+)/.exec(JSON.stringify(req.messages))?.[1];
      if (turn === 1) return { message: { content: "Sure, I will write the launch post." } };
      if (turn === 2) return { message: { tool_calls: [call("b1", "add_comment", "{task: oops", true)] } };
      if (turn === 3) {
        return {
          message: {
            content: `<think>The arguments were wrong, so I will write them as text.</think>\n<tool_call>\n{"name": "update_task", "arguments": {"task": "${task}", "status": "done"}}\n</tool_call>`,
          },
        };
      }
      return { message: { content: "Marked it done." } };
    });
    const t = await setup(fake.url);
    const { run, detail, events } = await runLocal(t);

    expect(run.status).toBe("succeeded");
    expect(detail.status).toBe("done");
    // Turn 1 used no tool, so the model was reminded once.
    expect(fake.requests[1].messages.at(-1)).toMatchObject({ role: "user" });
    expect(fake.requests[1].messages.at(-1).content).toContain("call the Keelboard tools");
    expect(events.some((e) => e.kind === "system" && e.text.includes("without using a tool"))).toBe(true);
    // Arguments that are not JSON come back to the model as an error it can fix.
    expect(fake.requests[2].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "b1" });
    expect(fake.requests[2].messages.at(-1).content).toMatch(/not valid JSON/);
    expect(events.some((e) => e.kind === "tool_error")).toBe(true);
    // <think> goes to the log as thinking, and the text tool call is run.
    expect(events.find((e) => e.kind === "thinking")?.text).toContain("arguments were wrong");
    expect(events.some((e) => e.kind === "tool_call" && e.text.startsWith("update_task"))).toBe(true);
  });

  it("explains a server that cannot be reached, a missing model and a model without tools", async () => {
    // Nothing listens on this port.
    const closed = await fakeModelServer(() => ({}));
    const deadUrl = closed.url;
    await closed.close();
    const t = await setup(deadUrl);
    const down = await runLocal(t);
    expect(down.run.status).toBe("failed");
    expect(down.run.error).toMatch(/Cannot reach the local model server.*KEELBOARD_LOCAL_URL/);
    await kb!.stop();
    kb = undefined;

    fake = await fakeModelServer(() => ({ status: 400, body: { error: { message: "registry.ollama.ai/library/gemma2:2b does not support tools" } } }));
    const t2 = await setup(fake.url);
    const noTools = await runLocal(t2, { model: "gemma2:2b" });
    expect(noTools.run.error).toMatch(/"gemma2:2b" cannot call tools.*qwen3/);
    await kb!.stop();
    kb = undefined;
    await fake.close();

    fake = await fakeModelServer(() => ({ status: 404, body: { error: { message: 'model "mistral" not found, try pulling it first' } } }));
    const t3 = await setup(fake.url);
    const missing = await runLocal(t3, { model: "mistral" });
    expect(missing.run.error).toMatch(/no model "mistral".*ollama pull mistral/);
  });

  it("stops at the turn limit", async () => {
    fake = await fakeModelServer((turn) => ({ message: { tool_calls: [call(`w${turn}`, "whoami", {})] } }));
    const t = await setup(fake.url, { maxTurns: 3 });
    const { run } = await runLocal(t);
    expect(run).toMatchObject({ status: "failed", error: "stopped: the run reached its turn limit (3)" });
    expect(fake.requests).toHaveLength(3);
  });

  it("reports whether a local server is running and which models it has", async () => {
    fake = await fakeModelServer(() => ({}), { ollamaVersion: "0.13.0" });
    const up = await checkLocalModels({ localUrl: fake.url, localApiKey: "", localModel: "" });
    expect(up).toMatchObject({ id: "local", installed: true, version: "Ollama 0.13.0 · 2 models", models: ["qwen3:8b", "llama3.1:8b"], hint: null });
    const wrong = await checkLocalModels({ localUrl: fake.url, localApiKey: "", localModel: "phi4" });
    expect(wrong.hint).toMatch(/KEELBOARD_LOCAL_MODEL is phi4/);
    await fake.close();

    fake = await fakeModelServer(() => ({}), { models: [] });
    const empty = await checkLocalModels({ localUrl: fake.url, localApiKey: "", localModel: "" });
    expect(empty).toMatchObject({ installed: false, models: [] });
    expect(empty.hint).toMatch(/no models yet.*ollama pull/);
    const url = fake.url;
    await fake.close();
    fake = undefined;

    const down = await checkLocalModels({ localUrl: url, localApiKey: "", localModel: "" });
    expect(down).toMatchObject({ installed: false, version: null });
    expect(down.hint).toMatch(/Install Ollama/);
  });

  it("parses think tags and tool calls written as text", () => {
    expect(splitThinking("<think>plan it</think>\nHello")).toEqual({ text: "Hello", thinking: "plan it" });
    expect(splitThinking("<think>cut off mid-thought")).toEqual({ text: "", thinking: "cut off mid-thought" });
    const names = new Set(["get_task", "add_comment"]);
    expect(textToolCalls('<tool_call>{"name":"get_task","arguments":{"task":"A-1"}}</tool_call>', names)).toEqual([
      { name: "get_task", arguments: { task: "A-1" } },
    ]);
    expect(textToolCalls('```json\n{"name":"add_comment","parameters":{"task":"A-1","body":"hi"}}\n```', names)).toEqual([
      { name: "add_comment", arguments: { task: "A-1", body: "hi" } },
    ]);
    // Unknown tools and ordinary replies are not tool calls.
    expect(textToolCalls('{"name":"rm_rf","arguments":{}}', names)).toEqual([]);
    expect(textToolCalls("All done.", names)).toEqual([]);
  });
});
