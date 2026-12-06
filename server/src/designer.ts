import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { OrgDesign } from "@keelboard/shared";
import { orgDesignSchema } from "@keelboard/shared";
import { HttpError } from "./errors.js";
import { resolveClaudeBin } from "./runner/claude.js";

export type TeamSize = "small" | "medium" | "large";

/** Drafts an org chart for a business described in plain language. */
export interface OrgDesigner {
  design(description: string, size: TeamSize): Promise<OrgDesign>;
}

const SIZES: Record<TeamSize, string> = {
  small: "3 to 5 agents",
  medium: "5 to 8 agents",
  large: "8 to 12 agents",
};

export const ORG_DESIGN_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["companyName", "mission", "rationale", "agents"],
  properties: {
    companyName: { type: "string" },
    mission: { type: "string" },
    rationale: { type: "string" },
    agents: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "name", "title", "reportsTo", "instructions"],
        properties: {
          key: { type: "string", description: "lowercase handle, e.g. ceo, cmo, head-of-design" },
          name: { type: "string", description: "a human first name" },
          title: { type: "string" },
          reportsTo: { type: ["string", "null"], description: "key of the manager, or null for the top agent" },
          instructions: { type: "string" },
        },
      },
    },
  },
} as const;

export function designPrompt(description: string, size: TeamSize): string {
  return [
    "Design the org chart for a company whose staff are AI agents. Each agent is a Claude Code session that",
    "receives tasks, may delegate sub-tasks to its direct reports, and delivers its work as written comments.",
    "",
    `The business, in the founder's words:\n"""\n${description}\n"""`,
    "",
    "Rules:",
    `- Use ${SIZES[size]}. Exactly one agent is at the top (reportsTo null), usually the CEO.`,
    "- Every other agent reports to another agent by key. No cycles. Prefer at most 3 levels.",
    "- Pick roles this specific business needs most in its first months, not a generic corporate chart.",
    "- Give each agent a distinct human first name.",
    "- instructions: 2 to 4 sentences in the second person. Say what the agent owns, what a good deliverable from",
    "  it looks like, and, for managers, how to split work among their reports.",
    "- companyName: keep the founder's name if they gave one, otherwise suggest a short one.",
    "- mission: one sentence. rationale: 2 or 3 sentences on why this shape fits the business.",
  ].join("\n");
}

/** Checks the shape beyond what JSON Schema can: unique keys, managers that exist, one root and no cycles. */
export function checkTeamGraph(agents: Array<{ key: string; reportsTo: string | null }>, existingIds: string[] = []): string | null {
  const keys = new Set<string>();
  for (const a of agents) {
    if (keys.has(a.key)) return `duplicate key "${a.key}"`;
    keys.add(a.key);
  }
  for (const a of agents) {
    if (a.reportsTo && !keys.has(a.reportsTo) && !existingIds.includes(a.reportsTo)) {
      return `"${a.key}" reports to unknown "${a.reportsTo}"`;
    }
    if (a.reportsTo === a.key) return `"${a.key}" reports to itself`;
  }
  const byKey = new Map(agents.map((a) => [a.key, a]));
  for (const a of agents) {
    const seen = new Set<string>();
    let cursor: string | null = a.key;
    while (cursor && byKey.has(cursor)) {
      if (seen.has(cursor)) return `reporting cycle involving "${a.key}"`;
      seen.add(cursor);
      cursor = byKey.get(cursor)!.reportsTo;
    }
  }
  return null;
}

export function parseDesign(raw: unknown): OrgDesign {
  const parsed = orgDesignSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(502, `the designer returned an unusable org chart: ${parsed.error.issues[0]?.message}`);
  }
  const design = parsed.data;
  const problem = checkTeamGraph(design.agents);
  if (problem) throw new HttpError(502, `the designer returned an unusable org chart: ${problem}`);
  if (design.agents.filter((a) => !a.reportsTo).length !== 1) {
    throw new HttpError(502, "the designer returned an org chart without exactly one top agent");
  }
  return design;
}

export class ClaudeOrgDesigner implements OrgDesigner {
  constructor(
    private readonly opts: { claudeBin: string; home: string; model: string; timeoutMs?: number },
  ) {}

  async design(description: string, size: TeamSize): Promise<OrgDesign> {
    const bin = resolveClaudeBin(this.opts.claudeBin);
    if (!bin) throw new HttpError(503, "Claude Code CLI not found. Run `pnpm doctor`.");
    const cwd = path.join(this.opts.home, "designer");
    fs.mkdirSync(cwd, { recursive: true });
    const args = [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(ORG_DESIGN_JSON_SCHEMA),
      "--strict-mcp-config",
      "--tools",
      "",
      "--max-turns",
      "4",
    ];
    if (this.opts.model) args.push("--model", this.opts.model);

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(bin, args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new HttpError(504, "the org designer took too long"));
      }, this.opts.timeoutMs ?? 180_000);
      child.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
      child.stderr.setEncoding("utf8").on("data", (c: string) => (err = (err + c).slice(-2000)));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new HttpError(503, `could not start Claude Code: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new HttpError(502, `Claude Code exited with code ${code}: ${err.trim() || out.slice(0, 300)}`));
      });
      child.stdin.end(designPrompt(description, size));
    });

    let result: { is_error?: boolean; structured_output?: unknown; result?: string };
    try {
      result = JSON.parse(stdout);
    } catch {
      throw new HttpError(502, "Claude Code returned output that is not JSON");
    }
    if (result.is_error || !result.structured_output) {
      throw new HttpError(502, `the org designer failed: ${result.result ?? "no structured output"}`);
    }
    return parseDesign(result.structured_output);
  }
}
