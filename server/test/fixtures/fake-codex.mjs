#!/usr/bin/env node
// Stands in for the Codex CLI in tests: checks Keelboard's arguments, starts the real Keelboard MCP server the way
// Codex would (forwarding only the env vars named in env_vars), does a little work and prints `codex exec --json`
// events.
import fs from "node:fs";
import { focusTask, readStdin, startMcp } from "./mcp-client.mjs";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("codex-cli 0.0.0-fake");
  process.exit(0);
}
if (argv[0] === "login" && argv[1] === "status") {
  console.log(process.env.FAKE_SIGNED_OUT ? "Not logged in" : "Logged in using ChatGPT");
  process.exit(process.env.FAKE_SIGNED_OUT ? 1 : 0);
}

const config = {};
const disabled = [];
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === "-c") {
    const kv = argv[++i];
    const eq = kv.indexOf("=");
    config[kv.slice(0, eq)] = JSON.parse(kv.slice(eq + 1)); // the values Keelboard sends are JSON, which is TOML here
  } else if (argv[i] === "--disable") disabled.push(argv[++i]);
}
const prompt = await readStdin();
if (process.env.FAKE_RECORD) fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ argv, config, disabled, prompt, cwd: process.cwd() }));
const out = (e) => console.log(JSON.stringify(e));
out({ type: "thread.started", thread_id: "fake" });
out({ type: "turn.started" });

if (process.env.FAKE_FAIL) {
  out({ type: "error", message: "Reconnecting... 1/5" });
  out({ type: "turn.failed", error: { message: "usage limit reached" } });
  process.exit(1);
}

const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT };
for (const name of config["mcp_servers.keelboard.env_vars"]) env[name] = process.env[name];
const mcp = startMcp(config["mcp_servers.keelboard.command"], config["mcp_servers.keelboard.args"], env);
await mcp.init();
const task = focusTask(prompt);
let n = 0;
const call = async (tool, args) => {
  const id = `item_${n++}`;
  out({ type: "item.started", item: { id, type: "mcp_tool_call", server: "keelboard", tool, arguments: args, status: "in_progress" } });
  const r = await mcp.tool(tool, args);
  out({
    type: "item.completed",
    item: r.isError
      ? { id, type: "mcp_tool_call", server: "keelboard", tool, arguments: args, status: "failed", error: { message: r.text } }
      : { id, type: "mcp_tool_call", server: "keelboard", tool, arguments: args, status: "completed", result: { content: [{ type: "text", text: r.text }] } },
  });
};
await call("whoami", {});
await call("add_comment", { task, body: "Done by Codex." });
await call("update_task", { task, status: "done" });
mcp.close();
out({ type: "item.completed", item: { id: `item_${n++}`, type: "agent_message", text: "Finished the task." } });
out({ type: "turn.completed", usage: { input_tokens: 1200, cached_input_tokens: 200, output_tokens: 300 } });
