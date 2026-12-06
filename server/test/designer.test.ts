import supertest from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { checkTeamGraph, designPrompt, parseDesign } from "../src/designer.js";
import { HttpError } from "../src/errors.js";
import { FakeDesigner, SAMPLE_DESIGN, ScriptedExecutor, seedCompany, startTestServer } from "./helpers.js";

let kb: Awaited<ReturnType<typeof startTestServer>>;
afterEach(async () => kb?.stop());

describe("org design checks", () => {
  it("accepts a well-formed tree", () => {
    expect(parseDesign(SAMPLE_DESIGN).agents).toHaveLength(4);
  });

  it("rejects cycles, unknown managers, duplicates and several roots", () => {
    const agents = (patch: Array<{ key: string; reportsTo: string | null }>) =>
      patch.map((p) => ({ name: "N", title: "T", instructions: "", model: "", ...p }));
    expect(checkTeamGraph(agents([{ key: "a", reportsTo: "b" }, { key: "b", reportsTo: "a" }]))).toMatch(/cycle/);
    expect(checkTeamGraph(agents([{ key: "a", reportsTo: "zed" }]))).toMatch(/unknown/);
    expect(checkTeamGraph(agents([{ key: "a", reportsTo: null }, { key: "a", reportsTo: null }]))).toMatch(/duplicate/);
    expect(checkTeamGraph(agents([{ key: "a", reportsTo: "a" }]))).toMatch(/itself/);
    expect(() => parseDesign({ ...SAMPLE_DESIGN, agents: agents([{ key: "a", reportsTo: null }, { key: "b", reportsTo: null }]) })).toThrow(
      /exactly one top agent/,
    );
    expect(() => parseDesign({ companyName: "X" })).toThrow(HttpError);
  });

  it("asks for a team size and business-specific roles", () => {
    const prompt = designPrompt("We sell refurbished laptops to students", "medium");
    expect(prompt).toContain("5 to 8 agents");
    expect(prompt).toContain("refurbished laptops");
  });
});

describe("designing and hiring through the API", () => {
  it("drafts an org chart, then creates the company and hires the team atomically", async () => {
    const designer = new FakeDesigner();
    kb = await startTestServer(new ScriptedExecutor({}), { designer });
    const request = supertest.agent(kb.app);

    await request.post("/api/org-designs").send({ description: "short" }).expect(400);
    const draft = (await request.post("/api/org-designs").send({ description: "A coffee subscription for remote teams", size: "medium" }).expect(200)).body;
    expect(draft).toEqual(SAMPLE_DESIGN);
    expect(designer.requests).toEqual([{ description: "A coffee subscription for remote teams", size: "medium" }]);

    const company = (
      await request.post("/api/companies").send({ name: draft.companyName, mission: draft.mission, team: draft.agents }).expect(201)
    ).body;
    const agents = (await request.get(`/api/companies/${company.id}/agents`).expect(200)).body;
    const byTitle = Object.fromEntries(agents.map((a: { title: string }) => [a.title, a]));
    expect(agents).toHaveLength(4);
    expect(byTitle.CEO.reportsTo).toBeNull();
    expect(byTitle["Head of Growth"].reportsTo).toBe(byTitle.CEO.id);
    expect(byTitle["Content Lead"].reportsTo).toBe(byTitle["Head of Growth"].id);
    expect(byTitle["Sourcing Lead"].instructions).toBe("Find the beans.");
  });

  it("creates nothing when the team is invalid", async () => {
    kb = await startTestServer(new ScriptedExecutor({}));
    const request = supertest.agent(kb.app);
    const bad = [
      { key: "a", name: "A", title: "CEO", reportsTo: "b" },
      { key: "b", name: "B", title: "COO", reportsTo: "a" },
    ];
    const res = await request.post("/api/companies").send({ name: "Loop Inc", team: bad }).expect(400);
    expect(res.body.error).toMatch(/cycle/);
    expect((await request.get("/api/companies").expect(200)).body).toEqual([]);
  });

  it("hires a team under an existing manager", async () => {
    kb = await startTestServer(new ScriptedExecutor({}));
    const request = supertest.agent(kb.app);
    const { company, cmo } = await seedCompany(request);
    const hired = (
      await request
        .post(`/api/companies/${company.id}/agents/bulk`)
        .send({
          agents: [
            { key: "social", name: "Sol", title: "Social Lead", reportsTo: cmo.id },
            { key: "video", name: "Vic", title: "Video Editor", reportsTo: "social" },
          ],
        })
        .expect(201)
    ).body;
    expect(hired[0].reportsTo).toBe(cmo.id);
    expect(hired[1].reportsTo).toBe(hired[0].id);
  });

  it("passes designer failures through as errors", async () => {
    kb = await startTestServer(new ScriptedExecutor({}), { designer: new FakeDesigner(new HttpError(502, "the designer returned an unusable org chart: x")) });
    const res = await supertest(kb.app).post("/api/org-designs").send({ description: "A bakery that ships cakes" }).expect(502);
    expect(res.body.error).toMatch(/unusable/);
  });
});
