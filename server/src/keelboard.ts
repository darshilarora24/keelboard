import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createApi } from "./app.js";
import { Approvals } from "./approvals.js";
import { TokenSigner } from "./auth.js";
import { Budgets } from "./budget.js";
import { Bus } from "./bus.js";
import { openDb } from "./db.js";
import type { ProviderStatus } from "@keelboard/shared";
import type { OrgDesigner } from "./designer.js";
import { MemoryStore } from "./memory.js";
import { Orchestrator } from "./runner/orchestrator.js";
import type { RunExecutor } from "./runner/types.js";
import { Store } from "./store.js";

export interface KeelboardOptions {
  home: string;
  /** Defaults to <home>/keelboard.db. Use ":memory:" in tests. */
  dbFile?: string;
  executor: RunExecutor;
  designer: OrgDesigner;
  maxConcurrentRuns?: number;
  runTimeoutMs?: number;
  signer?: TokenSigner;
  trustLocalBoard?: boolean;
  /** Reports which agent CLIs are ready. Defaults to an empty list (tests). */
  providers?: () => ProviderStatus[] | Promise<ProviderStatus[]>;
}

/** Wires the database, store, run orchestrator and API router together. */
export function createKeelboard(opts: KeelboardOptions) {
  fs.mkdirSync(opts.home, { recursive: true });
  const db = openDb(opts.dbFile ?? path.join(opts.home, "keelboard.db"));
  const store = new Store(db, new Bus());
  const memory = new MemoryStore(store);
  const budgets = new Budgets(store);
  const approvals = new Approvals(store);
  const signer = opts.signer ?? TokenSigner.fromHome(opts.home);
  let apiUrl = "http://127.0.0.1:0";
  const orchestrator = new Orchestrator(store, memory, budgets, approvals, signer, opts.executor, {
    home: opts.home,
    maxConcurrentRuns: opts.maxConcurrentRuns ?? 3,
    runTimeoutMs: opts.runTimeoutMs ?? 15 * 60 * 1000,
    apiUrl: () => apiUrl,
  });
  const app = express();
  app.disable("x-powered-by");
  app.use("/api", createApi({ store, signer, orchestrator, memory, designer: opts.designer, budgets, approvals, trustLocalBoard: opts.trustLocalBoard ?? true, providers: opts.providers ?? (() => []) }));
  return {
    app,
    db,
    store,
    memory,
    budgets,
    approvals,
    orchestrator,
    signer,
    setApiUrl(url: string) {
      apiUrl = url;
    },
    async close() {
      await orchestrator.stop();
      db.close();
    },
  };
}
