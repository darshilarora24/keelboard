import type { OrgDesign, OrgDesignAgent } from "@keelboard/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, createDemoCompany } from "../api";
import { ErrorBox } from "../components";

type Mode = "design" | "manual";

export function NewCompanyPage() {
  const [mode, setMode] = useState<Mode>("design");
  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div>
        <h1>New company</h1>
        <p className="sub">A company is a team of AI agents with an org chart.</p>
      </div>
      <div className="segmented" role="tablist" aria-label="How to set up the company">
        <button role="tab" aria-selected={mode === "design"} className={mode === "design" ? "on" : ""} onClick={() => setMode("design")}>
          Design with AI
        </button>
        <button role="tab" aria-selected={mode === "manual"} className={mode === "manual" ? "on" : ""} onClick={() => setMode("manual")}>
          Set up by hand
        </button>
      </div>
      {mode === "design" ? <DesignWithAi /> : <ManualSetup />}
    </div>
  );
}

function useCreated() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return async (companyId: string, page: string) => {
    await qc.invalidateQueries({ queryKey: ["companies"] });
    navigate(`/c/${companyId}/${page}`);
  };
}

function ManualSetup() {
  const created = useCreated();
  const [name, setName] = useState("");
  const [mission, setMission] = useState("");
  const [withTeam, setWithTeam] = useState(true);
  const create = useMutation({
    mutationFn: () =>
      withTeam ? createDemoCompany(name.trim(), mission.trim()) : api.createCompany({ name: name.trim(), mission: mission.trim() }),
    onSuccess: (company) => created(company.id, withTeam ? "tasks" : "org"),
  });
  return (
    <form
      className="panel form"
      style={{ maxWidth: 560 }}
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Northwind Studio" autoFocus required />
      </label>
      <label>
        Mission
        <textarea value={mission} onChange={(e) => setMission(e.target.value)} placeholder="What the company exists to do. Every agent sees this." />
      </label>
      <label style={{ flexDirection: "row", alignItems: "center", gap: 8, fontWeight: 400, color: "var(--fg)" }}>
        <input type="checkbox" checked={withTeam} onChange={(e) => setWithTeam(e.target.checked)} />
        Start with a CEO, a Creative Director and a CMO
      </label>
      <ErrorBox error={create.error} />
      <div className="form-foot">
        <button type="submit" className="primary" disabled={!name.trim() || create.isPending}>
          {create.isPending ? "Creating…" : "Create company"}
        </button>
      </div>
    </form>
  );
}

function DesignWithAi() {
  const created = useCreated();
  const [description, setDescription] = useState("");
  const [size, setSize] = useState<"small" | "medium" | "large">("small");
  const [draft, setDraft] = useState<OrgDesign | null>(null);
  const [started, setStarted] = useState<number | null>(null);
  const [, tick] = useState(0);

  const design = useMutation({
    mutationFn: () => api.designOrg(description.trim(), size),
    onMutate: () => setStarted(Date.now()),
    onSuccess: (d) => setDraft(d),
    onSettled: () => setStarted(null),
  });
  useEffect(() => {
    if (!started) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [started]);

  const create = useMutation({
    mutationFn: () => api.createCompany({ name: draft!.companyName.trim(), mission: draft!.mission.trim(), team: draft!.agents }),
    onSuccess: (company) => created(company.id, "org"),
  });

  return (
    <div className="stack">
      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          design.mutate();
        }}
      >
        <label>
          Describe the business
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Lumen makes a smart water bottle for busy office workers. We launch online in six weeks and sell direct to consumers."
            style={{ minHeight: 110 }}
            autoFocus
          />
        </label>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <label style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            Team size
            <select value={size} onChange={(e) => setSize(e.target.value as typeof size)}>
              <option value="small">Small (3–5 agents)</option>
              <option value="medium">Medium (5–8 agents)</option>
              <option value="large">Large (8–12 agents)</option>
            </select>
          </label>
          <button type="submit" className={draft ? "" : "primary"} disabled={description.trim().length < 10 || design.isPending}>
            {design.isPending
              ? `Designing… ${started ? Math.round((Date.now() - started) / 1000) : 0}s`
              : draft
                ? "Draft again"
                : "Draft org chart"}
          </button>
        </div>
        {design.isPending && <p className="small sub">Claude is drafting roles and instructions. This takes about a minute.</p>}
        <ErrorBox error={design.error} />
      </form>

      {draft && (
        <DraftEditor
          draft={draft}
          onChange={setDraft}
          onCreate={() => create.mutate()}
          creating={create.isPending}
          error={create.error}
        />
      )}
    </div>
  );
}

