import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { RunContext } from "../src/runner/types.js";
import { ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

const MCP = fileURLToPath(new URL("../src/mcp/keelboard-mcp.mjs", import.meta.url));

/** Starts the MCP server the way Claude Code would and returns a JSON-RPC caller. */
function startMcp(ctx: RunContext) {
  const child = spawn(process.execPath, [MCP], {
    env: { ...process.env, KEELBOARD_API_URL: ctx.apiUrl, KEELBOARD_RUN_TOKEN: ctx.token, KEELBOARD_COMPANY_ID: ctx.company.id },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map<number, (v: any) => void>();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
  });
  let next = 1;
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await call("tools/call", { name, arguments: args });
    const text = res.result.content[0].text;
    return { isError: Boolean(res.result.isError), text, data: res.result.isError ? null : JSON.parse(text) };
  };
  return { call, tool, close: () => child.kill() };
}

let kb: Awaited<ReturnType<typeof startTestServer>>;
afterEach(async () => kb?.stop());

describe("the agent MCP server", () => {
  it("lets an agent delegate, comment and change status through MCP tools", async () => {
    const seen: Record<string, any> = {};
    const executor = new ScriptedExecutor({
      CEO: async (ctx) => {
        const mcp = startMcp(ctx);
        try {
          const init = await mcp.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
          seen.serverName = init.result.serverInfo.name;
          seen.tools = (await mcp.call("tools/list")).result.tools.map((t: { name: string }) => t.name);
          seen.whoami = (await mcp.tool("whoami", {})).data;
          const focus = (await mcp.tool("get_task", { task: "AR-1" })).data;
          // Assignees may be given by title or name instead of id.
          seen.sub1 = (await mcp.tool("create_subtask", { parent: focus.identifier, title: "Visual concept", assignee: "Creative Director" })).data;
          seen.sub2 = (await mcp.tool("create_subtask", { parent: focus.identifier, title: "Channel plan", assignee: "mira" })).data;
          seen.badAssignee = await mcp.tool("create_subtask", { parent: focus.identifier, title: "x", assignee: "Nobody" });
          await mcp.tool("add_comment", { task: focus.identifier, body: "Delegated." });
          seen.mine = (await mcp.tool("list_tasks", {})).data;
          seen.unknown = await mcp.call("tools/call", { name: "rm_rf", arguments: {} });
        } finally {
          mcp.close();
        }
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const { company, ceo, cd, cmo } = await seedCompany(request);
    await request.post(`/api/companies/${company.id}/tasks`).send({ title: "Launch", assigneeAgentId: ceo.id }).expect(201);
    await kb.orchestrator.idle();

    expect(seen.serverName).toBe("keelboard");
    expect(seen.tools).toEqual(["whoami", "list_agents", "list_tasks", "get_task", "create_subtask", "add_comment", "update_task", "remember", "recall", "request_hire", "request_budget_increase", "request_approval"]);
    expect(seen.whoami.agent.id).toBe(ceo.id);
    expect(seen.sub1).toMatchObject({ identifier: "AR-2", assigneeAgentId: cd.id });
    expect(seen.sub2).toMatchObject({ identifier: "AR-3", assigneeAgentId: cmo.id });
    expect(seen.badAssignee.isError).toBe(true);
    expect(seen.badAssignee.text).toMatch(/no agent matches/);
    expect(seen.mine.map((t: { identifier: string }) => t.identifier)).toEqual(["AR-1"]);
    expect(seen.unknown.error.message).toMatch(/unknown tool/);

    const parent = (await request.get(`/api/companies/${company.id}/tasks/AR-1`).expect(200)).body;
    expect(parent.comments).toMatchObject([{ body: "Delegated.", authorAgentId: ceo.id }]);
  });

  it("lets an agent ask the board through the request tools", async () => {
    const seen: Record<string, any> = {};
    const executor = new ScriptedExecutor({
      CMO: async (ctx) => {
        const mcp = startMcp(ctx);
        try {
          await mcp.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
          seen.hire = (
            await mcp.tool("request_hire", {
              name: "Sol",
              title: "SEO Specialist",
              instructions: "Own search.",
              reason: "Nobody owns search.",
              monthlyBudgetUsd: 3,
              task: "AR-1",
            })
          ).data;
          seen.budget = (await mcp.tool("request_budget_increase", { toUsd: 10, reason: "Launch month." })).data;
          seen.decision = (await mcp.tool("request_approval", { title: "Rebrand", details: "New logo." })).data;
        } finally {
          mcp.close();
        }
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const { company, cmo } = await seedCompany(request);
    await request.post(`/api/companies/${company.id}/tasks`).send({ title: "Grow", assigneeAgentId: cmo.id }).expect(201);
    await kb.orchestrator.idle();

    expect(seen.hire).toMatchObject({ status: "pending", title: "Hire Sol as SEO Specialist" });
    expect(seen.budget).toMatchObject({ status: "pending" });
    expect(seen.decision).toMatchObject({ status: "pending", title: "Rebrand" });
    const list = (await request.get(`/api/companies/${company.id}/approvals`).expect(200)).body;
    const hire = list.find((a: { kind: string }) => a.kind === "hire");
    expect(hire.payload).toMatchObject({ reportsTo: cmo.id, budgetMonthlyUsd: 3 });
    expect(hire.taskId).not.toBeNull();
  });
});
