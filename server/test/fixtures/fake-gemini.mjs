#!/usr/bin/env node
// Stands in for Gemini CLI in tests: reads the workspace .gemini/settings.json Keelboard writes, expands its $VAR
// references, starts the real Keelboard MCP server, does a little work and prints stream-json events.
import fs from "node:fs";
import path from "node:path";
import { focusTask, readStdin, startMcp } from "./mcp-client.mjs";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("0.0.0-fake");
  process.exit(0);
}
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const settings = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".gemini", "settings.json"), "utf8"));
const stdin = await readStdin();
const prompt = `${stdin}\n${flag("--prompt") ?? ""}`;
if (process.env.FAKE_RECORD) fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ argv, settings, prompt, cwd: process.cwd() }));
const out = (e) => console.log(JSON.stringify({ ...e, timestamp: new Date().toISOString() }));
out({ type: "init", session_id: "fake", model: flag("--model") ?? "gemini-fake" });
out({ type: "message", role: "user", content: prompt });

if (process.env.FAKE_FAIL) {
  out({ type: "error", severity: "error", message: "quota exceeded" });
  out({ type: "result", status: "error", error: { type: "quota", message: "quota exceeded" } });
  process.exit(1);
}

const server = settings.mcpServers.keelboard;
const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT };
for (const [k, v] of Object.entries(server.env)) env[k] = String(v).replace(/^\$(\w+)$/, (_, name) => process.env[name] ?? "");
const mcp = startMcp(server.command, server.args, env);
await mcp.init();
const task = focusTask(prompt);
let n = 0;
const call = async (tool, parameters) => {
  const tool_id = `t${n++}`;
  out({ type: "tool_use", tool_name: `mcp_keelboard_${tool}`, tool_id, parameters });
  const r = await mcp.tool(tool, parameters);
  out(r.isError ? { type: "tool_result", tool_id, status: "error", error: { type: "tool", message: r.text } } : { type: "tool_result", tool_id, status: "success", output: r.text });
};
await call("whoami", {});
await call("add_comment", { task, body: "Done by Gemini." });
await call("update_task", { task, status: "done" });
mcp.close();
out({ type: "message", role: "assistant", content: "Finished ", delta: true });
out({ type: "message", role: "assistant", content: "the task.", delta: true });
out({
  type: "result",
  status: "success",
  stats: { total_tokens: 2000, input_tokens: 1500, output_tokens: 500, cached: 0, input: 1500, duration_ms: 10, tool_calls: 3, models: {} },
});
