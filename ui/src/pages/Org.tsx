import type { Agent } from "@keelboard/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import type { Provider } from "@keelboard/shared";
import { AgentSelect, ErrorBox, LocalModelSelect, Loading, ProviderHint, ProviderSelect, useAgents, useCompanyId, useProviders } from "../components";
import { pauseLabel } from "./Budgets";

export function OrgPage() {
  const companyId = useCompanyId();
  const agents = useAgents(companyId);
  const runs = useQuery({ queryKey: ["runs", companyId], queryFn: () => api.runs(companyId) });
  const [adding, setAdding] = useState(false);
  const busy = new Set(runs.data?.filter((r) => r.status === "running").map((r) => r.agentId));

  const roots = agents.data?.filter((a) => !a.reportsTo || !agents.data.some((b) => b.id === a.reportsTo)) ?? [];
  const reportsOf = (id: string) => agents.data?.filter((a) => a.reportsTo === id) ?? [];
  const renderTree = (list: Agent[]) => (
    <ul>
      {list.map((a) => (
        <li key={a.id}>
          <AgentCard agent={a} companyId={companyId} running={busy.has(a.id)} />
          {reportsOf(a.id).length > 0 && renderTree(reportsOf(a.id))}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Org chart</h1>
          <p className="sub">Who reports to whom. Managers delegate sub-tasks to their direct reports.</p>
        </div>
        <button className="primary" onClick={() => setAdding((v) => !v)}>
          {adding ? "Close" : "Add agent"}
        </button>
      </div>
      {adding && <NewAgentForm companyId={companyId} onDone={() => setAdding(false)} />}
      <ErrorBox error={agents.error} />
      {agents.isLoading ? (
        <Loading />
      ) : roots.length === 0 ? (
        <div className="panel empty">No agents yet. Add a CEO first, then the people who report to them.</div>
      ) : (
        <div className="org">{renderTree(roots)}</div>
      )}
    </div>
  );
}

function AgentCard({ agent, companyId, running }: { agent: Agent; companyId: string; running: boolean }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => api.updateAgent(companyId, agent.id, { status: agent.status === "active" ? "paused" : "active" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agents", companyId] }),
  });
  const wake = useMutation({ mutationFn: () => api.wakeAgent(companyId, agent.id) });
  const providers = useProviders();
  // Model names belong to one provider, so switching provider goes back to that provider's default model.
  const setProvider = useMutation({
    mutationFn: (provider: Provider) => api.updateAgent(companyId, agent.id, { provider, model: "" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agents", companyId] }),
  });
  const setModel = useMutation({
    mutationFn: (model: string) => api.updateAgent(companyId, agent.id, { model }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agents", companyId] }),
  });
  return (
    <div className="agent-card">
      <div className="row" style={{ marginTop: 0, justifyContent: "space-between" }}>
        <strong>{agent.name}</strong>
        <span className="row small">
          {running && (
            <>
              <span className="dot pulse" /> working
            </>
          )}
          {agent.status === "paused" && <span className="badge paused">{pauseLabel(agent.pausedReason)}</span>}
        </span>
      </div>
      <span className="title">
        {agent.title}
        {agent.model ? ` · ${agent.model}` : ""}
      </span>
      <label className="small sub" style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 8 }}>
        Runs on
        <ProviderSelect
          label={`${agent.name} runs on`}
          value={agent.provider}
          statuses={providers.data}
          disabled={setProvider.isPending || running}
          onChange={(p) => setProvider.mutate(p)}
        />
      </label>
      {agent.provider === "local" && (
        <label className="small sub" style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 6 }}>
          Model
          <LocalModelSelect
            label={`${agent.name}'s local model`}
            value={agent.model}
            statuses={providers.data}
            disabled={setModel.isPending || running}
            onChange={(m) => setModel.mutate(m)}
          />
        </label>
      )}
      <ProviderHint provider={agent.provider} statuses={providers.data} />
      <div className="row">
        <button className="small" onClick={() => wake.mutate()} disabled={agent.status !== "active" || wake.isPending}>
          Wake
        </button>
        <button
          className="small"
          onClick={() => toggle.mutate()}
          disabled={toggle.isPending}
          title={agent.pausedReason && agent.pausedReason !== "board" ? "Raise the budget on the Budgets page to keep this agent working" : undefined}
        >
          {agent.status === "active" ? "Pause" : "Resume"}
        </button>
      </div>
      <ErrorBox error={toggle.error ?? wake.error ?? setProvider.error ?? setModel.error} />
    </div>
  );
}

function NewAgentForm({ companyId, onDone }: { companyId: string; onDone: () => void }) {
  const qc = useQueryClient();
  const agents = useAgents(companyId);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [reportsTo, setReportsTo] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [model, setModel] = useState("");
  const [provider, setProvider] = useState<Provider>("claude");
  const providers = useProviders();
  const create = useMutation({
    mutationFn: () =>
      api.createAgent(companyId, {
        name: name.trim(),
        title: title.trim(),
        reportsTo,
        instructions: instructions.trim(),
        model: model.trim(),
        provider,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["agents", companyId] });
      onDone();
    },
  });
  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <div className="row" style={{ alignItems: "flex-start" }}>
        <label style={{ flex: 1 }}>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Riley" required autoFocus />
        </label>
        <label style={{ flex: 1 }}>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Head of Product" required />
        </label>
        <label style={{ flex: 1 }}>
          Reports to
          <AgentSelect agents={agents.data} value={reportsTo} onChange={setReportsTo} noneLabel="The board (top level)" />
        </label>
      </div>
      <label>
        Instructions
        <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="What this agent owns and how it should work." />
      </label>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <label style={{ flex: 1 }}>
          Runs on
          <ProviderSelect value={provider} onChange={setProvider} statuses={providers.data} />
          <ProviderHint provider={provider} statuses={providers.data} />
        </label>
        <label style={{ flex: 1 }}>
          Model (optional)
          {provider === "local" ? (
            <LocalModelSelect value={model} onChange={setModel} statuses={providers.data} />
          ) : (
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={provider === "claude" ? "Default, or e.g. sonnet" : provider === "codex" ? "Default, or e.g. gpt-5" : "Default, or e.g. gemini-2.5-pro"}
            />
          )}
        </label>
      </div>
      <ErrorBox error={create.error} />
      <div className="form-foot">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!name.trim() || !title.trim() || create.isPending}>
          Add agent
        </button>
      </div>
    </form>
  );
}
