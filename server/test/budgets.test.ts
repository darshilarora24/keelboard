import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { RunContext } from "../src/runner/types.js";
import { type Script, ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

let kb: Awaited<ReturnType<typeof startTestServer>>;
afterEach(async () => kb?.stop());

async function setup(scripts: Record<string, Script>) {
  const executor = new ScriptedExecutor(scripts);
  kb = await startTestServer(executor);
  const request = supertest.agent(kb.app);
  const seed = await seedCompany(request);
  const base = `/api/companies/${seed.company.id}`;
  const assign = async (agentId: string, title = "work") =>
    (await request.post(`${base}/tasks`).send({ title, assigneeAgentId: agentId }).expect(201)).body;
  const activity = async (action: string) =>
    (await request.get(`${base}/activity`).expect(200)).body.filter((a: { action: string }) => a.action === action);
  return { executor, request, base, assign, activity, ...seed };
}

/** A script that reports a fixed cost and closes its task. */
const spends =
  (usd: number): Script =>
  async (ctx, c) => {
    if (ctx.run.taskId) await c.req("PATCH", `/tasks/${ctx.run.taskId}`, { status: "done" });
    return { costUsd: usd };
  };

describe("budgets", () => {
  it("caps each run at what is left of the smaller of the agent and company budgets", async () => {
    const t = await setup({ CMO: spends(0.3) });
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 1 }).expect(200);
    await t.request.patch(t.base).send({ budgetMonthlyUsd: 5 }).expect(200);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    await t.request.patch(t.base).send({ budgetMonthlyUsd: 0.9 }).expect(200);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    const caps = t.executor.calls.map((c: RunContext) => c.maxBudgetUsd);
    expect(caps).toEqual([1, 0.7, 0.3]);

    const status = (await t.request.get(`${t.base}/budget`).expect(200)).body;
    expect(status.company).toMatchObject({ budgetUsd: 0.9, spentUsd: 0.9, remainingUsd: 0, usedRatio: 1 });
    expect(status.agents.find((a: { agentId: string }) => a.agentId === t.ceo.id)).toMatchObject({ budgetUsd: null, remainingUsd: null });
  });

  it("passes no cap when there are no budgets", async () => {
    const t = await setup({ CMO: spends(0.1) });
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    expect(t.executor.calls[0].maxBudgetUsd).toBeNull();
  });

  it("pauses an agent that uses up its budget, and resumes and wakes it when the budget is raised", async () => {
    const t = await setup({ CMO: spends(0.6) });
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 0.5 }).expect(200);
    await t.assign(t.cmo.id, "first");
    await kb.orchestrator.idle();

    let cmo = (await t.request.get(`${t.base}/agents/${t.cmo.id}`).expect(200)).body;
    expect(cmo).toMatchObject({ status: "paused", pausedReason: "agent_budget" });
    expect(await t.activity("budget.exhausted")).toHaveLength(1);

    // While paused, new work does not start a run.
    const second = await t.assign(t.cmo.id, "second");
    await kb.orchestrator.idle();
    expect(t.executor.calls).toHaveLength(1);

    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 2 }).expect(200);
    await kb.orchestrator.idle();
    cmo = (await t.request.get(`${t.base}/agents/${t.cmo.id}`).expect(200)).body;
    expect(cmo).toMatchObject({ status: "active", pausedReason: null });
    expect(t.executor.calls).toHaveLength(2);
    expect(t.executor.calls[1].run.reason).toMatch(/resumed/);
    expect((await t.request.get(`${t.base}/tasks/${second.id}`).expect(200)).body.status).toBe("done");
  });

  it("refuses to start a run once the budget is already spent", async () => {
    const t = await setup({ CMO: spends(0.4) });
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    // Lowering a budget below what was spent does not pause anyone by itself...
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 0.2 }).expect(200);
    expect((await t.request.get(`${t.base}/agents/${t.cmo.id}`)).body.status).toBe("active");
    // ...but the next run is cancelled before it starts and the agent is paused.
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    expect(t.executor.calls).toHaveLength(1);
    const [latest] = (await t.request.get(`${t.base}/runs`).expect(200)).body;
    expect(latest).toMatchObject({ status: "cancelled", error: "this agent's monthly budget is used up" });
    expect((await t.request.get(`${t.base}/agents/${t.cmo.id}`)).body.pausedReason).toBe("agent_budget");
  });

  it("stops the whole company when the company budget runs out", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = await setup({
      "Creative Director": spends(1.2),
      CMO: (_ctx, _c, hooks) =>
        new Promise((resolve) => {
          hooks.signal.addEventListener("abort", () => resolve({ ok: false, exitCode: null, costUsd: 0.05 }));
          void gate.then(() => resolve({ costUsd: 0.05 }));
        }),
    });
    await t.request.patch(`${t.base}/agents/${t.ceo.id}`).send({ status: "paused" }).expect(200);
    await t.request.patch(t.base).send({ budgetMonthlyUsd: 1 }).expect(200);
    await t.assign(t.cmo.id, "long job");
    await new Promise((r) => setTimeout(r, 50));
    await t.assign(t.cd.id, "expensive job");
    await kb.orchestrator.idle();
    release();

    const agents = (await t.request.get(`${t.base}/agents`).expect(200)).body;
    const by = (id: string) => agents.find((a: { id: string }) => a.id === id);
    expect(by(t.cd.id)).toMatchObject({ status: "paused", pausedReason: "company_budget" });
    expect(by(t.cmo.id)).toMatchObject({ status: "paused", pausedReason: "company_budget" });
    // The board's own pause is kept as the board's.
    expect(by(t.ceo.id)).toMatchObject({ status: "paused", pausedReason: "board" });
    const runs = (await t.request.get(`${t.base}/runs`).expect(200)).body;
    expect(runs.find((r: { agentId: string }) => r.agentId === t.cmo.id).status).toBe("cancelled");
    expect(await t.activity("budget.exhausted")).toHaveLength(1);

    // Raising the company budget resumes the agents paused for it, not the one the board paused.
    await t.request.patch(t.base).send({ budgetMonthlyUsd: 10 }).expect(200);
    await kb.orchestrator.idle();
    const after = (await t.request.get(`${t.base}/agents`).expect(200)).body;
    expect(after.find((a: { id: string }) => a.id === t.cmo.id).status).toBe("active");
    expect(after.find((a: { id: string }) => a.id === t.ceo.id)).toMatchObject({ status: "paused", pausedReason: "board" });
  });

  it("warns once when spend passes 80% of a budget", async () => {
    const t = await setup({ CMO: spends(0.45) });
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 1 }).expect(200);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    expect(await t.activity("budget.warning")).toHaveLength(0);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 1.5 }).expect(200);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    const warnings = await t.activity("budget.warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0].details).toMatchObject({ scope: "agent", budgetUsd: 1, spentUsd: 0.9 });
  });

  it("validates budgets and keeps them board-only", async () => {
    let agentTried = 0;
    const t = await setup({
      CMO: async (_ctx, c) => {
        try {
          await c.req("PATCH", `/agents/${t.cmo.id}`, { budgetMonthlyUsd: 1000 });
        } catch (e) {
          agentTried = Number((e as Error).message.slice(0, 3));
        }
      },
    });
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: -1 }).expect(400);
    await t.request.patch(t.base).send({ budgetMonthlyUsd: "lots" }).expect(400);
    await t.request.patch(t.base).send({ budgetMonthlyUsd: null }).expect(200);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    expect(agentTried).toBe(403);
  });
});
