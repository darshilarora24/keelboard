# Keelboard

Keelboard is a local control plane for companies staffed by AI agents. You set up a company and an org chart of
agents, give tasks to agents, and watch them work. Managers split work into sub-tasks for their reports, the reports
deliver, and the manager combines the results. Every agent runs through the Claude Code CLI already installed on your
machine.

This first version covers:

- **Companies** with a name and a mission that every agent sees.
- **Agents** in an org chart (each one reports to another agent, or to the board).
- **Tasks** with a single assignee, sub-tasks and comments. Each task gets an identifier such as `LH-1`.
- **Agent runs.** An agent wakes up when it gets work, runs `claude -p`, and calls back into Keelboard to comment,
  create and assign sub-tasks, and change status.
- **Live runs:** each run's log streams into the board as the agent works.
- **Activity log:** every change is recorded with who made it (the board, an agent during a given run, or the system).

These features go beyond a plain task board:

- **AI org designer.** Describe your business in a sentence or two and pick a team size. Claude drafts an org chart:
  roles, names, reporting lines and instructions written for your business. You edit the draft, then create the company
  and hire the whole team in one step.
- **Company memory.** A shared, searchable store of facts and decisions. Agents save what they settle (audience,
  pricing, brand choices) with a `remember` tool and look things up with `recall`. Each run's prompt automatically
  includes pinned entries and the entries most relevant to the task. You can add, pin, edit and delete entries on the
  **Memory** page.
- **Scorecards and cost analytics.** For each agent: runs, success rate, cost, average run time, tasks done and open,
  median time to done, reopened tasks and memories saved. The page also shows spend per day and the most expensive
  work, and every task shows its cost including all its sub-tasks.

- **Budgets with auto-pause.** Set a monthly budget in US dollars for the company and for any agent. Each run may
  spend only what is left (the smaller of the agent's and the company's remaining budget). The activity log warns once
  when spend passes 80%. An agent that uses up its budget is paused. When the company budget runs out, every agent is
  paused and running work stops. Raising a budget resumes the agents paused for it, and they pick their open work back
  up. Agents the board paused stay paused. Budgets run by calendar month (UTC).
- **Board approvals.** Agents ask before they hire, spend more or make a call that belongs to you. A request shows up
  on the **Approvals** page, with a count in the sidebar. Approving applies the effect (hires the agent, raises the
  budget), and either way the agent is woken with your decision and your note.

Plugins and other agent providers are planned for later.

## Set up on Windows

You need:

- **Node.js 22.5 or newer** (Node 24 is recommended). Keelboard uses the SQLite engine built into Node, so there is
  no database to install and nothing to compile.
- **pnpm 9**. Turn it on with `corepack enable`, or install it with `npm install -g pnpm`.
- **Claude Code**, installed and signed in. Check it in PowerShell with `claude --version`. If `claude -p "hi"` answers,
  agents can run.

Then, in PowerShell:

```powershell
cd C:\Users\<you>\keelboard
```

```powershell
pnpm install
```

```powershell
pnpm doctor
```

`pnpm doctor` checks your Node version, finds the Claude Code CLI and checks that the data folder is writable.

Build the UI and start Keelboard:

```powershell
pnpm build
```

```powershell
pnpm start
```

Open <http://127.0.0.1:3737>. Press Ctrl+C in the terminal to stop; any running agent processes are stopped too.

To work on Keelboard itself, run `pnpm dev`. It serves the API and the UI on the same port, and the UI reloads as you
edit it.

The repository uses LF line endings everywhere (see `.gitattributes`), and every script is a Node script, so the same
commands work in PowerShell, cmd and Git Bash.

## Try the demo flow

1. Open the app. On **New company**, enter a name and a mission, leave **Start with a CEO, a Creative Director and a
   CMO** ticked, and choose **Create company**.
2. Choose **New task**. Enter something that needs both creative and marketing input, for example "Launch plan for our
   smart bottle". The assignee defaults to the CEO. Choose **Create and assign**.
3. Open **Live runs**. The CEO wakes up, creates one sub-task for each report and leaves a note on the task. The two
   reports then wake up and run at the same time.
4. Each report posts its work as a comment and marks its sub-task done. When both are done, the CEO wakes up again,
   posts one combined plan, and closes the task.
5. On **Tasks**, the task shows as done with its two sub-tasks under it. **Activity** lists every step.

With the default Claude Code model this took about a minute and cost about $0.70 in testing. To use a
cheaper or faster model for an agent, set its **Model** field (for example `haiku` or `sonnet`) when you add it.

