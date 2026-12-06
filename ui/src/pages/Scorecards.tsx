import type { AgentScorecard, CompanyAnalytics } from "@keelboard/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Badge, ErrorBox, Loading, agentLabel, useAgents, useCompanyId } from "../components";

const RANGES = [7, 30, 90] as const;
const usd = (n: number) => (n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`);
const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);
const secs = (n: number | null) => (n == null ? "—" : n < 60 ? `${Math.round(n)}s` : `${Math.floor(n / 60)}m ${Math.round(n % 60)}s`);
const hours = (n: number | null) => (n == null ? "—" : n < 1 ? `${Math.round(n * 60)} min` : `${n.toFixed(1)} h`);

export function ScorecardsPage() {
  const companyId = useCompanyId();
  const [days, setDays] = useState<number>(30);
  const agents = useAgents(companyId);
  const data = useQuery({ queryKey: ["analytics", companyId, days], queryFn: () => api.analytics(companyId, days) });
  const [sort, setSort] = useState<keyof AgentScorecard>("costUsd");

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Scorecards</h1>
          <p className="sub">How each agent is doing and where the money goes.</p>
        </div>
        <div className="segmented" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r} className={r === days ? "on" : ""} aria-pressed={r === days} onClick={() => setDays(r)}>
              {r} days
            </button>
          ))}
        </div>
      </div>
      <ErrorBox error={data.error} />
      {data.isLoading || !data.data ? (
        <Loading />
      ) : (
        <>
          <Kpis a={data.data} />
          <div className="panel">
            <h2>Spend per day</h2>
            <DailyCostChart daily={data.data.daily} />
          </div>
          <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
            <h2 style={{ padding: "14px 16px 0" }}>Agents</h2>
            <AgentTable
              cards={data.data.agents}
              label={(id) => agentLabel(agents.data, id)}
              sort={sort}
              onSort={setSort}
            />
          </div>
          {data.data.topTasks.length > 0 && (
            <div className="panel" style={{ padding: 0 }}>
              <h2 style={{ padding: "14px 16px 0" }}>Most expensive work</h2>
              <table>
                <tbody>
                  {data.data.topTasks.map((t) => (
                    <tr key={t.taskId}>
                      <td className="ident" style={{ width: 90 }}>
                        {t.identifier}
                      </td>
                      <td>
                        <Link to={`/c/${companyId}/tasks/${t.identifier}`}>{t.title}</Link>
                      </td>
                      <td style={{ width: 120 }}>
                        <Badge value={t.status} />
                      </td>
                      <td className="num" style={{ width: 120 }}>
                        {usd(t.totalUsd)}
                        <div className="small sub">incl. sub-tasks</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Kpis({ a }: { a: CompanyAnalytics }) {
  const finished = a.totals.succeeded + a.totals.failed;
  const tiles = [
    { label: "Spend", value: usd(a.totals.costUsd), note: `${a.totals.runs} runs` },
    { label: "Run success", value: finished ? pct(a.totals.succeeded / finished) : "—", note: `${a.totals.failed} failed` },
    { label: "Tasks done", value: String(a.totals.tasksCompleted), note: `${a.totals.openTasks} open now` },
    { label: "Average run", value: secs(a.totals.avgRunSeconds), note: "start to finish" },
  ];
  return (
    <div className="kpis">
      {tiles.map((t) => (
        <div key={t.label} className="panel kpi">
          <div className="kpi-label">{t.label}</div>
          <div className="kpi-value">{t.value}</div>
          <div className="small sub">{t.note}</div>
        </div>
      ))}
    </div>
  );
}

/** Columns of daily spend: one series, so the title names it and there is no legend. */
function DailyCostChart({ daily }: { daily: CompanyAnalytics["daily"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 860;
  const H = 200;
  const pad = { top: 16, right: 8, bottom: 26, left: 48 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const max = Math.max(...daily.map((d) => d.costUsd), 0);
  const niceMax = max === 0 ? 1 : niceCeil(max);
  const slot = plotW / daily.length;
  const barW = Math.min(24, Math.max(2, slot - 2));
  const y = (v: number) => pad.top + plotH - (v / niceMax) * plotH;
  const ticks = [0, niceMax / 2, niceMax];
  const labelEvery = Math.ceil(daily.length / 8);
  const total = daily.reduce((s, d) => s + d.costUsd, 0);
  const fmtDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });

  if (total === 0) return <div className="empty">No spend in this period yet.</div>;
  const h = hover == null ? null : daily[hover];

  return (
    <div className="chart" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Daily spend, ${usd(total)} in total over ${daily.length} days`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={W - pad.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={pad.left - 8} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">
              {usd(t)}
            </text>
          </g>
        ))}
        {daily.map((d, i) => {
          const x = pad.left + i * slot + (slot - barW) / 2;
          const top = y(d.costUsd);
          const height = pad.top + plotH - top;
          return (
            <g key={d.date}>
              {d.costUsd > 0 && <path d={columnPath(x, top, barW, height)} className={`bar ${hover === i ? "on" : ""}`} />}
              {/* Hit target spans the whole slot, so thin columns are easy to hover. */}
              <rect
                x={pad.left + i * slot}
                y={pad.top}
                width={slot}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                tabIndex={d.costUsd > 0 ? 0 : -1}
                onFocus={() => setHover(i)}
                aria-label={`${fmtDate(d.date)}: ${usd(d.costUsd)}, ${d.runs} runs`}
              />
              {i % labelEvery === 0 && (
                <text x={pad.left + i * slot + slot / 2} y={H - 8} className="axis" textAnchor="middle">
                  {fmtDate(d.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {h && hover != null && (
        <div
          className="tooltip"
          style={{ left: `${((pad.left + hover * slot + slot / 2) / W) * 100}%`, top: `${(Math.max(y(h.costUsd), pad.top) / H) * 100}%` }}
        >
          <strong>{fmtDate(h.date)}</strong>
          <div>{usd(h.costUsd)}</div>
          <div className="sub">
            {h.runs} run{h.runs === 1 ? "" : "s"}
          </div>
        </div>
      )}
    </div>
  );
}

function niceCeil(v: number): number {
  const exp = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

/** A column with a 4px rounded top and a square base on the baseline. */
function columnPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

const COLUMNS: Array<{ key: keyof AgentScorecard; label: string; fmt: (c: AgentScorecard) => string }> = [
  { key: "runs", label: "Runs", fmt: (c) => String(c.runs) },
  { key: "successRate", label: "Success", fmt: (c) => pct(c.successRate) },
  { key: "costUsd", label: "Cost", fmt: (c) => usd(c.costUsd) },
  { key: "avgRunSeconds", label: "Avg run", fmt: (c) => secs(c.avgRunSeconds) },
  { key: "tasksCompleted", label: "Done", fmt: (c) => String(c.tasksCompleted) },
  { key: "openTasks", label: "Open", fmt: (c) => String(c.openTasks) },
  { key: "medianHoursToDone", label: "Median to done", fmt: (c) => hours(c.medianHoursToDone) },
  { key: "reopened", label: "Reopened", fmt: (c) => String(c.reopened) },
  { key: "memoriesSaved", label: "Memories", fmt: (c) => String(c.memoriesSaved) },
];

function AgentTable({
  cards,
  label,
  sort,
  onSort,
}: {
  cards: AgentScorecard[];
  label: (id: string) => string;
  sort: keyof AgentScorecard;
  onSort: (k: keyof AgentScorecard) => void;
}) {
  const sorted = [...cards].sort((a, b) => Number(b[sort] ?? -1) - Number(a[sort] ?? -1));
  return (
    <table>
      <thead>
        <tr>
          <th>Agent</th>
          {COLUMNS.map((c) => (
            <th key={c.key} className="num">
              <button className={`th-sort ${sort === c.key ? "on" : ""}`} onClick={() => onSort(c.key)}>
                {c.label}
                {sort === c.key ? " ↓" : ""}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map((c) => (
          <tr key={c.agentId}>
            <td className="small">
              <strong>{label(c.agentId)}</strong>
            </td>
            {COLUMNS.map((col) => (
              <td key={col.key} className={`num small ${col.key === "reopened" && c.reopened > 0 ? "warn-text" : ""}`}>
                {col.fmt(c)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
