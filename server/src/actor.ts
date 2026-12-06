/** Who is making a request: the human board (local operator) or an agent during one of its runs. */
export type Actor =
  | { type: "board" }
  | { type: "agent"; agentId: string; companyId: string; runId: string }
  | { type: "system" };

export const BOARD: Actor = { type: "board" };
export const SYSTEM: Actor = { type: "system" };

export function actorId(actor: Actor): string | null {
  return actor.type === "agent" ? actor.agentId : null;
}

export function actorRunId(actor: Actor): string | null {
  return actor.type === "agent" ? actor.runId : null;
}
