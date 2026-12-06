import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { TokenSigner } from "../src/auth.js";
import { createKeelboard } from "../src/keelboard.js";
import type { RunContext, RunExecutor, RunHooks, RunOutcome } from "../src/runner/types.js";

export type Script = (ctx: RunContext, call: AgentClient, hooks: RunHooks) => Promise<void | Partial<RunOutcome>>;

/** HTTP client an executor uses to act as the agent, with the run's own token. */
export class AgentClient {
  constructor(private ctx: RunContext) {}
  async req<T = any>(method: string, pathname: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.ctx.apiUrl}/api/companies/${this.ctx.company.id}${pathname}`, {
      method,
      headers: { authorization: `Bearer ${this.ctx.token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${data.error}`);
    return data as T;
  }
}

/** Executor that runs a scripted function per agent title instead of calling Claude. */
export class ScriptedExecutor implements RunExecutor {
  readonly name = "scripted";
  readonly calls: RunContext[] = [];
  constructor(private scripts: Record<string, Script>) {}
  async execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome> {
    this.calls.push(ctx);
    const script = this.scripts[ctx.agent.title] ?? this.scripts["*"];
    if (!script) return { ok: true, exitCode: 0, summary: "nothing to do" };
    hooks.emit("system", `scripted run for ${ctx.agent.title}`);
    try {
      const out = await script(ctx, new AgentClient(ctx), hooks);
      return { ok: true, exitCode: 0, ...(out ?? {}) };
    } catch (err) {
      return { ok: false, exitCode: 1, error: (err as Error).message };
    }
  }
}

export async function startTestServer(executor: RunExecutor, opts: { maxConcurrentRuns?: number } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "keelboard-test-"));
  const kb = createKeelboard({
    home,
    dbFile: ":memory:",
    executor,
    signer: TokenSigner.ephemeral(),
    maxConcurrentRuns: opts.maxConcurrentRuns ?? 3,
  });
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = kb.app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  kb.setApiUrl(url);
  kb.orchestrator.start();
  return {
    ...kb,
    url,
    home,
    async stop() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await kb.close();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

export const noopExecutor = (): RunExecutor => ({
  name: "noop",
  async execute() {
    return { ok: true, exitCode: 0 };
  },
});

/** Creates a company with a CEO and two reports through the board API. */
export type Req = ReturnType<typeof import("supertest").agent>;

export async function seedCompany(request: Req) {
  const company = (await request.post("/api/companies").send({ name: "Acme Robotics", mission: "Ship helpful robots" }).expect(201)).body;
  const ceo = (await request.post(`/api/companies/${company.id}/agents`).send({ name: "Ava", title: "CEO" }).expect(201)).body;
  const cd = (
    await request.post(`/api/companies/${company.id}/agents`).send({ name: "Cole", title: "Creative Director", reportsTo: ceo.id }).expect(201)
  ).body;
  const cmo = (
    await request.post(`/api/companies/${company.id}/agents`).send({ name: "Mira", title: "CMO", reportsTo: ceo.id }).expect(201)
  ).body;
  return { company, ceo, cd, cmo };
}
