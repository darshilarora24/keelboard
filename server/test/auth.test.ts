import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { TokenSigner } from "../src/auth.js";
import type { RunContext } from "../src/runner/types.js";
import { AgentClient, ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

describe("TokenSigner", () => {
  const signer = TokenSigner.ephemeral();

  it("round-trips claims", () => {
    const token = signer.sign({ rid: "r", aid: "a", cid: "c" }, 60);
    expect(signer.verify(token)).toMatchObject({ rid: "r", aid: "a", cid: "c" });
  });

  it("rejects expired, tampered and foreign tokens", () => {
    expect(signer.verify(signer.sign({ rid: "r", aid: "a", cid: "c" }, -1))).toBeNull();
    const token = signer.sign({ rid: "r", aid: "a", cid: "c" }, 60);
    const [payload, sig] = token.slice(4).split(".");
    const forged = Buffer.from(JSON.stringify({ rid: "r", aid: "boss", cid: "c", exp: 9e9 })).toString("base64url");
    expect(signer.verify(`kbr_${forged}.${sig}`)).toBeNull();
    expect(signer.verify(`kbr_${payload}.AAAA`)).toBeNull();
    expect(TokenSigner.ephemeral().verify(token)).toBeNull();
    expect(signer.verify("nonsense")).toBeNull();
  });
});

describe("agent permissions", () => {
  let kb: Awaited<ReturnType<typeof startTestServer>>;
  afterEach(async () => kb?.stop());

  /** Runs `probe` as the given agent during a real run and returns what it observed. */
  async function asAgent<T>(title: string, probe: (c: AgentClient, ctx: RunContext) => Promise<T>) {
    let result: { value?: T; error?: unknown } = {};
    const executor = new ScriptedExecutor({
      [title]: async (ctx, client) => {
        try {
          result = { value: await probe(client, ctx) };
        } catch (error) {
          result = { error };
        }
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const seed = await seedCompany(request);
    const other = await seedCompany(request);
    const agent = [seed.ceo, seed.cd, seed.cmo].find((a) => a.title === title)!;
    const task = (
      await request.post(`/api/companies/${seed.company.id}/tasks`).send({ title: "Work", assigneeAgentId: agent.id }).expect(201)
    ).body;
    await kb.orchestrator.idle();
    return { ...result, seed, other, task, request, executor };
  }

  it("lets an agent read its company and see itself", async () => {
    const r = await asAgent("CMO", async (c) => ({ me: await c.req("GET", "/me"), tasks: await c.req("GET", "/tasks?assignee=me") }));
    expect(r.error).toBeUndefined();
    expect(r.value!.me.agent.title).toBe("CMO");
    expect(r.value!.me.manager.title).toBe("CEO");
    expect(r.value!.tasks).toHaveLength(1);
  });

  it("blocks board-only actions and other companies, and expires tokens with the run", async () => {
    let captured: RunContext | undefined;
    const r = await asAgent("CMO", async (c, ctx) => {
      captured = ctx;
      const results: Record<string, string> = {};
      for (const [label, fn] of Object.entries({
        createAgent: () => c.req("POST", "/agents", { name: "Z", title: "Intern" }),
        patchCompany: () => c.req("PATCH", "/", { name: "Mine now" }),
      })) {
        try {
          await fn();
          results[label] = "allowed";
        } catch (e) {
          results[label] = (e as Error).message.slice(0, 3);
        }
      }
      return results;
    });
    expect(r.value).toEqual({ createAgent: "403", patchCompany: "403" });

    const cross = await fetch(`${captured!.apiUrl}/api/companies/${r.other.company.id}/tasks`, {
      headers: { authorization: `Bearer ${captured!.token}` },
    });
    // The run has finished, so the token no longer works at all.
    expect(cross.status).toBe(401);
    const own = await fetch(`${captured!.apiUrl}/api/companies/${r.seed.company.id}/tasks`, {
      headers: { authorization: `Bearer ${captured!.token}` },
    });
    expect(own.status).toBe(401);
  });

  it("rejects another company's id while the run is live", async () => {
    let status = 0;
    const executor = new ScriptedExecutor({
      CMO: async (ctx) => {
        const res = await fetch(`${ctx.apiUrl}/api/companies/${otherId}/tasks`, { headers: { authorization: `Bearer ${ctx.token}` } });
        status = res.status;
      },
    });
    let otherId = "";
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const seed = await seedCompany(request);
    otherId = (await seedCompany(request)).company.id;
    await request.post(`/api/companies/${seed.company.id}/tasks`).send({ title: "W", assigneeAgentId: seed.cmo.id }).expect(201);
    await kb.orchestrator.idle();
    expect(status).toBe(403);
  });

  it("stops an agent from editing tasks that are not its own", async () => {
    let outcome = "";
    let unrelatedId = "";
    const executor = new ScriptedExecutor({
      CMO: async (_ctx, c) => {
        try {
          await c.req("PATCH", `/tasks/${unrelatedId}`, { status: "done" });
          outcome = "allowed";
        } catch (e) {
          outcome = (e as Error).message;
        }
        await c.req("POST", `/tasks/${unrelatedId}/comments`, { body: "FYI" });
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const seed = await seedCompany(request);
    unrelatedId = (
      await request.post(`/api/companies/${seed.company.id}/tasks`).send({ title: "CD work", assigneeAgentId: seed.cd.id }).expect(201)
    ).body.id;
    await request.post(`/api/companies/${seed.company.id}/tasks`).send({ title: "CMO work", assigneeAgentId: seed.cmo.id }).expect(201);
    await kb.orchestrator.idle();
    expect(outcome).toMatch(/^403/);
    // Commenting on a colleague's task is allowed and attributed to the agent.
    const comments = (await request.get(`/api/companies/${seed.company.id}/tasks/${unrelatedId}/comments`).expect(200)).body;
    expect(comments).toMatchObject([{ authorType: "agent", authorAgentId: seed.cmo.id }]);
  });

  it("refuses requests with a bad token", async () => {
    kb = await startTestServer(new ScriptedExecutor({}));
    await supertest(kb.app).get("/api/companies").set("authorization", "Bearer kbr_bad.token").expect(401);
  });
});
