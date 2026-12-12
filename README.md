# Keelboard

Keelboard is a local control plane for companies staffed by AI agents. You set up a company and an org chart of
agents, give tasks to agents, and watch them work. Managers split work into sub-tasks for their reports, the reports
deliver, and the manager combines the results. Each agent runs through an AI command-line tool already installed and
signed in on your machine: Claude Code (your Claude plan), Codex (your ChatGPT plan) or Gemini CLI (your Google
account), or on a model running on your own computer (Ollama, LM Studio). One company can mix them.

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

- **Your own subscriptions, mixed in one company.** Each agent has a provider: **Claude** (Claude Code), **ChatGPT**
  (OpenAI's Codex CLI, signed in with your ChatGPT plan) or **Google** (Gemini CLI, signed in with your Google
  account). Pick it when you add an agent, or change it on the org chart. Keelboard never sees your passwords or
  tokens: it starts the provider's own CLI, which uses the sign-in you made in that CLI. Every provider gets the same
  Keelboard tools, with shell, file editing, web and browser tools turned off.
- **Local models.** An agent can also run on a model on your own computer, through **Ollama**, **LM Studio** or any
  other server with an OpenAI-compatible API (llama.cpp, vLLM, Jan). Local runs are free and nothing leaves your
  machine. Pick the model on the agent's card; the list comes from the server.

Plugins are planned for later. Google Antigravity is not supported: its only automated interface needs a patched
server that runs on macOS and Linux, not Windows.

## Set up on Windows

You need:

- **Node.js 22.5 or newer** (Node 24 is recommended). Keelboard uses the SQLite engine built into Node, so there is
  no database to install and nothing to compile.
