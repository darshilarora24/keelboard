import { mcpEnv, truncate } from "./cli.js";
import { McpClient, type McpTool } from "./mcp-client.js";
import type { RunContext, RunExecutor, RunHooks, RunOutcome } from "./types.js";

/**
 * Local models (Ollama, LM Studio, llama.cpp, vLLM…) through the OpenAI-compatible chat completions API.
 * They come with no agent of their own, so Keelboard runs the loop: it offers the Keelboard tools to the model,
 * calls the ones it asks for and feeds the results back until the model answers without a tool call.
 */

export interface LocalModelOptions {
  /** e.g. http://127.0.0.1:11434/v1 */
  baseUrl: string;
  apiKey?: string;
  /** Model for agents that name none; "" means the first model the server lists. */
  model?: string;
  maxTurns: number;
  fetchImpl?: typeof fetch;
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

const headers = (apiKey?: string): Record<string, string> => ({
  "content-type": "application/json",
  ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
});

/** The models a local server offers, from GET /models. */
export async function listLocalModels(
  baseUrl: string,
  apiKey = "",
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  const f = opts.fetchImpl ?? fetch;
  try {
    const res = await f(`${baseUrl}/models`, { headers: headers(apiKey), signal: AbortSignal.timeout(opts.timeoutMs ?? 2500) });
    if (!res.ok) return { ok: false, error: `${res.status} ${(await res.text()).slice(0, 200)}` };
    const body: any = await res.json();
    const models = (Array.isArray(body?.data) ? body.data : []).map((m: any) => String(m?.id ?? "")).filter(Boolean);
    return { ok: true, models };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** "Ollama 0.13.0" when the server is Ollama (which answers /api/version next to /v1), else null. */
export async function localServerName(baseUrl: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const root = baseUrl.replace(/\/v1$/, "");
    const res = await fetchImpl(`${root}/api/version`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body: any = await res.json();
    return body?.version ? `Ollama ${body.version}` : null;
  } catch {
    return null;
  }
}

/** OpenAI function tools from the Keelboard MCP tools. */
export function toOpenAiTools(tools: McpTool[]): object[] {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema ?? { type: "object", properties: {} } },
  }));
}

/** Pulls out <think>…</think> blocks that some reasoning models put in their reply. */
export function splitThinking(content: string): { text: string; thinking: string } {
  const thinking: string[] = [];
  const text = content.replace(/<think>([\s\S]*?)(<\/think>|$)/g, (_m, inner: string) => {
    thinking.push(inner.trim());
    return "";
  });
  return { text: text.trim(), thinking: thinking.filter(Boolean).join("\n\n") };
}

/**
 * Tool calls written as text, for models whose server does not turn them into structured calls:
 * <tool_call>{"name": …, "arguments": {…}}</tool_call> blocks, or a reply that is only such a JSON object.
 */
export function textToolCalls(content: string, toolNames: Set<string>): { name: string; arguments: unknown }[] {
  const blocks = [...content.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)].map((m) => m[1]);
  const trimmed = content.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  if (!blocks.length && trimmed.startsWith("{") && trimmed.endsWith("}")) blocks.push(trimmed);
  const calls: { name: string; arguments: unknown }[] = [];
  for (const b of blocks) {
    try {
      const v = JSON.parse(b);
      const name = String(v?.name ?? v?.function?.name ?? "");
      if (toolNames.has(name)) calls.push({ name, arguments: v.arguments ?? v.parameters ?? v.function?.arguments ?? {} });
    } catch {
      // not a tool call
    }
  }
  return calls;
}

function parseArgs(raw: unknown): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, args: {} };
  if (typeof raw === "object") return { ok: true, args: raw as Record<string, unknown> };
  try {
    const v = JSON.parse(String(raw));
    return v && typeof v === "object" ? { ok: true, args: v } : { ok: false, error: "the arguments must be a JSON object" };
  } catch {
    return { ok: false, error: `the arguments were not valid JSON: ${truncate(String(raw), 300)}` };
  }
}

