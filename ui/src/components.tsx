import { PROVIDER_LABELS, PROVIDERS, type Agent, type Provider, type ProviderStatus } from "@keelboard/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "./api";

export function useCompanyId(): string {
  return useParams().companyId as string;
}

/** Which agent CLIs are installed and signed in. The server checks at most once a minute. */
export function useProviders() {
  return useQuery({ queryKey: ["providers"], queryFn: api.providers, staleTime: 60_000 });
}

function providerNote(s: ProviderStatus | undefined): string {
  if (!s) return "";
  if (s.id === "local" && !s.installed) return s.models ? " (no models)" : " (not running)";
  if (!s.installed) return " (not installed)";
  if (s.signedIn === false) return " (not signed in)";
  return "";
}

/** Picks which CLI an agent runs on, flagging any that are not ready on this machine. */
export function ProviderSelect({
  value,
  onChange,
  statuses,
  disabled,
  label = "Runs on",
}: {
  value: Provider;
  onChange: (p: Provider) => void;
  statuses: ProviderStatus[] | undefined;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Provider)}>
      {PROVIDERS.map((p) => (
        <option key={p} value={p}>
          {PROVIDER_LABELS[p]}
          {providerNote(statuses?.find((s) => s.id === p))}
        </option>
      ))}
    </select>
  );
}

/** A one-line warning when the chosen provider is not ready, with what to do about it. */
export function ProviderHint({ provider, statuses }: { provider: Provider; statuses: ProviderStatus[] | undefined }) {
  const s = statuses?.find((x) => x.id === provider);
  if (!s || (s.installed && s.signedIn !== false) || !s.hint) return null;
  return <p className="small warn-text" style={{ margin: 0 }}>{s.hint}</p>;
}

/** Picks which local model an agent uses, from the models the local server lists. */
export function LocalModelSelect({
  value,
  onChange,
  statuses,
  disabled,
  label = "Model",
}: {
  value: string;
  onChange: (model: string) => void;
  statuses: ProviderStatus[] | undefined;
  disabled?: boolean;
  label?: string;
}) {
  const models = statuses?.find((s) => s.id === "local")?.models ?? [];
  const missing = value && !models.includes(value);
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">{models.length ? `Default (${models[0]})` : "Default"}</option>
      {missing && <option value={value}>{value} (not on the server)</option>}
      {models.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
    </select>
  );
}

export const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function useAgents(companyId: string) {
  return useQuery({ queryKey: ["agents", companyId], queryFn: () => api.agents(companyId) });
}

export function agentLabel(agents: Agent[] | undefined, id: string | null): string {
  if (!id) return "Unassigned";
  const a = agents?.find((x) => x.id === id);
  return a ? `${a.name} · ${a.title}` : "Unknown agent";
}

export function Badge({ value }: { value: string }) {
  return <span className={`badge ${value}`}>{value.replace("_", " ")}</span>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error">{error instanceof Error ? error.message : String(error)}</div>;
}

export function Loading() {
  return <div className="empty">Loading…</div>;
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function duration(start: string | null, end: string | null): string {
  if (!start) return "";
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function AgentSelect({
  agents,
  value,
  onChange,
  allowNone = true,
  noneLabel = "Unassigned",
  disabled,
}: {
  agents: Agent[] | undefined;
  value: string | null;
  onChange: (id: string | null) => void;
  allowNone?: boolean;
  noneLabel?: string;
  disabled?: boolean;
}) {
  return (
    <select value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
      {allowNone && <option value="">{noneLabel}</option>}
      {agents?.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.title}
        </option>
      ))}
    </select>
  );
}

/** A duration that keeps counting while the run is still going. */
export function Elapsed({ start, end }: { start: string | null; end: string | null }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!start || end) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [start, end]);
  return <>{duration(start, end)}</>;
}