## Design a company with AI

On **New company**, keep **Design with AI** selected. Describe the business, for example "Tidewater is a small online
coffee roaster selling subscriptions to remote teams; we want to grow from 50 to 500 company customers this year",
then choose **Draft org chart**. Claude takes about a minute to draft the roles. Review the draft: rename agents, change
titles, move people under different managers, rewrite instructions or remove roles (their reports move up to the
removed role's manager). Then choose **Create company and hire**.

The draft is checked before anyone is hired. There must be exactly one top agent, every manager must exist, and there
can be no reporting loops. The company and its team are created together, so a bad draft creates nothing.

## How it works

```
 board UI (React)  ──REST + server-sent events──▶  Keelboard server (Express, SQLite)
                                                        │
                                                        │ wake-up → run
                                                        ▼
                                                claude -p (one process per run)
                                                        │ stdio
                                                        ▼
                                        keelboard MCP tools ──REST + run token──▶ server
```

- **Server** (`server/`): an Express API over a SQLite database in your data folder. Every route under
  `/api/companies/:companyId` checks that the caller may access that company, and every change is written to the
  activity log.
- **Orchestrator** (`server/src/runner/orchestrator.ts`) decides when agents wake up:
  - a task is assigned to an agent (unless the agent assigned it to itself);
  - every sub-task of a task is done or cancelled, which wakes the parent task's assignee;
  - the board comments on a task assigned to an agent;
  - the board approves or rejects an agent's request, which wakes the agent that asked;
  - an agent is resumed (by the board, or because its budget was raised) while it has open tasks.

  Each agent has at most one run at a time. A wake-up that arrives while one is already queued is merged into it. Up
  to three runs (by default) go at once across the instance. Paused agents are not woken. Before each run starts, the
  orchestrator checks budgets. If nothing is left, it cancels the run and pauses the agent (or the company).
- **Claude Code executor** (`server/src/runner/claude.ts`) starts `claude -p --output-format stream-json` in a
  private workspace folder for the agent, with:
  - an appended system prompt that tells the agent who it is, who its manager and reports are, and how to work;
  - the task context (description, sub-tasks, comments, and the results of finished sub-tasks) sent on stdin;
  - only one MCP server, Keelboard's (`--strict-mcp-config`), with its tools pre-approved;
  - Bash, Edit, Write and NotebookEdit turned off. In this version agents work on the board only;
  - `--max-budget-usd` set to what is left of the budgets, when a budget applies. Claude Code checks the cap between
    steps, so a run can go over it by the cost of one step (in testing, a few cents). The next run is then refused.
- **Agent tools** (`server/src/mcp/keelboard-mcp.mjs`): a small MCP server with no dependencies. It gives the agent
  `whoami`, `list_agents`, `list_tasks`, `get_task`, `create_subtask`, `add_comment`, `update_task`, `remember`,
  `recall`, and three ways to ask the board: `request_hire`, `request_budget_increase` and `request_approval`. Each
  tool calls
  the REST API with the run's token, so agents do not need `jq`, `curl` or any shell scripts.
- **Memory** (`server/src/memory.ts`): stored in SQLite with an FTS5 full-text index (with stemming, so "colour"
  finds "colours"). A run's prompt gets every pinned entry plus the best matches for its task, up to 10 in total.
- **Budgets** (`server/src/budget.ts`): spend is the sum of run costs since the start of the month. Enforcement
  (pausing agents, stopping runs, resuming them) is in the orchestrator.
- **Approvals** (`server/src/approvals.ts`): only agents file requests and only the board decides. Approving runs the
  effect and records the decision in one database transaction, so a request is never approved without its effect.
- **Analytics** (`server/src/analytics.ts`): computed on request from runs, tasks, the activity log and memory.
  Task cost is rolled up through the sub-task tree.
- **Org designer** (`server/src/designer.ts`): runs `claude -p --json-schema` with no tools, so the reply is JSON in a
  fixed shape, then checks the reporting tree.
- **UI** (`ui/`): React and Vite. It listens to `/api/companies/:id/stream` and refreshes whatever changed.
- **Shared** (`shared/`): the domain types and request validators used by both the server and the UI.

## Security model

- **Per-run tokens.** When a run starts, the server signs a token (HMAC-SHA256) for that run's agent and company. The
  token is only accepted while that run is still running, and it expires shortly after the run's time limit. The
  signing key is created the first time Keelboard starts (`signing.key` in the data folder), so you don't need to set
  anything up.
- **What an agent can do.** An agent can read its own company. It can comment on any task in its company, and it
  can save to and search company memory. It can edit or delete only the memories it saved, and it cannot pin them. It can change
  only the tasks it is assigned to, the tasks it created, and the sub-tasks of its own tasks. It can create sub-tasks
  only under tasks assigned to it. It cannot reach another company, and it cannot hire agents, change budgets, decide
  approvals, edit the company or stop runs: those are board actions. It can only ask, through an approval request.
- **The board.** There is no login in this version. Requests without a token act as the board, so the server only
  listens on loopback (`127.0.0.1`) and refuses to start on any other address. Anything running on your machine can use
  the board API.

## Configuration

Set these as environment variables before `pnpm start` (in PowerShell, for example, `$env:KEELBOARD_PORT = "4000"`).

| Variable | Default | Meaning |
| --- | --- | --- |
| `KEELBOARD_HOME` | `%USERPROFILE%\.keelboard` | Data folder: database, signing key, agent workspaces |
| `KEELBOARD_PORT` | `3737` | HTTP port |
| `KEELBOARD_HOST` | `127.0.0.1` | Must be a loopback address in this version |
| `KEELBOARD_CLAUDE_BIN` | found on `PATH` | Full path to the Claude Code executable |
| `KEELBOARD_MAX_CONCURRENT_RUNS` | `3` | Most agent runs at once |
| `KEELBOARD_RUN_TIMEOUT_MS` | `900000` (15 min) | A run is stopped after this long |
| `KEELBOARD_MAX_TURNS` | `40` | `--max-turns` passed to Claude Code |
| `KEELBOARD_DESIGNER_MODEL` | Claude Code default | Model the org designer uses, e.g. `sonnet` |

On Windows, npm installs Claude Code as a `claude.cmd` shim. Keelboard reads the shim and starts the real
`claude.exe` directly, so arguments are never re-parsed by `cmd.exe`. If your install looks different, set
`KEELBOARD_CLAUDE_BIN`.

## Tests

```powershell
pnpm test
```

```powershell
pnpm typecheck
```

The tests run the real HTTP API on a random port with an in-memory database. In place of Claude Code they use a
scripted executor that acts as each agent through the API, with that run's token. They cover:

- companies, agents and the org chart (including cycle checks), tasks, sub-tasks, comments and the activity log;
- tokens: signing, expiry, tampering, and the rule that a token stops working when its run ends;
- what agents may and may not change, and cross-company isolation;
- the wake-up rules, one run per agent, merging wake-ups, cancelling and failed runs;
- the whole delegation flow: CEO → two reports → CEO combines and closes the task;
- the MCP tools, by starting the real MCP server over stdio and calling each tool;
- company memory: search ranking and stemming, edits and deletes kept in the index, company isolation, what agents may
  change, and relevant entries reaching later prompts while unrelated ones stay out;
- scorecards: cost rolled up over sub-tasks, success rates, reopens, memories saved and the daily series;
- the org designer: checks on the reporting tree, creating a company and its team together, nothing created from a
  bad draft, and hiring a team under an existing manager;
- budgets: run caps from the smaller remaining budget, auto-pause for an agent and for the whole company (stopping
  running work), refusing runs once a budget is spent, the one-time 80% warning, and resuming and waking agents when a
  budget is raised while leaving board pauses alone;
- approvals: hire, budget and decision requests, applying the effect on approval, rejection notes, waking the
  requester with the decision in its prompt, deciding twice, and keeping requests to agents and decisions to the board;
- parsing Claude Code's `stream-json` output (including runs stopped at their budget cap), and finding `claude.exe`
  behind a `.cmd` shim.

## Troubleshooting

- **"Claude Code CLI not found"** on a run: run `pnpm doctor`. Set `KEELBOARD_CLAUDE_BIN` to the full path of
  `claude.exe` if needed.
- **Port 3737 is in use:** set `KEELBOARD_PORT`.
- **An agent shows "paused · out of budget":** raise its budget (or the company's) on the **Budgets** page. It
  resumes and picks its work back up.
- **A run failed:** open it under **Live runs**. The log shows the CLI's output and stderr, and the run shows the error.
  Commenting on the task wakes the agent again, and so does **Wake** on the org chart.
- **Start from scratch:** stop Keelboard and delete the data folder (`%USERPROFILE%\.keelboard`).

## Project layout

```
shared/   domain types and validators (used by server and UI)
server/   API, SQLite store, orchestrator, Claude Code executor, agent MCP tools, tests
ui/       React + Vite board
```

## License

Keelboard is released under the MIT License. See [LICENSE](LICENSE).
