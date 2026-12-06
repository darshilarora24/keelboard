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
  const approvals = async (status?: string) =>
    (await request.get(`${base}/approvals${status ? `?status=${status}` : ""}`).expect(200)).body;
  return { executor, request, base, assign, approvals, ...seed };
}

/**
 * The CMO's first run asks the board for something and blocks its task; any later run (after the decision)
 * closes the task. `ask` makes the request.
 */
function asksThenFinishes(ask: (ctx: RunContext, c: Parameters<Script>[1]) => Promise<unknown>): Script {
  let asked = false;
  return async (ctx, c) => {
    if (!asked) {
      asked = true;
      await ask(ctx, c);
      await c.req("PATCH", `/tasks/${ctx.run.taskId}`, { status: "blocked" });
      return;
    }
    await c.req("PATCH", `/tasks/${ctx.run.taskId}`, { status: "done" });
  };
}

describe("approvals", () => {
  it("lets an agent request a hire, and approving it hires the agent under the requester and wakes them", async () => {
    const t = await setup({
      CMO: asksThenFinishes((ctx, c) =>
        c.req("POST", "/approvals/hire", {
          name: "Sol",
          title: "SEO Specialist",
          instructions: "Own search rankings.",
          budgetMonthlyUsd: 5,
          reason: "Search is our biggest channel and nobody owns it.",
          taskId: ctx.run.taskId,
        }),
      ),
    });
    const task = await t.assign(t.cmo.id, "grow organic traffic");
    await kb.orchestrator.idle();

    const [pending] = await t.approvals("pending");
    expect(pending).toMatchObject({
      kind: "hire",
      status: "pending",
      title: "Hire Sol as SEO Specialist",
      details: "Search is our biggest channel and nobody owns it.",
      requestedByAgentId: t.cmo.id,
      taskId: task.id,
      payload: { name: "Sol", title: "SEO Specialist", reportsTo: t.cmo.id, budgetMonthlyUsd: 5 },
    });
    expect((await t.request.get(`${t.base}/tasks/${task.id}`)).body.status).toBe("blocked");

    const decided = (
      await t.request.post(`${t.base}/approvals/${pending.id}/approve`).send({ note: "Go for it." }).expect(200)
    ).body;
    expect(decided).toMatchObject({ status: "approved", decisionNote: "Go for it." });
    await kb.orchestrator.idle();

    const hired = (await t.request.get(`${t.base}/agents/${decided.result.agentId}`).expect(200)).body;
    expect(hired).toMatchObject({ name: "Sol", title: "SEO Specialist", reportsTo: t.cmo.id, budgetMonthlyUsd: 5 });

    // The requester is woken, sees the outcome in its prompt, and the task carries a system note.
    expect(t.executor.calls).toHaveLength(2);
    const second = t.executor.calls[1];
    expect(second.run.reason).toMatch(/approved your request "Hire Sol as SEO Specialist"/);
    expect(second.prompt).toContain("## Your requests to the board");
    expect(second.prompt).toContain("[approved] Hire Sol as SEO Specialist — board note: Go for it.");
    const detail = (await t.request.get(`${t.base}/tasks/${task.id}`).expect(200)).body;
    expect(detail.status).toBe("done");
    expect(detail.comments.map((c: { body: string }) => c.body)).toContain(
      'The board approved the request "Hire Sol as SEO Specialist".\n\nNote from the board: Go for it.',
    );

    const actions = (await t.request.get(`${t.base}/activity`)).body.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["approval.requested", "approval.approved", "agent.created"]));
  });

  it("raises the budget and resumes a budget-paused agent when a budget request is approved", async () => {
    let call = 0;
    const t = await setup({
      CMO: async (ctx, c) => {
        call++;
        if (call === 1) {
          await c.req("POST", "/approvals/budget", { toUsd: 3, reason: "The launch needs more runs.", taskId: ctx.run.taskId });
          // A second request while one is waiting is refused.
          await expect(c.req("POST", "/approvals/budget", { toUsd: 4, reason: "again", taskId: null })).rejects.toThrow(/^409/);
          return { costUsd: 1 };
        }
        await c.req("PATCH", `/tasks/${ctx.run.taskId}`, { status: "done" });
        return { costUsd: 0.2 };
      },
    });
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 1 }).expect(200);
    const task = await t.assign(t.cmo.id, "launch");
    await kb.orchestrator.idle();
    expect((await t.request.get(`${t.base}/agents/${t.cmo.id}`)).body).toMatchObject({ status: "paused", pausedReason: "agent_budget" });

    const [pending] = await t.approvals("pending");
    expect(pending).toMatchObject({ kind: "budget", payload: { agentId: t.cmo.id, fromUsd: 1, toUsd: 3 } });
    await t.request.post(`${t.base}/approvals/${pending.id}/approve`).send({}).expect(200);
    await kb.orchestrator.idle();

    expect((await t.request.get(`${t.base}/agents/${t.cmo.id}`)).body).toMatchObject({
      status: "active",
      pausedReason: null,
      budgetMonthlyUsd: 3,
    });
    expect(t.executor.calls).toHaveLength(2);
    expect(t.executor.calls[1].maxBudgetUsd).toBe(2);
    expect((await t.request.get(`${t.base}/tasks/${task.id}`)).body.status).toBe("done");
  });

  it("rejecting tells the requester why and changes nothing else", async () => {
    const t = await setup({
      CMO: asksThenFinishes((ctx, c) =>
        c.req("POST", "/approvals/decision", {
          title: "Cut prices by 30% for launch week",
          details: "Competitors launched at lower prices.",
          taskId: ctx.run.taskId,
        }),
      ),
    });
    const task = await t.assign(t.cmo.id, "pricing");
    await kb.orchestrator.idle();
    const [pending] = await t.approvals();
    const agentsBefore = (await t.request.get(`${t.base}/agents`)).body.length;

    await t.request.post(`${t.base}/approvals/${pending.id}/reject`).send({ note: "Keep prices; add a bundle instead." }).expect(200);
    await kb.orchestrator.idle();

    expect(t.executor.calls[1].run.reason).toMatch(/rejected your request/);
    expect(t.executor.calls[1].prompt).toContain("[rejected] Cut prices by 30% for launch week — board note: Keep prices; add a bundle instead.");
    expect((await t.request.get(`${t.base}/agents`)).body).toHaveLength(agentsBefore);
    const detail = (await t.request.get(`${t.base}/tasks/${task.id}`)).body;
    expect(detail.comments.at(-1).body).toMatch(/^The board rejected the request/);

    // A decided request cannot be decided again.
    const again = await t.request.post(`${t.base}/approvals/${pending.id}/approve`).send({}).expect(409);
    expect(again.body.error).toMatch(/already rejected/);
    expect(await t.approvals("pending")).toEqual([]);
  });

  it("keeps requesting to agents and deciding to the board", async () => {
    const seen: number[] = [];
    const t = await setup({
      CMO: async (_ctx, c) => {
        const req = await c.req("POST", "/approvals/decision", { title: "Rebrand", details: "New logo.", taskId: null });
        for (const verb of ["approve", "reject"]) {
          await c.req("POST", `/approvals/${req.id}/${verb}`, {}).catch((e: Error) => seen.push(Number(e.message.slice(0, 3))));
        }
      },
    });
    // The board does not file requests itself.
    await t.request.post(`${t.base}/approvals/decision`).send({ title: "x", details: "y" }).expect(403);
    await t.assign(t.cmo.id);
    await kb.orchestrator.idle();
    expect(seen).toEqual([403, 403]);
    expect((await t.approvals("pending"))[0].status).toBe("pending");
    await t.request.get(`${t.base}/approvals?status=maybe`).expect(400);
    await t.request.get(`${t.base}/approvals/nope`).expect(404);
  });

  it("puts the agent's budget and recent requests in its prompt", async () => {
    const t = await setup({});
    await t.request.patch(`${t.base}/agents/${t.cmo.id}`).send({ budgetMonthlyUsd: 2.5 }).expect(200);
    await t.assign(t.cmo.id);
    await t.assign(t.cd.id);
    await kb.orchestrator.idle();
    const byTitle = (title: string) => t.executor.calls.find((c) => c.agent.title === title)!;
    expect(byTitle("CMO").prompt).toContain("Budget: $2.50 left of your $2.50 monthly budget.");
    expect(byTitle("Creative Director").prompt).toContain("Budget: no monthly cap for you.");
    expect(byTitle("CMO").systemPrompt).toMatch(/request_hire/);
  });
});