/** What to tell the board when the server refuses a request. */
export function explainServerError(status: number, body: string, model: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  let message = text;
  try {
    const j = JSON.parse(body);
    message = String(j?.error?.message ?? j?.error ?? j?.message ?? text);
  } catch {
    // plain text
  }
  if (/does not support tools/i.test(message)) {
    return `The model "${model}" cannot call tools, so it cannot work as an agent. Pick a model with tool support, e.g. qwen3, llama3.1 or mistral-nemo.`;
  }
  if (status === 404 || /not found/i.test(message)) {
    return `The local server has no model "${model}". Install it (for Ollama: \`ollama pull ${model}\`) or choose another model.`;
  }
  return `the local model server answered ${status}: ${truncate(message, 300)}`;
}

const LOCAL_NOTE = [
  "",
  "## Your tools in this run",
  "Here the Keelboard tools are offered as plain function tools (get_task, add_comment, update_task, …) without the mcp__keelboard__ prefix.",
  "Act only by calling them. When the work is done, mark the task done with update_task, then reply with one short line saying what you did.",
].join("\n");

const NUDGE =
  "You have not used any tools yet. Nothing you write in a reply reaches the board: call the Keelboard tools now (start with get_task on the focus task), do the work, and post it with add_comment.";

/** Runs an agent on a local model, with Keelboard running the tool loop. */
export class LocalModelExecutor implements RunExecutor {
  readonly name = "local-model";
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: LocalModelOptions) {
    this.fetch = opts.fetchImpl ?? fetch;
  }

  private async chooseModel(ctx: RunContext): Promise<{ model: string } | { error: string }> {
    const listed = await listLocalModels(this.opts.baseUrl, this.opts.apiKey, { fetchImpl: this.fetch, timeoutMs: 5000 });
    if (!listed.ok) {
      return {
        error: `Cannot reach the local model server at ${this.opts.baseUrl} (${listed.error}). Start Ollama or LM Studio's server, or set KEELBOARD_LOCAL_URL.`,
      };
    }
    const wanted = ctx.agent.model || this.opts.model;
    if (wanted) return { model: wanted };
    if (!listed.models.length) return { error: "The local model server has no models. Install one, e.g. `ollama pull qwen3:8b`." };
    return { model: listed.models[0] };
  }

  async execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome> {
    const chosen = await this.chooseModel(ctx);
    if ("error" in chosen) {
      hooks.emit("system", chosen.error);
      return { ok: false, exitCode: null, error: chosen.error };
    }
    const model = chosen.model;

    const mcp = new McpClient({ cwd: ctx.workspaceDir, env: { ...process.env, ...mcpEnv(ctx) } });
    const stop = () => mcp.close();
    hooks.signal.addEventListener("abort", stop, { once: true });
    let inputTokens = 0;
    let outputTokens = 0;
    const outcome = (o: Omit<RunOutcome, "inputTokens" | "outputTokens" | "costUsd">): RunOutcome => ({
      ...o,
      // Local runs cost nothing, so they never use up a dollar budget.
      costUsd: 0,
      inputTokens,
      outputTokens,
    });

    try {
      const tools = await mcp.listTools();
      const toolNames = new Set(tools.map((t) => t.name));
      const openAiTools = toOpenAiTools(tools);
      hooks.emit("system", `local model session started · model ${model} · ${tools.length} tools · ${this.opts.baseUrl}`);

      const messages: ChatMessage[] = [
        { role: "system", content: ctx.systemPrompt + LOCAL_NOTE },
        { role: "user", content: ctx.prompt },
      ];
      let toolCallsMade = 0;
      let nudged = false;
      let lastText = "";

      for (let turn = 1; turn <= this.opts.maxTurns; turn++) {
        if (hooks.signal.aborted) return outcome({ ok: false, exitCode: null, error: "run was stopped" });
        const res = await this.fetch(`${this.opts.baseUrl}/chat/completions`, {
          method: "POST",
          headers: headers(this.opts.apiKey),
          body: JSON.stringify({ model, messages, tools: openAiTools, tool_choice: "auto", temperature: 0.2, stream: false }),
          signal: hooks.signal,
        });
        if (!res.ok) {
          const error = explainServerError(res.status, await res.text(), model);
          hooks.emit("system", error);
          return outcome({ ok: false, exitCode: null, error });
        }
        const body: any = await res.json();
        inputTokens += Number(body?.usage?.prompt_tokens) || 0;
        outputTokens += Number(body?.usage?.completion_tokens) || 0;
        const message = body?.choices?.[0]?.message ?? {};

        const { text, thinking } = splitThinking(String(message.content ?? ""));
        const reasoning = String(message.reasoning_content ?? message.reasoning ?? "").trim() || thinking;
        if (reasoning) hooks.emit("thinking", truncate(reasoning, 2000));

        let calls: ToolCall[] = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((c: any, i: number) => ({
          id: String(c?.id || `call_${turn}_${i}`),
          type: "function" as const,
          function: {
            name: String(c?.function?.name ?? ""),
            arguments: typeof c?.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c?.function?.arguments ?? {}),
          },
        }));
        let shownText = text;
        if (!calls.length && text) {
          calls = textToolCalls(text, toolNames).map((c, i) => ({
            id: `call_${turn}_${i}`,
            type: "function" as const,
            function: { name: c.name, arguments: typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments) },
          }));
          if (calls.length) shownText = "";
        }
        if (shownText) {
          lastText = shownText;
          hooks.emit("assistant", shownText);
        }

        if (!calls.length) {
          if (toolCallsMade === 0 && !nudged) {
            nudged = true;
            hooks.emit("system", "the model answered without using a tool; reminding it to work through the Keelboard tools");
            messages.push({ role: "assistant", content: text }, { role: "user", content: NUDGE });
            continue;
          }
          hooks.emit("result", `done · ${turn} turns · ${toolCallsMade} tool calls · ${inputTokens} input tokens · ${outputTokens} output tokens`);
          return outcome({ ok: true, exitCode: 0, summary: lastText || undefined });
        }

        messages.push({ role: "assistant", content: shownText, tool_calls: calls });
        for (const call of calls) {
          toolCallsMade++;
          const name = call.function.name;
          const parsed = parseArgs(call.function.arguments);
          hooks.emit("tool_call", `${name} ${truncate(parsed.ok ? JSON.stringify(parsed.args) : call.function.arguments, 2000)}`);
          let content: string;
          if (!toolNames.has(name)) {
            content = `Error: there is no tool named "${name}". The tools are: ${[...toolNames].join(", ")}.`;
            hooks.emit("tool_error", content);
          } else if (!parsed.ok) {
            content = `Error: ${parsed.error}. Call ${name} again with a JSON object of arguments.`;
            hooks.emit("tool_error", content);
          } else {
            const result = await mcp.callTool(name, parsed.args);
            content = result.isError ? `Error: ${result.text}` : result.text;
            hooks.emit(result.isError ? "tool_error" : "tool_result", truncate(result.text || "done", 2000));
          }
          messages.push({ role: "tool", tool_call_id: call.id, content: truncate(content, 8000) });
        }
      }
      const error = `stopped: the run reached its turn limit (${this.opts.maxTurns})`;
      hooks.emit("system", error);
      return outcome({ ok: false, exitCode: null, error, summary: lastText || undefined });
    } catch (err) {
      if (hooks.signal.aborted) return outcome({ ok: false, exitCode: null, error: "run was stopped" });
      const msg = err instanceof Error ? err.message : String(err);
      const error = /fetch failed|ECONNREFUSED/i.test(msg)
        ? `Lost the connection to the local model server at ${this.opts.baseUrl} (${msg}).`
        : `local model run failed: ${msg}`;
      hooks.emit("system", error);
      return outcome({ ok: false, exitCode: null, error });
    } finally {
      hooks.signal.removeEventListener("abort", stop);
      mcp.close();
    }
  }
}
