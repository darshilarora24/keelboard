import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { loadConfig } from "./config.js";
import { createKeelboard } from "./keelboard.js";
import { ClaudeOrgDesigner } from "./designer.js";
import { ClaudeCliExecutor } from "./runner/claude.js";
import { CodexCliExecutor } from "./runner/codex.js";
import { GeminiCliExecutor } from "./runner/gemini.js";
import { LocalModelExecutor } from "./runner/local.js";
import { cachedProviderCheck, ProviderRouter } from "./runner/providers.js";

const config = loadConfig();
const dev = process.argv.includes("--dev");
const uiRoot = fileURLToPath(new URL("../../ui", import.meta.url));

const kb = createKeelboard({
  home: config.home,
  executor: new ProviderRouter({
    claude: new ClaudeCliExecutor({ claudeBin: config.claudeBin, maxTurns: config.maxTurns }),
    codex: new CodexCliExecutor({ codexBin: config.codexBin }),
    gemini: new GeminiCliExecutor({ geminiBin: config.geminiBin, maxTurns: config.maxTurns }),
    local: new LocalModelExecutor({ baseUrl: config.localUrl, apiKey: config.localApiKey, model: config.localModel, maxTurns: config.maxTurns }),
  }),
  providers: cachedProviderCheck(config),
  designer: new ClaudeOrgDesigner({ claudeBin: config.claudeBin, home: config.home, model: config.designerModel }),
  maxConcurrentRuns: config.maxConcurrentRuns,
  runTimeoutMs: config.runTimeoutMs,
  trustLocalBoard: true,
});

const loopback = ["127.0.0.1", "localhost", "::1"].includes(config.host);
if (!loopback) {
  console.error(
    `Refusing to listen on ${config.host}: this version has no board login, so it only listens on loopback.`,
  );
  process.exit(1);
}

if (dev) {
  const { createServer } = await import("vite");
  const vite = await createServer({ root: uiRoot, server: { middlewareMode: true }, appType: "spa" });
  kb.app.use(vite.middlewares);
} else {
  const dist = path.join(uiRoot, "dist");
  if (fs.existsSync(path.join(dist, "index.html"))) {
    kb.app.use(express.static(dist));
    kb.app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
  } else {
    kb.app.get("/", (_req, res) => {
      res.type("text").send("The UI is not built. Run `pnpm build`, or use `pnpm dev`.");
    });
  }
}

const server = kb.app.listen(config.port, config.host, () => {
  const url = `http://${config.host === "::1" ? "[::1]" : config.host}:${config.port}`;
  kb.setApiUrl(url);
  kb.orchestrator.start();
  console.log(`Keelboard is running at ${url}`);
  console.log(`  data:   ${config.home}`);
  console.log("  Run `pnpm doctor` to see which agent providers (Claude, ChatGPT, Gemini, local models) are ready.");
});
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${config.port} is in use. Set KEELBOARD_PORT to another port.`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("Stopping agent runs and closing the database…");
  server.close();
  server.closeAllConnections();
  await kb.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
