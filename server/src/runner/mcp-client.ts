import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const MCP_SCRIPT = fileURLToPath(new URL("../mcp/keelboard-mcp.mjs", import.meta.url));

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  isError: boolean;
  text: string;
}

interface Pending {
  resolve: (msg: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * A stdio client for the Keelboard MCP server, for providers that have no MCP support of their own
 * (local models): Keelboard runs the agent loop and calls the tools on the model's behalf.
 */
export class McpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private next = 1;
  private exited: Error | null = null;
  private stderr = "";

  constructor(opts: { env: NodeJS.ProcessEnv; cwd: string; script?: string }) {
    this.child = spawn(process.execPath, [opts.script ?? MCP_SCRIPT], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stderr.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-2000);
    });
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg);
    });
    const fail = (err: Error) => {
      this.exited = err;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
    };
    this.child.on("error", (err) => fail(new Error(`could not start the Keelboard tools: ${err.message}`)));
    this.child.on("exit", (code) =>
      fail(new Error(`the Keelboard tools stopped (exit code ${code})${this.stderr.trim() ? `: ${this.stderr.trim().split(/\r?\n/).at(-1)}` : ""}`)),
    );
  }

  private request(method: string, params: object, timeoutMs: number): Promise<any> {
    if (this.exited) return Promise.reject(this.exited);
    return new Promise((resolve, reject) => {
      const id = this.next++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async listTools(): Promise<McpTool[]> {
    await this.request(
      "initialize",
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "keelboard-local", version: "1" } },
      15_000,
    );
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const res = await this.request("tools/list", {}, 15_000);
    return res.result?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 120_000): Promise<McpToolResult> {
    const res = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    if (res.error) return { isError: true, text: String(res.error.message ?? "tool call failed") };
    const text = (res.result?.content ?? [])
      .filter((c: any) => c?.type === "text")
      .map((c: any) => String(c.text))
      .join("\n");
    return { isError: Boolean(res.result?.isError), text };
  }

  close(): void {
    if (this.child.exitCode === null && !this.child.killed) this.child.kill();
  }
}