function DraftEditor({
  draft,
  onChange,
  onCreate,
  creating,
  error,
}: {
  draft: OrgDesign;
  onChange: (d: OrgDesign) => void;
  onCreate: () => void;
  creating: boolean;
  error: unknown;
}) {
  const setAgent = (key: string, patch: Partial<OrgDesignAgent>) =>
    onChange({ ...draft, agents: draft.agents.map((a) => (a.key === key ? { ...a, ...patch } : a)) });
  const remove = (key: string) => {
    const gone = draft.agents.find((a) => a.key === key)!;
    onChange({
      ...draft,
      agents: draft.agents
        .filter((a) => a.key !== key)
        .map((a) => (a.reportsTo === key ? { ...a, reportsTo: gone.reportsTo } : a)),
    });
  };
  // Managers a given agent may report to: anyone who is not the agent itself or one of its reports.
  const below = (key: string): Set<string> => {
    const out = new Set<string>([key]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const a of draft.agents) if (a.reportsTo && out.has(a.reportsTo) && !out.has(a.key)) (out.add(a.key), (grew = true));
    }
    return out;
  };
  const depth = (a: OrgDesignAgent): number => {
    let d = 0;
    let cursor = a.reportsTo;
    while (cursor && d < 20) {
      d++;
      cursor = draft.agents.find((x) => x.key === cursor)?.reportsTo ?? null;
    }
    return d;
  };
  const ordered: OrgDesignAgent[] = [];
  const visit = (parent: string | null) => {
    for (const a of draft.agents.filter((x) => x.reportsTo === parent)) {
      ordered.push(a);
      visit(a.key);
    }
  };
  visit(null);

  return (
    <div className="panel form">
      <h2 style={{ margin: 0 }}>Review the draft</h2>
      {draft.rationale && <p className="sub small">{draft.rationale}</p>}
      <div className="row" style={{ alignItems: "flex-start" }}>
        <label style={{ flex: 1 }}>
          Company name
          <input value={draft.companyName} onChange={(e) => onChange({ ...draft, companyName: e.target.value })} />
        </label>
        <label style={{ flex: 2 }}>
          Mission
          <input value={draft.mission} onChange={(e) => onChange({ ...draft, mission: e.target.value })} />
        </label>
      </div>
      <div className="stack" style={{ gap: 8 }}>
        {ordered.map((a) => {
          const blocked = below(a.key);
          return (
            <div key={a.key} className="draft-agent" style={{ marginLeft: depth(a) * 22 }}>
              <div className="row" style={{ alignItems: "flex-end" }}>
                <label style={{ width: 130 }}>
                  Name
                  <input value={a.name} onChange={(e) => setAgent(a.key, { name: e.target.value })} />
                </label>
                <label style={{ flex: 1, minWidth: 160 }}>
                  Title
                  <input value={a.title} onChange={(e) => setAgent(a.key, { title: e.target.value })} />
                </label>
                <label style={{ width: 200 }}>
                  Reports to
                  <select
                    value={a.reportsTo ?? ""}
                    disabled={!a.reportsTo}
                    onChange={(e) => setAgent(a.key, { reportsTo: e.target.value })}
                  >
                    {!a.reportsTo && <option value="">The board (top)</option>}
                    {draft.agents
                      .filter((m) => !blocked.has(m.key))
                      .map((m) => (
                        <option key={m.key} value={m.key}>
                          {m.name} · {m.title}
                        </option>
                      ))}
                  </select>
                </label>
                <button type="button" className="small danger" disabled={!a.reportsTo} onClick={() => remove(a.key)} title={a.reportsTo ? "Remove this role" : "The top agent stays"}>
                  Remove
                </button>
              </div>
              <label>
                Instructions
                <textarea value={a.instructions} onChange={(e) => setAgent(a.key, { instructions: e.target.value })} style={{ minHeight: 60 }} />
              </label>
            </div>
          );
        })}
      </div>
      <ErrorBox error={error} />
      <div className="form-foot">
        <button type="button" className="primary" onClick={onCreate} disabled={creating || !draft.companyName.trim()}>
          {creating ? "Creating…" : `Create company and hire ${draft.agents.length} agents`}
        </button>
      </div>
    </div>
  );
}
