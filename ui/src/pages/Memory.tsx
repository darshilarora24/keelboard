import type { Memory } from "@keelboard/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Markdown } from "../Markdown";
import { ErrorBox, Loading, agentLabel, timeAgo, useAgents, useCompanyId } from "../components";

const parseTags = (s: string) =>
  s
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

export function MemoryPage() {
  const companyId = useCompanyId();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(id);
  }, [query]);
  const memories = useQuery({ queryKey: ["memories", companyId, debounced], queryFn: () => api.memories(companyId, debounced) });

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Company memory</h1>
          <p className="sub">
            Facts and decisions every agent can reuse. Pinned entries go into every run; others are added when they match
            the task.
          </p>
        </div>
        <button className="primary" onClick={() => setAdding((v) => !v)}>
          {adding ? "Close" : "Add memory"}
        </button>
      </div>
      {adding && <MemoryForm companyId={companyId} onDone={() => setAdding(false)} />}
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search memory, e.g. audience, pricing, brand"
        aria-label="Search memory"
      />
      <ErrorBox error={memories.error} />
      {memories.isLoading ? (
        <Loading />
      ) : !memories.data?.length ? (
        <div className="panel empty">
          {debounced ? "Nothing matches that search." : "Nothing saved yet. Agents add to memory as they settle decisions, and you can add entries too."}
        </div>
      ) : (
        <div className="stack">
          {memories.data.map((m) => (
            <MemoryCard key={m.id} companyId={companyId} memory={m} />
          ))}
        </div>
      )}
    </div>
  );
}

function MemoryCard({ companyId, memory: m }: { companyId: string; memory: Memory }) {
  const qc = useQueryClient();
  const agents = useAgents(companyId);
  const tasks = useQuery({ queryKey: ["tasks", companyId], queryFn: () => api.tasks(companyId), enabled: Boolean(m.sourceTaskId) });
  const [editing, setEditing] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["memories", companyId] });
  const pin = useMutation({ mutationFn: () => api.updateMemory(companyId, m.id, { pinned: !m.pinned }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api.deleteMemory(companyId, m.id), onSuccess: refresh });
  const source = tasks.data?.find((t) => t.id === m.sourceTaskId);

  if (editing) return <MemoryForm companyId={companyId} memory={m} onDone={() => setEditing(false)} />;
  return (
    <div className={`panel memory ${m.pinned ? "pinned" : ""}`}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <strong>{m.title}</strong>
          {m.pinned && <span className="badge blocked" style={{ marginLeft: 8 }}>pinned</span>}
        </div>
        <div className="row">
          <button className="small" onClick={() => pin.mutate()} disabled={pin.isPending}>
            {m.pinned ? "Unpin" : "Pin"}
          </button>
          <button className="small" onClick={() => setEditing(true)}>
            Edit
          </button>
          <button
            className="small danger"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(`Delete "${m.title}" from company memory? This cannot be undone.`)) remove.mutate();
            }}
          >
            Delete
          </button>
        </div>
      </div>
      <div style={{ marginTop: 8 }}>
        <Markdown text={m.content} />
      </div>
      <div className="row small sub" style={{ marginTop: 8 }}>
        {m.tags.map((t) => (
          <span key={t} className="tag">
            {t}
          </span>
        ))}
        <span>
          Saved by {m.createdByType === "agent" ? agentLabel(agents.data, m.createdByAgentId) : "the board"} ·{" "}
          {timeAgo(m.updatedAt)}
        </span>
        {source && (
          <span>
            · from <Link to={`/c/${companyId}/tasks/${source.identifier}`}>{source.identifier}</Link>
          </span>
        )}
        {m.runId && (
          <span>
            · <Link to={`/c/${companyId}/runs/${m.runId}`}>run</Link>
          </span>
        )}
      </div>
      <ErrorBox error={pin.error ?? remove.error} />
    </div>
  );
}

function MemoryForm({ companyId, memory, onDone }: { companyId: string; memory?: Memory; onDone: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(memory?.title ?? "");
  const [content, setContent] = useState(memory?.content ?? "");
  const [tags, setTags] = useState(memory?.tags.join(", ") ?? "");
  const [pinned, setPinned] = useState(memory?.pinned ?? false);
  const save = useMutation({
    mutationFn: () => {
      const input = { title: title.trim() || undefined, content: content.trim(), tags: parseTags(tags), pinned };
      return memory ? api.updateMemory(companyId, memory.id, { ...input, title: input.title ?? memory.title }) : api.createMemory(companyId, input);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["memories", companyId] });
      onDone();
    },
  });
  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Target audience" autoFocus />
      </label>
      <label>
        Fact or decision
        <textarea value={content} onChange={(e) => setContent(e.target.value)} placeholder="Busy professionals aged 25 to 45 who forget to drink water." required />
      </label>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label style={{ flex: 1 }}>
          Tags (comma separated)
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="audience, marketing" />
        </label>
        <label style={{ flexDirection: "row", alignItems: "center", gap: 8, fontWeight: 400, color: "var(--fg)", paddingBottom: 6 }}>
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin: include in every run
        </label>
      </div>
      <ErrorBox error={save.error} />
      <div className="form-foot">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!content.trim() || save.isPending}>
          {memory ? "Save changes" : "Save to memory"}
        </button>
      </div>
    </form>
  );
}
