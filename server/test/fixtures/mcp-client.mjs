// Minimal MCP stdio client used by the fake CLIs in this folder.
import { spawn } from "node:child_process";
import readline from "node:readline";

export function startMcp(command, args, env) {
  const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
  });
  let next = 1;
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return {
    async init() {
      await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } });
      return (await call("tools/list")).result.tools.map((t) => t.name);
    },
    async tool(name, args) {
      const res = await call("tools/call", { name, arguments: args });
      return { isError: Boolean(res.result.isError), text: res.result.content[0].text };
    },
    close: () => child.kill(),
  };
}

export async function readStdin() {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

/** The focus task identifier from a Keelboard run prompt, e.g. "AR-1". */
export const focusTask = (prompt) => /### Focus task: ([A-Z0-9]+-\d+)/.exec(prompt)?.[1];
