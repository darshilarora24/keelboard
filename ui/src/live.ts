import type { RunEvent, StreamEvent } from "@keelboard/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

/** Subscribes to the company's event stream and refreshes the affected queries. */
export function useCompanyStream(companyId: string | undefined): boolean {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!companyId) return;
    const source = new EventSource(`/api/companies/${companyId}/stream`);
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (msg) => {
      const e = JSON.parse(msg.data) as StreamEvent;
      switch (e.type) {
        case "task.changed":
          qc.invalidateQueries({ queryKey: ["analytics", companyId] });
          qc.invalidateQueries({ queryKey: ["tasks", companyId] });
          qc.invalidateQueries({ queryKey: ["task", companyId] });
          break;
        case "comment.added":
          qc.invalidateQueries({ queryKey: ["task", companyId] });
          break;
        case "agent.changed":
          qc.invalidateQueries({ queryKey: ["agents", companyId] });
          qc.invalidateQueries({ queryKey: ["budget", companyId] });
          break;
        case "company.changed":
          qc.invalidateQueries({ queryKey: ["companies"] });
          qc.invalidateQueries({ queryKey: ["company", companyId] });
          qc.invalidateQueries({ queryKey: ["budget", companyId] });
          break;
        case "approval.changed":
          qc.invalidateQueries({ queryKey: ["approvals", companyId] });
          break;
        case "run.changed":
          qc.invalidateQueries({ queryKey: ["analytics", companyId] });
          qc.invalidateQueries({ queryKey: ["task", companyId] });
          qc.invalidateQueries({ queryKey: ["runs", companyId] });
          qc.invalidateQueries({ queryKey: ["run", companyId, e.runId] });
          qc.invalidateQueries({ queryKey: ["budget", companyId] });
          break;
        case "run.event":
          qc.setQueryData(["run", companyId, e.runId], (old: { events: RunEvent[] } | undefined) =>
            old && !old.events.some((x) => x.id === e.event.id) ? { ...old, events: [...old.events, e.event] } : old,
          );
          break;
        case "memory.changed":
          qc.invalidateQueries({ queryKey: ["memories", companyId] });
          break;
        case "activity.added":
          qc.invalidateQueries({ queryKey: ["activity", companyId] });
          break;
      }
    };
    return () => {
      source.close();
      setConnected(false);
    };
  }, [companyId, qc]);
  return connected;
}
