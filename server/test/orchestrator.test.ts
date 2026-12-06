import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

let kb: Awaited<ReturnType<typeof startTestServer>>;
afterEach(async () => kb?.stop());

describe("the delegation flow", () => {
  it("CEO delegates to two reports, they deliver, the CEO combines and closes the task", async () => {
    const executor = new ScriptedExecutor({
      CEO: async (ctx, c) => {
        const me = await c.req("GET", "/me");
        const focus = await c.req("GET", `/tasks/${ctx.run.taskId}`);
        if (focus.subtasks.length === 0) {
          for (const report of me.directReports) {
            await c.req("POST", "/tasks", {
              parentId: focus.identifier,
              title: `${report.title} notes`,
              description: "Give me your angle",
              assigneeAgentId: report.id,
            });
          }
          await c.req("POST", `/tasks/${focus.id}/comments`, { body: "Delegated to my reports." });
          return { summary: "delegated" };
        }
        const results = [];
        for (const s of focus.subtasks) {
          const sub = await c.req("GET", `/tasks/${s.id}`);
          results.push(sub.comments.at(-1).body);
        }
        await c.req("POST", `/tasks/${focus.id}/comments`, { body: `Combined plan:\n${results.join("\n")}` });
        await c.req("PATCH", `/tasks/${focus.id}`, { status: "done" });
        return { summary: "combined" };
      },
      "*": async (ctx, c) => {
        await c.req("POST", `/tasks/${ctx.run.taskId}/comments`, { body: `${ctx.agent.title} says: do it boldly` });
        await c.req("PATCH", `/tasks/${ctx.run.taskId}`, { status: "done" });
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const { company, ceo, cd, cmo } = await seedCompany(request);

    const task = (
      await request
        .post(`/api/companies/${company.id}/tasks`)
        .send({ title: "Plan the product launch", assigneeAgentId: ceo.id })
        .expect(201)
    ).body;
    await kb.orchestrator.idle();

    const detail = (await request.get(`/api/companies/${company.id}/tasks/${task.id}`).expect(200)).body;
    expect(detail.status).toBe("done");
    expect(detail.subtasks).toHaveLength(2);
    expect(detail.subtasks.map((s: { assigneeAgentId: string }) => s.assigneeAgentId).sort()).toEqual([cd.id, cmo.id].sort());
    expect(detail.subtasks.every((s: { status: string }) => s.status === "done")).toBe(true);
    const combined = detail.comments.at(-1);
    expect(combined.authorAgentId).toBe(ceo.id);
    expect(combined.body).toContain("Creative Director says");
    expect(combined.body).toContain("CMO says");

    // Four runs: CEO delegates, two reports, CEO combines. All succeeded.
    const runs = (await request.get(`/api/companies/${company.id}/runs`).expect(200)).body;
    expect(runs).toHaveLength(4);
    expect(runs.every((r: { status: string }) => r.status === "succeeded")).toBe(true);
    expect(runs.filter((r: { agentId: string }) => r.agentId === ceo.id)).toHaveLength(2);

    // The CEO's second run was told why it woke, and its prompt carried the reports' results.
    const second = executor.calls.filter((c) => c.agent.id === ceo.id)[1];
    expect(second.run.reason).toMatch(/all sub-tasks of AR-1 are finished/);
    expect(second.prompt).toContain("Results from completed sub-tasks");
    expect(second.prompt).toContain("CMO says: do it boldly");

    // Agent actions are in the activity log, attributed to the agent and its run.
    const activity = (await request.get(`/api/companies/${company.id}/activity`).expect(200)).body;
    const subtaskCreates = activity.filter(
      (a: { action: string; actorType: string }) => a.action === "task.created" && a.actorType === "agent",
    );
    expect(subtaskCreates).toHaveLength(2);
    expect(subtaskCreates.every((a: { actorId: string; runId: string }) => a.actorId === ceo.id && a.runId)).toBe(true);
  });
});

describe("wake rules", () => {
  async function setup(scripts: ConstructorParameters<typeof ScriptedExecutor>[0] = {}) {
    const executor = new ScriptedExecutor(scripts);
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const seed = await seedCompany(request);
    const base = `/api/companies/${seed.company.id}`;
    return { executor, request, base, ...seed };
  }

  it("marks the focus task in progress when the run starts", async () => {
    const { request, base, cmo } = await setup();
    const t = (await request.post(`${base}/tasks`).send({ title: "x", assigneeAgentId: cmo.id }).expect(201)).body;
    await kb.orchestrator.idle();
    expect((await request.get(`${base}/tasks/${t.id}`)).body.status).toBe("in_progress");
  });

  it("does not wake anyone for unassigned tasks, and wakes on a board comment", async () => {
    const { executor, request, base, cmo } = await setup();
    const t = (await request.post(`${base}/tasks`).send({ title: "x" }).expect(201)).body;
    await kb.orchestrator.idle();
    expect(executor.calls).toHaveLength(0);
    await request.patch(`${base}/tasks/${t.id}`).send({ assigneeAgentId: cmo.id }).expect(200);
    await kb.orchestrator.idle();
    expect(executor.calls).toHaveLength(1);
    await request.post(`${base}/tasks/${t.id}/comments`).send({ body: "Any update?" }).expect(201);
    await kb.orchestrator.idle();
    expect(executor.calls).toHaveLength(2);
    expect(executor.calls[1].run.reason).toMatch(/board commented/);
  });

  it("does not wake an agent for its own comments", async () => {
    const { executor, request, base, cmo } = await setup({
      CMO: async (ctx, c) => {
        await c.req("POST", `/tasks/${ctx.run.taskId}/comments`, { body: "working" });
      },
    });
    await request.post(`${base}/tasks`).send({ title: "x", assigneeAgentId: cmo.id }).expect(201);
    await kb.orchestrator.idle();
    expect(executor.calls).toHaveLength(1);
  });

  it("skips paused agents", async () => {
    const { executor, request, base, cmo } = await setup();
    await request.patch(`${base}/agents/${cmo.id}`).send({ status: "paused" }).expect(200);
    await request.post(`${base}/tasks`).send({ title: "x", assigneeAgentId: cmo.id }).expect(201);
    await kb.orchestrator.idle();
    expect(executor.calls).toHaveLength(0);
    await request.post(`${base}/agents/${cmo.id}/wake`).expect(400);
  });

  it("only wakes the parent's assignee once every sub-task is finished", async () => {
    const { executor, request, base, ceo, cd, cmo } = await setup();
    const parent = (await request.post(`${base}/tasks`).send({ title: "p" }).expect(201)).body;
    // Assign the parent after creating it unassigned-to-run: set it directly to the CEO, then let that run finish.
    await request.patch(`${base}/tasks/${parent.id}`).send({ assigneeAgentId: ceo.id }).expect(200);
    const a = (await request.post(`${base}/tasks`).send({ title: "a", parentId: parent.id, assigneeAgentId: cd.id }).expect(201)).body;
    const b = (await request.post(`${base}/tasks`).send({ title: "b", parentId: parent.id, assigneeAgentId: cmo.id }).expect(201)).body;
    await kb.orchestrator.idle();
    const before = executor.calls.filter((c) => c.agent.id === ceo.id).length;
    await request.patch(`${base}/tasks/${a.id}`).send({ status: "done" }).expect(200);
    await kb.orchestrator.idle();
    expect(executor.calls.filter((c) => c.agent.id === ceo.id).length).toBe(before);
    await request.patch(`${base}/tasks/${b.id}`).send({ status: "cancelled" }).expect(200);
    await kb.orchestrator.idle();
    expect(executor.calls.filter((c) => c.agent.id === ceo.id).length).toBe(before + 1);
  });

  it("runs one agent at a time and coalesces wake-ups that arrive while one is queued", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { executor, request, base, cmo } = await setup({ CMO: async () => gate });
    await request.post(`${base}/tasks`).send({ title: "1", assigneeAgentId: cmo.id }).expect(201);
    await new Promise((r) => setTimeout(r, 50));
    await request.post(`${base}/tasks`).send({ title: "2", assigneeAgentId: cmo.id }).expect(201);
    await request.post(`${base}/tasks`).send({ title: "3", assigneeAgentId: cmo.id }).expect(201);
    const runs = (await request.get(`${base}/runs`).expect(200)).body;
    expect(runs.map((r: { status: string }) => r.status).sort()).toEqual(["queued", "running"]);
    const queued = runs.find((r: { status: string }) => r.status === "queued");
    expect(queued.reason).toMatch(/AR-2.*AR-3/);
    release();
    await kb.orchestrator.idle();
    expect(executor.calls).toHaveLength(2);
  });

  it("cancels a running run and records it", async () => {
    const { request, base, cmo } = await setup({
      CMO: (_ctx, _c, hooks) =>
        new Promise((resolve) => hooks.signal.addEventListener("abort", () => resolve({ ok: false, exitCode: null }))),
    });
    await request.post(`${base}/tasks`).send({ title: "1", assigneeAgentId: cmo.id }).expect(201);
    await new Promise((r) => setTimeout(r, 50));
    const [run] = (await request.get(`${base}/runs`).expect(200)).body;
    expect(run.status).toBe("running");
    await request.post(`${base}/runs/${run.id}/cancel`).expect(200);
    await kb.orchestrator.idle();
    const after = (await request.get(`${base}/runs/${run.id}`).expect(200)).body;
    expect(after.status).toBe("cancelled");
    expect(after.events.some((e: { text: string }) => e.text.includes("scripted run"))).toBe(true);
  });

  it("records a failed run when the executor fails", async () => {
    const { request, base, cmo } = await setup({
      CMO: async () => {
        throw new Error("model unavailable");
      },
    });
    await request.post(`${base}/tasks`).send({ title: "1", assigneeAgentId: cmo.id }).expect(201);
    await kb.orchestrator.idle();
    const [run] = (await request.get(`${base}/runs`).expect(200)).body;
    expect(run).toMatchObject({ status: "failed", error: "model unavailable" });
  });
});
