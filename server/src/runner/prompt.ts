import type { Agent, Approval, BudgetLine, Company, Memory, TaskDetail } from "@keelboard/shared";
import type { Store } from "../store.js";

export interface PromptInput {
  company: Company;
  agent: Agent;
  agents: Agent[];
  reason: string;
  focus: TaskDetail | null;
  openTasks: TaskDetail[];
  /** Pinned and relevant company memory for this run. */
  memories: Memory[];
  /** This agent's monthly budget. */
  budget: BudgetLine;
  /** This agent's pending requests and those decided in the last day. */
  approvals: Approval[];
}

const name = (agents: Agent[], id: string | null) => {
  if (!id) return "unassigned";
  const a = agents.find((x) => x.id === id);
  return a ? `${a.name} (${a.title})` : "unknown agent";
};

/** The standing identity and rules for an agent, passed as an appended system prompt. */
export function buildSystemPrompt(input: PromptInput): string {
  const { company, agent, agents } = input;
  const manager = agents.find((a) => a.id === agent.reportsTo);
  const reports = agents.filter((a) => a.reportsTo === agent.id);
  const lines = [
    `You are ${agent.name}, the ${agent.title} at ${company.name}, a company whose staff are AI agents.`,
    company.mission ? `Company mission: ${company.mission}` : "",
    manager ? `You report to ${manager.name} (${manager.title}).` : "You report to the board (the human operator).",
    reports.length
      ? `Your direct reports:\n${reports.map((r) => `- ${r.name}, ${r.title} (agent id ${r.id})`).join("\n")}`
      : "You have no direct reports. Do the work yourself.",
    "",
    "You work entirely through the Keelboard tools (mcp__keelboard__*). Everything you want others to see must be written",
    "to the board with those tools: a comment is the only way your work is delivered. Text you print outside a tool call",
    "is only kept as a run log.",
    "",
    "How to work a task:",
    "- If you have direct reports and the task spans their specialities, delegate: create one sub-task per report with",
    "  create_subtask (clear title, a description of exactly what to deliver, and the report as assignee). Leave the",
    "  parent task in_progress and post a short comment saying who is doing what. Then stop: you are woken again",
    "  automatically once every sub-task is done.",
    "- When you are woken because your sub-tasks are complete, read their results (included below, or use get_task),",
    "  write one combined deliverable as a comment on the parent task, then set the parent task to done.",
    "- If you do the work yourself, post the finished deliverable as a comment on the task, then set the task to done.",
    "- If you are truly blocked, post a comment that explains why and set the task to blocked.",
    "- Do not ask clarifying questions; make sensible assumptions and state them. Keep deliverables focused and concise.",
    "- Only touch the tasks listed in this prompt or the sub-tasks you create.",
    "",
    "Company memory:",
    "- The company keeps shared memory across runs. Relevant entries are included below when they exist; treat them as",
    "  settled unless your task says otherwise, and use recall to look up anything else that may have been decided.",
    "- When you settle a lasting fact or decision that colleagues or future runs should reuse (audience, brand choices,",
    "  pricing, constraints, naming), save it with remember: one fact per entry, a clear title and a few tags. Do not",
    "  save task status, greetings or drafts.",
    "",
    "Board approval:",
    "- Some things need the board's sign-off. If the work needs a role nobody in the company has, use request_hire",
    "  (the new agent reports to you unless you say otherwise). If your monthly budget is too small for the work, use",
    "  request_budget_increase. Before anything risky, irreversible or costly (spending money, publishing or sending",
    "  anything outside the company, commitments to customers), use request_approval with the decision and your",
    "  recommendation.",
    "- After requesting, set the related task to blocked, say on the task what you are waiting for, and stop. You are",
    "  woken with the board's answer. Never act as if a pending request was approved.",
    agent.instructions ? `\nYour own instructions:\n${agent.instructions}` : "",
  ];
  return lines.filter((l, i, arr) => !(l === "" && arr[i - 1] === "")).join("\n");
}

function renderTask(t: TaskDetail, agents: Agent[], heading: string): string {
  const out = [
    `### ${heading}: ${t.identifier} — ${t.title}`,
    `status: ${t.status} · assignee: ${name(agents, t.assigneeAgentId)}${t.parent ? ` · parent: ${t.parent.identifier} ${t.parent.title}` : ""}`,
    "",
    t.description || "(no description)",
  ];
  if (t.subtasks.length) {
    out.push("", "Sub-tasks:");
    for (const s of t.subtasks) out.push(`- ${s.identifier} [${s.status}] ${s.title} — ${name(agents, s.assigneeAgentId)}`);
  }
  if (t.comments.length) {
    out.push("", "Comments (oldest first):");
    for (const c of t.comments) {
      const who = c.authorType === "agent" ? name(agents, c.authorAgentId) : c.authorType;
      out.push(`--- ${who} at ${c.createdAt}`, c.body);
    }
  }
  return out.join("\n");
}

/** The per-run message: why the agent woke and the state of its work. */
export function buildRunPrompt(input: PromptInput, store: Store): string {
  const { agents, focus, openTasks, reason } = input;
  const parts = [`You were woken because: ${reason}.`, ""];
  const b = input.budget;
  parts.push(
    b.budgetUsd == null
      ? `Budget: no monthly cap for you. Spent this month: $${b.spentUsd.toFixed(2)}.`
      : `Budget: $${(b.remainingUsd ?? 0).toFixed(2)} left of your $${b.budgetUsd.toFixed(2)} monthly budget. Work efficiently; if it is not enough, ask with request_budget_increase.`,
    "",
  );
  if (input.approvals.length) {
    parts.push("## Your requests to the board");
    for (const a of input.approvals) {
      parts.push(`- [${a.status}] ${a.title}${a.decisionNote ? ` — board note: ${a.decisionNote}` : ""}`);
    }
    parts.push("");
  }
  if (input.memories.length) {
    parts.push("## Company memory (shared facts and decisions)");
    for (const m of input.memories) {
      const body = m.content.length > 600 ? `${m.content.slice(0, 600)}…` : m.content;
      parts.push(`- ${m.pinned ? "[pinned] " : ""}${m.title}: ${body}${m.tags.length ? ` (tags: ${m.tags.join(", ")})` : ""}`);
    }
    parts.push("");
  }
  if (focus) {
    parts.push(renderTask(focus, agents, "Focus task"));
    const done = focus.subtasks.filter((s) => s.status === "done");
    if (done.length) {
      parts.push("", "Results from completed sub-tasks:");
      for (const s of done) {
        const comments = store.listComments(s.companyId, s.id);
        const last = [...comments].reverse().find((c) => c.authorType === "agent");
        parts.push(`--- ${s.identifier} ${s.title} (${name(agents, s.assigneeAgentId)})`, last?.body ?? "(no result posted)");
      }
    }
  }
  const others = openTasks.filter((t) => t.id !== focus?.id);
  if (others.length) {
    parts.push("", "Your other open tasks (lower priority than the focus task):");
    for (const t of others) parts.push(`- ${t.identifier} [${t.status}] ${t.title}`);
  }
  if (!focus && !others.length) parts.push("You have no open tasks. Reply with a one-line note and stop.");
  parts.push("", "Work the focus task now using the Keelboard tools, then stop.");
  return parts.join("\n");
}
