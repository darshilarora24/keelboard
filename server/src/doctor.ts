import fs from "node:fs";
import { loadConfig } from "./config.js";
import { claudeVersion, resolveClaudeBin } from "./runner/claude.js";

const config = loadConfig();
let ok = true;
const check = (pass: boolean, label: string, hint = "") => {
  console.log(`${pass ? "ok  " : "FAIL"}  ${label}${!pass && hint ? `\n      ${hint}` : ""}`);
  if (!pass) ok = false;
};

const [major, minor] = process.versions.node.split(".").map(Number);
check(major > 22 || (major === 22 && minor >= 5), `Node ${process.versions.node}`, "Keelboard needs Node 22.5 or newer.");

const bin = resolveClaudeBin(config.claudeBin);
check(Boolean(bin), `Claude Code CLI: ${bin ?? "not found"}`, "Install Claude Code and sign in, or set KEELBOARD_CLAUDE_BIN.");
if (bin) {
  const v = claudeVersion(bin);
  check(Boolean(v), `claude --version: ${v ?? "failed"}`);
}

try {
  fs.mkdirSync(config.home, { recursive: true });
  fs.accessSync(config.home, fs.constants.W_OK);
  check(true, `data folder: ${config.home}`);
} catch {
  check(false, `data folder: ${config.home}`, "Set KEELBOARD_HOME to a writable folder.");
}

process.exit(ok ? 0 : 1);
