import type { CreateMemoryInput, Memory, UpdateMemoryInput } from "@keelboard/shared";
import { type Actor, actorId, actorRunId } from "./actor.js";
import { transaction } from "./db.js";
import { forbidden, notFound } from "./errors.js";
import { newId, nowIso } from "./ids.js";
import type { Store } from "./store.js";

type Row = Record<string, unknown>;

function toMemory(r: Row): Memory {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    title: String(r.title),
    content: String(r.content),
    tags: String(r.tags).split(" ").filter(Boolean),
    pinned: Number(r.pinned) === 1,
    createdByType: r.created_by_type as Memory["createdByType"],
    createdByAgentId: r.created_by_agent_id == null ? null : String(r.created_by_agent_id),
    sourceTaskId: r.source_task_id == null ? null : String(r.source_task_id),
    runId: r.run_id == null ? null : String(r.run_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have how i in into is it its of on or our that the their this to was we what when which who will with you your".split(
    " ",
  ),
);

/**
 * Turns free text into an FTS5 query that matches any meaningful word, so "Plan the launch of our bottle"
 * finds memories about "launch" or "bottle". Returns null when nothing searchable is left.
 */
export function toFtsQuery(text: string): string | null {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  const unique = [...new Set(words)].slice(0, 24);
  return unique.length ? unique.map((w) => `"${w}"`).join(" OR ") : null;
}

/** Shared, searchable facts and decisions for a company, written by agents and the board. */
export class MemoryStore {
  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  get(companyId: string, id: string): Memory {
    const row = this.db.prepare(`SELECT * FROM memories WHERE id = ? AND company_id = ?`).get(id, companyId) as
      | Row
      | undefined;
    if (!row) throw notFound("memory");
    return toMemory(row);
  }

  /** Lists memories: by relevance when there is a query, otherwise pinned first and then newest. */
  list(companyId: string, opts: { query?: string; limit?: number } = {}): Memory[] {
    this.store.getCompany(companyId);
    const limit = Math.min(opts.limit ?? 100, 500);
    const fts = opts.query ? toFtsQuery(opts.query) : null;
    if (opts.query && !fts) return [];
    if (fts) {
      return (
        this.db
          .prepare(
            `SELECT m.* FROM memories_fts f JOIN memories m ON m.rowid = f.rowid
             WHERE memories_fts MATCH ? AND m.company_id = ?
             ORDER BY bm25(memories_fts, 4.0, 1.0, 2.0) LIMIT ?`,
          )
          .all(fts, companyId, limit) as Row[]
      ).map(toMemory);
    }
    return (
      this.db
        .prepare(`SELECT * FROM memories WHERE company_id = ? ORDER BY pinned DESC, updated_at DESC, rowid DESC LIMIT ?`)
        .all(companyId, limit) as Row[]
    ).map(toMemory);
  }

  /** What a run should know: every pinned memory plus the best matches for the work at hand. */
  forPrompt(companyId: string, about: string, max = 10): Memory[] {
    const pinned = (
      this.db
        .prepare(`SELECT * FROM memories WHERE company_id = ? AND pinned = 1 ORDER BY updated_at DESC LIMIT ?`)
        .all(companyId, max) as Row[]
    ).map(toMemory);
    const seen = new Set(pinned.map((m) => m.id));
    const related = this.list(companyId, { query: about, limit: max }).filter((m) => !seen.has(m.id));
    return [...pinned, ...related].slice(0, max);
  }

  create(companyId: string, input: CreateMemoryInput, actor: Actor): Memory {
    this.store.getCompany(companyId);
    if (actor.type === "agent" && input.pinned) throw forbidden("only the board can pin memories");
    if (input.sourceTaskId) input.sourceTaskId = this.store.resolveTask(companyId, input.sourceTaskId).id;
    const now = nowIso();
    const content = input.content;
    const title = input.title?.trim() || content.split("\n")[0].slice(0, 80);
    const id = newId();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO memories (id, company_id, title, content, tags, pinned, created_by_type, created_by_agent_id,
             source_task_id, run_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          companyId,
          title,
          content,
          (input.tags ?? []).map((t) => t.replace(/\s+/g, "-")).join(" "),
          input.pinned ? 1 : 0,
          actor.type,
          actorId(actor),
          input.sourceTaskId ?? null,
          actorRunId(actor),
          now,
          now,
        );
      this.store.logActivity(companyId, actor, "memory.created", "memory", id, { title });
    });
    this.store.bus.publish(companyId, { type: "memory.changed", memoryId: id });
    return this.get(companyId, id);
  }

  private assertMayChange(actor: Actor, memory: Memory): void {
    if (actor.type === "agent" && memory.createdByAgentId !== actor.agentId) {
      throw forbidden("agents may only change memories they saved");
    }
  }

  update(companyId: string, id: string, patch: UpdateMemoryInput, actor: Actor): Memory {
    const current = this.get(companyId, id);
    this.assertMayChange(actor, current);
    if (actor.type === "agent" && patch.pinned !== undefined) throw forbidden("only the board can pin memories");
    const next = { ...current, ...patch };
    transaction(this.db, () => {
      this.db
        .prepare(`UPDATE memories SET title = ?, content = ?, tags = ?, pinned = ?, updated_at = ? WHERE id = ?`)
        .run(next.title, next.content, next.tags.map((t) => t.replace(/\s+/g, "-")).join(" "), next.pinned ? 1 : 0, nowIso(), id);
      this.store.logActivity(companyId, actor, "memory.updated", "memory", id, {
        title: next.title,
        fields: Object.keys(patch),
      });
    });
    this.store.bus.publish(companyId, { type: "memory.changed", memoryId: id });
    return this.get(companyId, id);
  }

  delete(companyId: string, id: string, actor: Actor): void {
    const current = this.get(companyId, id);
    this.assertMayChange(actor, current);
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id);
      this.store.logActivity(companyId, actor, "memory.deleted", "memory", id, { title: current.title });
    });
    this.store.bus.publish(companyId, { type: "memory.changed", memoryId: id });
  }
}
