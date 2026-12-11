import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildClaudeArgs, exeFromCmdShim, handleStreamLine, resolveClaudeBin } from "../src/runner/claude.js";
import type { RunContext } from "../src/runner/types.js";

describe("finding the Claude Code CLI", () => {
  it("reads the real executable out of an npm .cmd shim", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-shim-"));
    const exe = path.join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, "");
    const shim = path.join(dir, "claude.cmd");
    fs.writeFileSync(
      shim,
      '@ECHO off\r\nGOTO start\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n',
    );
    expect(exeFromCmdShim(shim)).toBe(exe);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns null for a configured path that does not exist", () => {
    expect(resolveClaudeBin(path.join(os.tmpdir(), "definitely-not-claude.exe"))).toBeNull();
  });
});

describe("Claude Code arguments", () => {
  const ctx = {
    systemPrompt: "You are Ava",
    agent: { model: "" },
  } as unknown as RunContext;

  it("limits the agent to the Keelboard tools and passes the prompt pieces", () => {
    const args = buildClaudeArgs(ctx, "C:\\tmp\\mcp.json", 25);
    expect(args.slice(0, 4)).toEqual(["-p", "--output-format", "stream-json", "--verbose"]);
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe("C:\\tmp\\mcp.json");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__keelboard");
    // Variadic flags must be followed by another flag, never by a positional value.
    expect(args[args.indexOf("--allowedTools") + 2]).toMatch(/^--/);
    expect(args[args.indexOf("--max-turns") + 1]).toBe("25");
    expect(args.at(-1)).toBe("You are Ava");
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--dangerously-skip-permissions");
  });

  it("caps spend at what is left of the budget", () => {
    expect(buildClaudeArgs({ ...ctx, maxBudgetUsd: 1.23456 } as unknown as RunContext, "m.json", 5).slice(-2)).toEqual([
      "--max-budget-usd",
      "1.2346",
    ]);
    expect(buildClaudeArgs({ ...ctx, maxBudgetUsd: null } as unknown as RunContext, "m.json", 5)).not.toContain("--max-budget-usd");
  });

  it("passes a per-agent model", () => {
    const args = buildClaudeArgs({ ...ctx, agent: { model: "sonnet" } } as unknown as RunContext, "m.json", 5);
    expect(args.slice(-2)).toEqual(["--model", "sonnet"]);
  });
});

describe("stream-json parsing", () => {
  it("turns CLI messages into run-log events and captures the result", () => {
    const events: Array<[string, string]> = [];
    const emit = (k: string, t: string) => events.push([k, t]);
    handleStreamLine(JSON.stringify({ type: "system", subtype: "init", model: "claude-x", tools: [1, 2] }), emit);
    handleStreamLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Delegating now." },
            { type: "tool_use", name: "mcp__keelboard__create_subtask", input: { title: "Copy" } },
          ],
        },
      }),
      emit,
    );
    handleStreamLine(
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: [{ type: "text", text: "ok" }] }] } }),
      emit,
    );
    const final = handleStreamLine(
      JSON.stringify({ type: "result", subtype: "success", result: "All done", num_turns: 3, total_cost_usd: 0.0123, is_error: false }),
      emit,
    );
    handleStreamLine("not json", emit);
    expect(events).toEqual([
      ["system", "session started · model claude-x · 2 tools"],
      ["assistant", "Delegating now."],
      ["tool_call", 'create_subtask {"title":"Copy"}'],
      ["tool_result", "ok"],
      ["result", "success · 3 turns · $0.0123"],
      ["stdout", "not json"],
    ]);
    expect(final).toEqual({ result: "All done", costUsd: 0.0123, isError: false, subtype: "success" });
  });

  it("flags an error result", () => {
    const final = handleStreamLine(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }), () => {});
    expect(final?.isError).toBe(true);
  });

  it("recognises a run that hit its budget cap", () => {
    const final = handleStreamLine(
      JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 0.017 }),
      () => {},
    );
    expect(final).toMatchObject({ isError: true, subtype: "error_max_budget_usd", costUsd: 0.017 });
  });

  it("counts input tokens including cache reads and writes", () => {
    const final = handleStreamLine(
      JSON.stringify({
        type: "result",
        subtype: "success",
        total_cost_usd: 0.1,
        usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 45 },
      }),
      () => {},
    );
    expect(final).toMatchObject({ inputTokens: 3210, outputTokens: 45 });
  });
});
