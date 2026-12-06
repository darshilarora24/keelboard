import supertest from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noopExecutor, type Req, seedCompany, startTestServer } from "./helpers.js";

let kb: Awaited<ReturnType<typeof startTestServer>>;
let request: Req;

beforeEach(async () => {
  kb = await startTestServer(noopExecutor());
  request = supertest.agent(kb.app);
});
afterEach(async () => {
  await kb.stop();
});

describe("companies", () => {
  it("creates a company with a derived task prefix and lists it", async () => {
    const res = await request.post("/api/companies").send({ name: "Acme Robotics" }).expect(201);
    expect(res.body).toMatchObject({ name: "Acme Robotics", prefix: "AR" });
    const list = await request.get("/api/companies").expect(200);
    expect(list.body.map((c: { id: string }) => c.id)).toEqual([res.body.id]);
  });

  it("rejects an invalid body with a 400 and a readable message", async () => {
    const res = await request.post("/api/companies").send({ name: "" }).expect(400);
    expect(res.body.error).toMatch(/name/);
  });

  it("returns 404 for an unknown company", async () => {
    await request.get("/api/companies/nope/tasks").expect(404);
  });
});

describe("agents and the org chart", () => {
  it("builds a reporting tree", async () => {
    const { company, ceo, cd, cmo } = await seedCompany(request);
    const agents = (await request.get(`/api/companies/${company.id}/agents`).expect(200)).body;
    expect(agents).toHaveLength(3);
    expect(cd.reportsTo).toBe(ceo.id);
    expect(cmo.reportsTo).toBe(ceo.id);
  });

  it("rejects reporting cycles and self-reporting", async () => {
    const { company, ceo, cd } = await seedCompany(request);
    await request.patch(`/api/companies/${company.id}/agents/${ceo.id}`).send({ reportsTo: cd.id }).expect(400);
    await request.patch(`/api/companies/${company.id}/agents/${ceo.id}`).send({ reportsTo: ceo.id }).expect(400);
  });

  it("does not let a manager come from another company", async () => {
    const a = await seedCompany(request);
    const other = (await request.post("/api/companies").send({ name: "Other Co" }).expect(201)).body;
    await request.post(`/api/companies/${other.id}/agents`).send({ name: "X", title: "VP", reportsTo: a.ceo.id }).expect(404);
  });
});

describe("tasks", () => {
  it("numbers tasks per company and resolves identifiers", async () => {
    const { company, ceo } = await seedCompany(request);
    const t1 = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "First" }).expect(201)).body;
    const t2 = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "Second", assigneeAgentId: ceo.id }).expect(201)).body;
    expect([t1.identifier, t2.identifier]).toEqual(["AR-1", "AR-2"]);
    const byIdent = (await request.get(`/api/companies/${company.id}/tasks/AR-2`).expect(200)).body;
    expect(byIdent).toMatchObject({ id: t2.id, assigneeAgentId: ceo.id, comments: [], subtasks: [], parent: null });
  });

  it("keeps a single assignee and records completion time", async () => {
    const { company, cd, cmo } = await seedCompany(request);
    const t = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "Brief", assigneeAgentId: cd.id }).expect(201)).body;
    const moved = (await request.patch(`/api/companies/${company.id}/tasks/${t.id}`).send({ assigneeAgentId: cmo.id }).expect(200)).body;
    expect(moved.assigneeAgentId).toBe(cmo.id);
    const done = (await request.patch(`/api/companies/${company.id}/tasks/${t.id}`).send({ status: "done" }).expect(200)).body;
    expect(done.completedAt).toBeTruthy();
    const reopened = (await request.patch(`/api/companies/${company.id}/tasks/${t.id}`).send({ status: "todo" }).expect(200)).body;
    expect(reopened.completedAt).toBeNull();
  });

  it("nests sub-tasks and accepts a parent identifier", async () => {
    const { company } = await seedCompany(request);
    const parent = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "Launch" }).expect(201)).body;
    const child = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "Copy", parentId: parent.identifier }).expect(201)).body;
    expect(child.parentId).toBe(parent.id);
    const detail = (await request.get(`/api/companies/${company.id}/tasks/${parent.id}`).expect(200)).body;
    expect(detail.subtasks.map((s: { id: string }) => s.id)).toEqual([child.id]);
    const top = (await request.get(`/api/companies/${company.id}/tasks?parentId=none`).expect(200)).body;
    expect(top.map((s: { id: string }) => s.id)).toEqual([parent.id]);
  });

  it("rejects an unknown status and an assignee from another company", async () => {
    const { company } = await seedCompany(request);
    const other = await seedCompany(request);
    const t = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "X" }).expect(201)).body;
    await request.patch(`/api/companies/${company.id}/tasks/${t.id}`).send({ status: "nearly" }).expect(400);
    await request.patch(`/api/companies/${company.id}/tasks/${t.id}`).send({ assigneeAgentId: other.ceo.id }).expect(404);
  });

  it("stores comments on a task", async () => {
    const { company } = await seedCompany(request);
    const t = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "X" }).expect(201)).body;
    await request.post(`/api/companies/${company.id}/tasks/${t.id}/comments`).send({ body: "Looks good" }).expect(201);
    const comments = (await request.get(`/api/companies/${company.id}/tasks/${t.identifier}/comments`).expect(200)).body;
    expect(comments).toMatchObject([{ body: "Looks good", authorType: "board" }]);
  });
});

describe("activity log", () => {
  it("records every mutation with its actor", async () => {
    const { company, ceo } = await seedCompany(request);
    const t = (await request.post(`/api/companies/${company.id}/tasks`).send({ title: "X" }).expect(201)).body;
    await request.patch(`/api/companies/${company.id}/tasks/${t.id}`).send({ assigneeAgentId: ceo.id }).expect(200);
    await request.post(`/api/companies/${company.id}/tasks/${t.id}/comments`).send({ body: "hi" }).expect(201);
    const actions = (await request.get(`/api/companies/${company.id}/activity`).expect(200)).body
      .filter((a: { actorType: string }) => a.actorType === "board")
      .map((a: { action: string }) => a.action);
    expect(actions).toEqual([
      "comment.created",
      "task.updated",
      "task.created",
      "agent.created",
      "agent.created",
      "agent.created",
      "company.created",
    ]);
  });

  it("is scoped to its company", async () => {
    const a = await seedCompany(request);
    const b = (await request.post("/api/companies").send({ name: "Beta" }).expect(201)).body;
    const activity = (await request.get(`/api/companies/${b.id}/activity`).expect(200)).body;
    expect(activity.every((x: { companyId: string }) => x.companyId === b.id)).toBe(true);
    expect(activity.some((x: { entityId: string }) => x.entityId === a.company.id)).toBe(false);
  });
});
