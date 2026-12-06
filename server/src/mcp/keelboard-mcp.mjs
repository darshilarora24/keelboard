#!/usr/bin/env node
// Keelboard MCP server: gives an agent run a small set of tools that call back into the Keelboard API with the
// run's own short-lived token. Speaks MCP over stdio (newline-delimited JSON-RPC 2.0). No dependencies.

import readline from "node:readline";

const API = (process.env.KEELBOARD_API_URL || "").replace(/\/$/, "");
const TOKEN = process.env.KEELBOARD_RUN_TOKEN || "";
const COMPANY = process.env.KEELBOARD_COMPANY_ID || "";

async function api(method, pathname, body) {
  const res = await fetch(`${API}/api/companies/${COMPANY}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = data && typeof data === "object" && data.error ? data.error : text;
    throw new Error(`${method} ${pathname} failed (${res.status}): ${msg}`);
  }
  return data;
}

let agentCache = null;
async function agents() {
  agentCache ??= await api("GET", "/agents");
  return agentCache;
}

/** Accepts an agent id, a name or a title ("CMO", "Maya"). */
async function resolveAgent(ref) {
  if (!ref) return null;
  const list = await agents();
  const needle = String(ref).trim().toLowerCase();
  const hit =
    list.find((a) => a.id === ref) ||
    list.find((a) => a.name.toLowerCase() === needle) ||
    list.find((a) => a.title.toLowerCase() === needle);
  if (!hit) throw new Error(`no agent matches "${ref}". Use list_agents to see ids.`);
  return hit.id;
}

const STATUS = ["todo", "in_progress", "blocked", "done", "cancelled"];

const tools = [
  {
    name: "whoami",
    description: "Show which agent you are, your company, manager and direct reports.",
    inputSchema: { type: "object", properties: {} },
    run: () => api("GET", "/me"),
  },
  {
    name: "list_agents",
    description: "List every agent in the company with id, name, title and who they report to.",
    inputSchema: { type: "object", properties: {} },
    run: async () =>
      (await agents()).map(({ id, name, title, reportsTo, status }) => ({ id, name, title, reportsTo, status })),
  },
  {
    name: "list_tasks",
    description: "List tasks. Defaults to your own open tasks.",
    inputSchema: {
      type: "object",
      properties: {
        assignee: { type: "string", description: "'me' (default), 'all', or an agent id/name" },
        status: { type: "string", enum: STATUS },
      },
    },
    run: async ({ assignee = "me", status }) => {
      const qs = new URLSearchParams();
      if (assignee === "me") qs.set("assignee", "me");
      else if (assignee !== "all") qs.set("assignee", await resolveAgent(assignee));
      if (status) qs.set("status", status);
      const list = await api("GET", `/tasks?${qs}`);
      return list.map(({ id, identifier, title, status, assigneeAgentId, parentId }) => ({
        id, identifier, title, status, assigneeAgentId, parentId,
      }));
    },
  },
  {
    name: "get_task",
    description: "Get a task with its description, sub-tasks and comments.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string", description: "Task identifier (e.g. ACME-1) or id" } },
      required: ["task"],
    },
    run: ({ task }) => api("GET", `/tasks/${encodeURIComponent(task)}`),
  },
  {
    name: "create_subtask",
    description: "Create a sub-task under one of your tasks and assign it to an agent (usually a direct report).",
    inputSchema: {
      type: "object",
      properties: {
        parent: { type: "string", description: "Parent task identifier or id" },
        title: { type: "string" },
        description: { type: "string", description: "What exactly the assignee should deliver" },
        assignee: { type: "string", description: "Agent id, name or title" },
      },
      required: ["parent", "title", "assignee"],
    },
    run: async ({ parent, title, description = "", assignee }) => {
      const t = await api("POST", "/tasks", {
        parentId: parent,
        title,
        description,
        assigneeAgentId: await resolveAgent(assignee),
      });
      return { id: t.id, identifier: t.identifier, title: t.title, status: t.status, assigneeAgentId: t.assigneeAgentId };
    },
  },
  {
    name: "add_comment",
    description: "Post a comment on a task. Use this to deliver your work (markdown is fine).",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string" }, body: { type: "string" } },
      required: ["task", "body"],
    },
    run: async ({ task, body }) => {
      const c = await api("POST", `/tasks/${encodeURIComponent(task)}/comments`, { body });
      return { id: c.id, taskId: c.taskId, createdAt: c.createdAt };
    },
  },
  {
    name: "update_task",
    description: "Change a task's status and/or assignee.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string" },
        status: { type: "string", enum: STATUS },
        assignee: { type: "string", description: "Agent id, name or title" },
      },
      required: ["task"],
    },
    run: async ({ task, status, assignee }) => {
      const patch = {};
      if (status) patch.status = status;
      if (assignee) patch.assigneeAgentId = await resolveAgent(assignee);
      const t = await api("PATCH", `/tasks/${encodeURIComponent(task)}`, patch);
      return { identifier: t.identifier, status: t.status, assigneeAgentId: t.assigneeAgentId };
    },
  },
  {
    name: "remember",
    description:
      "Save a lasting fact or decision to company memory so colleagues and future runs can reuse it. One fact per call.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "The fact or decision, self-contained" },
        title: { type: "string", description: "Short title, e.g. 'Target audience'" },
        tags: { type: "array", items: { type: "string" }, description: "A few lowercase tags" },
        task: { type: "string", description: "Identifier of the task this came from (optional)" },
      },
      required: ["content"],
    },
    run: async ({ content, title, tags = [], task }) => {
      const m = await api("POST", "/memories", { content, title, tags, sourceTaskId: task ?? null });
      return { id: m.id, title: m.title };
    },
  },
  {
    name: "recall",
    description: "Search company memory for facts and decisions saved earlier.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to search for" } },
      required: ["query"],
    },
    run: async ({ query }) => {
      const list = await api("GET", `/memories?${new URLSearchParams({ q: query, limit: "10" })}`);
      return list.map(({ id, title, content, tags, pinned }) => ({ id, title, content, tags, pinned }));
    },
  },
  {
    name: "request_hire",
    description:
      "Ask the board to hire a new agent. Use when the work needs a role nobody in the company has. The new agent reports to you unless you name another manager.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "A human first name" },
        title: { type: "string" },
        instructions: { type: "string", description: "What the new agent owns and how it should work" },
        reason: { type: "string", description: "Why the company needs this role now" },
        reportsTo: { type: "string", description: "Manager's agent id, name or title (default: you)" },
        monthlyBudgetUsd: { type: "number", description: "Monthly spending cap for the new agent in USD (optional)" },
        task: { type: "string", description: "Identifier of the related task (optional)" },
      },
      required: ["name", "title", "instructions", "reason"],
    },
    run: async ({ name, title, instructions, reason, reportsTo, monthlyBudgetUsd, task }) => {
      const body = { name, title, instructions, reason, taskId: task ?? null };
      if (typeof monthlyBudgetUsd === "number") body.budgetMonthlyUsd = monthlyBudgetUsd;
      if (reportsTo) body.reportsTo = await resolveAgent(reportsTo);
      const a = await api("POST", "/approvals/hire", body);
      return { approvalId: a.id, status: a.status, title: a.title };
    },
  },
  {
    name: "request_budget_increase",
    description: "Ask the board to raise your monthly budget.",
    inputSchema: {
      type: "object",
      properties: {
        toUsd: { type: "number", description: "The new monthly budget you are asking for, in USD" },
        reason: { type: "string" },
        task: { type: "string", description: "Identifier of the related task (optional)" },
      },
      required: ["toUsd", "reason"],
    },
    run: async ({ toUsd, reason, task }) => {
      const a = await api("POST", "/approvals/budget", { toUsd, reason, taskId: task ?? null });
      return { approvalId: a.id, status: a.status, title: a.title };
    },
  },
  {
    name: "request_approval",
    description:
      "Ask the board to approve a decision before you act on it: anything risky, irreversible, costly or public. Then set the task to blocked and stop.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The decision, e.g. 'Spend $2,000 on LinkedIn ads in January'" },
        details: { type: "string", description: "Options, your recommendation and why" },
        task: { type: "string", description: "Identifier of the related task" },
      },
      required: ["title", "details"],
    },
    run: async ({ title, details, task }) => {
      const a = await api("POST", "/approvals/decision", { title, details, taskId: task ?? null });
      return { approvalId: a.id, status: a.status, title: a.title };
    },
  },
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  try {
    if (method === "initialize") {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "keelboard", version: "0.1.0" },
        },
      });
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") {
      return send({
        jsonrpc: "2.0",
        id,
        result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
      });
    }
    if (method === "tools/call") {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) throw Object.assign(new Error(`unknown tool ${params?.name}`), { code: -32602 });
      try {
        const out = await tool.run(params.arguments || {});
        return send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] },
        });
      } catch (err) {
        return send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: String(err.message || err) }], isError: true },
        });
      }
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (err) {
    send({ jsonrpc: "2.0", id, error: { code: err.code || -32603, message: String(err.message || err) } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  void handle(msg);
});
rl.on("close", () => process.exit(0));