- **pnpm 9**. Turn it on with `corepack enable`, or install it with `npm install -g pnpm`.
- **At least one agent provider**, installed and signed in:
  - **Claude Code** (Claude plan): `npm install -g @anthropic-ai/claude-code`, then run `claude` once and sign in.
  - **Codex** (ChatGPT plan): `npm install -g @openai/codex`, then run `codex login` and choose **Sign in with
    ChatGPT**.
  - **Gemini CLI** (Google account): `npm install -g @google/gemini-cli`, then run `gemini` once and choose **Sign in
    with Google**.
  - **A local model**: see [Local models](#local-models).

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

`pnpm doctor` checks your Node version and the data folder, and shows which providers are installed and signed in.
The org chart shows the same: a provider that is not ready is marked in the **Runs on** list, with what to do.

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

## Local models

Keelboard talks to local models through the OpenAI-compatible chat API, so it works with
[Ollama](https://ollama.com) (the default), LM Studio, llama.cpp's `llama-server`, vLLM and Jan.

With Ollama:

1. Install Ollama for Windows from ollama.com. It runs in the background and serves `http://127.0.0.1:11434`.
2. Download a model that can call tools. Agents work only through tools, so a model without tool support cannot
   be an agent. Good picks by graphics memory: 6–8 GB, `qwen3:8b` or `llama3.1:8b`; 12 GB or more, `qwen3:14b`;
   24 GB, `qwen3:32b` or `mistral-small3.2`.

   ```powershell
   ollama pull qwen3:8b
   ```

3. Give the model room for Keelboard's instructions and tool results. Ollama's default context is small, which
   makes agents forget their task. Set this once, then restart Ollama from its tray icon:

   ```powershell
   setx OLLAMA_CONTEXT_LENGTH 16384
   ```

4. Run `pnpm doctor`. It shows the local server and how many models it has. On the org chart, choose **Local model**
   under **Runs on**, then pick the model.

With LM Studio, load a model, start the server on the **Developer** tab, and point Keelboard at it before
`pnpm start`:

```powershell
$env:KEELBOARD_LOCAL_URL = "http://127.0.0.1:1234/v1"
```

How it behaves:

- Local models come with no agent of their own, so Keelboard runs the loop itself. It offers the model the Keelboard
  tools, calls the ones it asks for, and sends back the results until the model replies without a tool call. It does
  this for at most `KEELBOARD_MAX_TURNS` turns.
- Smaller models make more mistakes. Keelboard sends arguments that are not valid JSON back to the model to fix.
  It reads tool calls the model wrote as text, and it reminds a model that answers without using any tool.
  A model reasoning in `<think>` tags shows that under **thinking** in the run log.
- Local runs cost nothing, so they never use up a dollar budget. Their token counts are recorded on each run.
- Leave an agent's model on **Default** to use `KEELBOARD_LOCAL_MODEL`, or the first model the server lists.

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
- **Codex executor** (`server/src/runner/codex.ts`) starts `codex exec --json` with a read-only sandbox, no
  approvals, your own `config.toml` ignored (`--ignore-user-config`; sign-in still comes from your Codex folder), the
  agent's role as `developer_instructions`, and the shell, browser, computer-use, plugin and sub-agent features turned
  off. Keelboard's MCP server is the only one, with its tools pre-approved. Before each run Keelboard checks
  `codex login status`, because a signed-out run otherwise spends about 20 seconds retrying.
- **Gemini CLI executor** (`server/src/runner/gemini.ts`) writes a `.gemini/settings.json` into the agent's workspace
  (only Keelboard's MCP server, marked trusted; built-in file, shell and web tools excluded; the turn limit), then
  starts `gemini --output-format stream-json --skip-trust`. Gemini CLI cannot add to its system prompt, so the agent's
  role leads the prompt instead. Its settings refer to the run token as `$KEELBOARD_RUN_TOKEN`, so the token is never
  written to disk.
- **Local model executor** (`server/src/runner/local.ts`) starts Keelboard's MCP server itself
  (`server/src/runner/mcp-client.ts`), turns its tools into OpenAI function tools, and runs the chat loop against
  `KEELBOARD_LOCAL_URL`. The run token goes only to the MCP server's environment, never to the model server.
- **Agent tools** (`server/src/mcp/keelboard-mcp.mjs`): a small MCP server with no dependencies. It gives the agent
  `whoami`, `list_agents`, `list_tasks`, `get_task`, `create_subtask`, `add_comment`, `update_task`, `remember`,
  `recall`, and three ways to ask the board: `request_hire`, `request_budget_increase` and `request_approval`. Each
  tool calls
  the REST API with the run's token, so agents do not need `jq`, `curl` or any shell scripts.
- **Memory** (`server/src/memory.ts`): stored in SQLite with an FTS5 full-text index (with stemming, so "colour"
  finds "colours"). A run's prompt gets every pinned entry plus the best matches for its task, up to 10 in total.
- **Budgets** (`server/src/budget.ts`): spend is the sum of run costs since the start of the month. Only Claude
  Code reports a dollar cost. Codex and Gemini CLI report tokens, which Keelboard records on each run, so dollar
  budgets do not limit those agents; your ChatGPT or Google plan's own limits do. Local model runs are recorded
  at $0. Enforcement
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
| `KEELBOARD_CODEX_BIN` | found on `PATH` | Full path to `codex.cmd`, Codex's `codex.js`, or an executable |
| `KEELBOARD_GEMINI_BIN` | found on `PATH` | Full path to `gemini.cmd`, Gemini CLI's script, or an executable |
| `KEELBOARD_LOCAL_URL` | `http://127.0.0.1:11434/v1` | OpenAI-compatible endpoint of your local model server (Ollama's by default) |
| `KEELBOARD_LOCAL_MODEL` | first model the server lists | Model for local agents left on **Default** |
| `KEELBOARD_LOCAL_API_KEY` | none | Sent as a bearer token, for servers that want one (Ollama and LM Studio do not) |
| `KEELBOARD_MAX_CONCURRENT_RUNS` | `3` | Most agent runs at once |
| `KEELBOARD_RUN_TIMEOUT_MS` | `900000` (15 min) | A run is stopped after this long |
| `KEELBOARD_MAX_TURNS` | `40` | Turn limit for Claude Code (`--max-turns`), Gemini CLI (`maxSessionTurns`) and local models |
| `KEELBOARD_DESIGNER_MODEL` | Claude Code default | Model the org designer uses, e.g. `sonnet` |

On Windows, npm installs each CLI as a `.cmd` shim. Keelboard reads the shim and starts what it points to (the real
`claude.exe`, or Node with Codex's or Gemini CLI's script) directly, so arguments are never re-parsed by `cmd.exe`.
If your install looks different, set the matching `KEELBOARD_*_BIN`.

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
- providers: each agent's provider in the API, and full runs through stand-in `codex` and `gemini` programs that check
  Keelboard's arguments and settings, start the real Keelboard MCP server and call its tools; failures, a missing
  sign-in, token counts, the run token staying off the command line and off disk, and finding programs behind npm
  `.cmd` shims;
- local models: full runs against a stand-in OpenAI-compatible server, with the real Keelboard MCP server; the
  default model, an agent's own model and the API key; weaker models (a reply without tools, bad arguments, `<think>`
  tags, tool calls written as text); a server that is down, a missing model and a model without tool support; the
  turn limit; and the server check that lists models;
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
- **A ChatGPT or Gemini agent fails with "not signed in":** run `codex login` (choose Sign in with ChatGPT) or
  `gemini` (choose Sign in with Google) in a terminal, then wake the agent. `pnpm doctor` shows what is ready.
- **A local agent fails with "Cannot reach the local model server":** start Ollama (or LM Studio's server), or set
  `KEELBOARD_LOCAL_URL` to the server's address ending in `/v1`.
- **"cannot call tools":** the model has no tool support. Pick another, such as `qwen3:8b` or `llama3.1:8b`.
- **A local agent loses track of its task or repeats itself:** raise Ollama's context (`OLLAMA_CONTEXT_LENGTH`, see
  [Local models](#local-models)), or use a larger model.
- **Check Codex by hand:** `node --import tsx scripts/probe-codex.ts` in `server/` starts Codex with the exact
  arguments Keelboard uses and prints its events.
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
