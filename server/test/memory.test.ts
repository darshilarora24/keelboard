import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { toFtsQuery } from "../src/memory.js";
import { ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

let kb: Awaited<ReturnType<typeof startTestServer>>;
afterEach(async () => kb?.stop());

describe("toFtsQuery", () => {
  it("keeps meaningful words and quotes them", () => {
    expect(toFtsQuery("Plan the launch of our new bottle!")).toBe('"plan" OR "launch" OR "new" OR "bottle"');
    expect(toFtsQuery("a to of")).toBeNull();
    expect(toFtsQuery('drop "table" -- ;')).toBe('"drop" OR "table"');
  });
});

describe("company memory API", () => {
  it("creates, searches by relevance, pins, edits and deletes memories", async () => {
    kb = await startTestServer(new ScriptedExecutor({}));
    const request = supertest.agent(kb.app);
    const { company } = await seedCompany(request);
    const base = `/api/companies/${company.id}/memories`;

    const audience = (
      await request.post(base).send({ title: "Target audience", content: "Busy professionals aged 25 to 45 who forget to drink water.", tags: ["Audience", "audience"] }).expect(201)
    ).body;
    expect(audience).toMatchObject({ title: "Target audience", tags: ["audience"], pinned: false, createdByType: "board" });
    const colours = (await request.post(base).send({ content: "Brand colours are teal and sand.\nNo neon.", tags: ["brand"] }).expect(201)).body;
    expect(colours.title).toBe("Brand colours are teal and sand.");
    await request.post(base).send({ content: "Launch date is 6 weeks out, a Tuesday.", tags: ["launch"] }).expect(201);

    // Search uses stemming: "colour" finds "colours"; "professional" finds "professionals".
    expect((await request.get(`${base}?q=colour`).expect(200)).body.map((m: { id: string }) => m.id)).toEqual([colours.id]);
    expect((await request.get(`${base}?q=professional`).expect(200)).body[0].id).toBe(audience.id);
    expect((await request.get(`${base}?q=the`).expect(200)).body).toEqual([]);

    await request.patch(`${base}/${colours.id}`).send({ pinned: true, content: "Brand colours are teal and sand." }).expect(200);
    const all = (await request.get(base).expect(200)).body;
    expect(all[0]).toMatchObject({ id: colours.id, pinned: true });
    // Edits are searchable: the old text is gone from the index.
    expect((await request.get(`${base}?q=neon`).expect(200)).body).toEqual([]);

    await request.delete(`${base}/${audience.id}`).expect(204);
    expect((await request.get(`${base}?q=professional`).expect(200)).body).toEqual([]);
    const actions = (await request.get(`/api/companies/${company.id}/activity`).expect(200)).body
      .filter((a: { entityType: string }) => a.entityType === "memory")
      .map((a: { action: string }) => a.action);
    expect(actions).toEqual(["memory.deleted", "memory.updated", "memory.created", "memory.created", "memory.created"]);
  });

  it("keeps memories inside their company", async () => {
    kb = await startTestServer(new ScriptedExecutor({}));
    const request = supertest.agent(kb.app);
    const a = await seedCompany(request);
    const b = await seedCompany(request);
    const m = (await request.post(`/api/companies/${a.company.id}/memories`).send({ content: "Secret pricing is 49 dollars" }).expect(201)).body;
    expect((await request.get(`/api/companies/${b.company.id}/memories?q=pricing`).expect(200)).body).toEqual([]);
    await request.delete(`/api/companies/${b.company.id}/memories/${m.id}`).expect(404);
  });
});

describe("memory in agent runs", () => {
  it("lets agents save and recall memory, limits what they can change, and feeds memory into later prompts", async () => {
    const seen: Record<string, unknown> = {};
    let boardMemoryId = "";
    const executor = new ScriptedExecutor({
      CMO: async (ctx, c) => {
        const saved = await c.req("POST", "/memories", { title: "Launch channel", content: "Instagram Reels is our main launch channel.", tags: ["launch", "channels"], sourceTaskId: ctx.run.taskId });
        seen.saved = saved;
        seen.recall = await c.req("GET", "/memories?q=reels");
        for (const [label, fn] of Object.entries({
          pin: () => c.req("POST", "/memories", { content: "x", pinned: true }),
          editBoards: () => c.req("PATCH", `/memories/${boardMemoryId}`, { content: "changed" }),
          deleteBoards: () => c.req("DELETE", `/memories/${boardMemoryId}`),
        })) {
          try {
            await fn();
            seen[label] = "allowed";
          } catch (e) {
            seen[label] = (e as Error).message.slice(0, 3);
          }
        }
        await c.req("PATCH", `/memories/${saved.id}`, { content: "Instagram Reels and TikTok are our launch channels." });
      },
      CEO: async (ctx) => {
        seen.ceoPrompt = ctx.prompt;
        seen.ceoSystem = ctx.systemPrompt;
      },
    });
    kb = await startTestServer(executor);
    const request = supertest.agent(kb.app);
    const { company, ceo, cmo } = await seedCompany(request);
    const base = `/api/companies/${company.id}`;
    boardMemoryId = (await request.post(`${base}/memories`).send({ title: "Price", content: "The bottle costs 49 dollars.", pinned: true }).expect(201)).body.id;
    await request.post(`${base}/memories`).send({ title: "Office plants", content: "Water the ficus on Fridays." }).expect(201);

    await request.post(`${base}/tasks`).send({ title: "Pick launch channels", assigneeAgentId: cmo.id }).expect(201);
    await kb.orchestrator.idle();
    expect(seen.saved).toMatchObject({ createdByType: "agent", createdByAgentId: cmo.id, tags: ["launch", "channels"] });
    expect((seen.recall as Array<{ title: string }>).map((m) => m.title)).toEqual(["Launch channel"]);
    expect(seen).toMatchObject({ pin: "403", editBoards: "403", deleteBoards: "403" });

    await request.post(`${base}/tasks`).send({ title: "Write the launch announcement", assigneeAgentId: ceo.id }).expect(201);
    await kb.orchestrator.idle();
    const prompt = seen.ceoPrompt as string;
    expect(prompt).toContain("## Company memory");
    expect(prompt).toContain("[pinned] Price: The bottle costs 49 dollars.");
    expect(prompt).toContain("Launch channel: Instagram Reels and TikTok are our launch channels.");
    // Unrelated memories stay out of the prompt.
    expect(prompt).not.toContain("ficus");
    expect(seen.ceoSystem as string).toContain("save it with remember");
  });
});
