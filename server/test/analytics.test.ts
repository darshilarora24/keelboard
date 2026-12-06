import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

let kb: Awaited<ReturnType<typeof startTestServer>>;
afterEach(async () => kb?.stop());

describe("scorecards and cost analytics", () => {
  it("rolls up run cost over sub-tasks and scores each agent", async () => {
    const executor = new ScriptedExecutor({
      CEO: async (ctx, c) => {
        const focus = await c.req("GET", `/tasks/${ctx.run.taskId}`);
        if (!focus.subtasks.length) {
          const me = await c.req("GET", "/me");
          for (const r of me.directReports) {
            await c.req("POST", "/tasks", { parentId: focus.id, title: `${r.title} part`, assigneeAgentId: r.id });
          }
          return { costUsd: 0.1 };
        }
        await c.req("PATCH", `/tasks/${focus.id}`, { status: "done" });
        return { costUsd: 0.05 };
      },
      "Creative Director": async (ctx, c) => {
        await c.req("POST", "/memories", { content: "Mascot is an otter", tags: ["brand"] });
        await c.req("PATCH", `/tasks/${ctx.run.taskId}`, { status: "done" });
        return { costUsd: 0.2 };
      },
      CMO: async () => {
        throw new Error("rate limited");
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const { company, ceo, cd, cmo } = await seedCompany(request);
    const base = `/api/companies/${company.id}`;

    const root = (await request.post(`${base}/tasks`).send({ title: "Launch", assigneeAgentId: ceo.id }).expect(201)).body;
    await kb.orchestrator.idle();
    // The CMO's run failed, so the board closes the CMO's sub-task by hand; that wakes the CEO to finish.
    const detail = (await request.get(`${base}/tasks/${root.id}`).expect(200)).body;
    const cmoTask = detail.subtasks.find((s: { assigneeAgentId: string }) => s.assigneeAgentId === cmo.id);
    await request.patch(`${base}/tasks/${cmoTask.id}`).send({ status: "done" }).expect(200);
    await kb.orchestrator.idle();
    // Reopen and re-close the CD's sub-task: one rework for the CD.
    const cdTask = detail.subtasks.find((s: { assigneeAgentId: string }) => s.assigneeAgentId === cd.id);
    await request.patch(`${base}/tasks/${cdTask.id}`).send({ status: "todo", assigneeAgentId: null }).expect(200);
    await request.patch(`${base}/tasks/${cdTask.id}`).send({ assigneeAgentId: cd.id }).expect(200);
    await kb.orchestrator.idle();

    const rootDetail = (await request.get(`${base}/tasks/${root.id}`).expect(200)).body;
    expect(rootDetail.status).toBe("done");
    // Root runs: 0.10 + 0.05. Sub-tasks: CD 0.20 twice, CMO failed with no cost.
    expect(rootDetail.cost.ownUsd).toBeCloseTo(0.15, 6);
    expect(rootDetail.cost.totalUsd).toBeCloseTo(0.55, 6);
    expect(rootDetail.cost.runs).toBe(5);

    const a = (await request.get(`${base}/analytics?days=7`).expect(200)).body;
    expect(a.daily).toHaveLength(7);
    expect(a.daily.at(-1).runs).toBe(5);
    expect(a.daily.at(-1).costUsd).toBeCloseTo(0.55, 6);
    expect(a.totals).toMatchObject({ runs: 5, succeeded: 4, failed: 1 });
    expect(a.totals.costUsd).toBeCloseTo(0.55, 6);
    expect(a.topTasks).toEqual([expect.objectContaining({ identifier: root.identifier, status: "done" })]);

    const card = (id: string) => a.agents.find((x: { agentId: string }) => x.agentId === id);
    expect(card(ceo.id)).toMatchObject({ runs: 2, succeeded: 2, successRate: 1, tasksCompleted: 1, openTasks: 0, reopened: 0 });
    expect(card(cd.id)).toMatchObject({ runs: 2, succeeded: 2, reopened: 1, memoriesSaved: 2, tasksCompleted: 1 });
    expect(card(cd.id).costUsd).toBeCloseTo(0.4, 6);
    expect(card(cmo.id)).toMatchObject({ runs: 1, failed: 1, successRate: 0, costUsd: 0, tasksCompleted: 1 });
    expect(card(ceo.id).medianHoursToDone).toBeGreaterThanOrEqual(0);
  });

  it("returns empty scorecards for a new company", async () => {
    kb = await startTestServer(new ScriptedExecutor({}));
    const request = supertest.agent(kb.app);
    const { company } = await seedCompany(request);
    const a = (await request.get(`/api/companies/${company.id}/analytics`).expect(200)).body;
    expect(a.daily).toHaveLength(30);
    expect(a.totals).toMatchObject({ runs: 0, costUsd: 0, avgRunSeconds: null });
    expect(a.agents.every((x: { successRate: null }) => x.successRate === null)).toBe(true);
  });
});
