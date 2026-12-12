import fs from "node:fs";
import { loadConfig } from "./config.js";
import { checkProviders } from "./runner/providers.js";

const config = loadConfig();
let ok = true;
const line = (state: "ok  " | "FAIL" | "--  ", label: string, hint = "") =>
  console.log(`${state}  ${label}${hint ? `\n      ${hint}` : ""}`);
const check = (pass: boolean, label: string, hint = "") => {
  line(pass ? "ok  " : "FAIL", label, pass ? "" : hint);
  if (!pass) ok = false;
};

const [major, minor] = process.versions.node.split(".").map(Number);
check(major > 22 || (major === 22 && minor >= 5), `Node ${process.versions.node}`, "Keelboard needs Node 22.5 or newer.");

try {
  fs.mkdirSync(config.home, { recursive: true });
  fs.accessSync(config.home, fs.constants.W_OK);
  check(true, `data folder: ${config.home}`);
} catch {
  check(false, `data folder: ${config.home}`, "Set KEELBOARD_HOME to a writable folder.");
}

console.log("\nAgent providers (each agent picks one; you need at least one ready):");
const providers = await checkProviders(config);
for (const p of providers) {
  const ready = p.installed && p.signedIn !== false;
  const missing = p.id === "local" ? (p.models ? "server running, no models" : "no server running") : "not installed";
  const state = !p.installed ? missing : p.signedIn === false ? "installed, not signed in" : `ready${p.version ? ` (${p.version})` : ""}`;
  line(ready ? "ok  " : "--  ", `${p.label}: ${state}`, ready ? "" : (p.hint ?? ""));
}
if (!providers.some((p) => p.installed && p.signedIn !== false)) {
  ok = false;
  console.log("FAIL  no agent provider is ready, so agents cannot run.");
}

process.exit(ok ? 0 : 1);
