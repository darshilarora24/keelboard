import { PROVIDER_LABELS, type Provider, type ProviderStatus } from "@keelboard/shared";
import { resolveClaudeBin } from "./claude.js";
import { type CliCommand, resolveCli, runQuick } from "./cli.js";
import { codexSignedIn } from "./codex.js";
import { geminiSignedIn } from "./gemini.js";
import { listLocalModels, localServerName } from "./local.js";
import type { RunContext, RunExecutor, RunHooks, RunOutcome } from "./types.js";

/** Sends each run to the executor for its agent's provider. */
export class ProviderRouter implements RunExecutor {
  readonly name = "providers";

  constructor(private readonly executors: Record<Provider, RunExecutor>) {}

  execute(ctx: RunContext, hooks: RunHooks): Promise<RunOutcome> {
    const executor = this.executors[ctx.agent.provider] ?? this.executors.claude;
    return executor.execute(ctx, hooks);
  }
}

export interface ProviderBins {
  claudeBin: string;
  codexBin: string;
  geminiBin: string;
  localUrl: string;
  localApiKey: string;
  localModel: string;
}

const firstLine = (s: string) => s.trim().split(/\r?\n/)[0] || null;

/** Whether a local model server answers at the configured URL, and which models it has. */
export async function checkLocalModels(bins: Pick<ProviderBins, "localUrl" | "localApiKey" | "localModel">): Promise<ProviderStatus> {
  const [listed, name] = await Promise.all([listLocalModels(bins.localUrl, bins.localApiKey), localServerName(bins.localUrl)]);
  const base = { id: "local" as const, label: PROVIDER_LABELS.local, signedIn: null };
  if (!listed.ok) {
    return {
      ...base,
      installed: false,
      version: null,
      hint: `No local model server at ${bins.localUrl}. Install Ollama (ollama.com) and run \`ollama pull qwen3:8b\`, or start LM Studio's server and set KEELBOARD_LOCAL_URL.`,
    };
  }
  const missing = bins.localModel && !listed.models.includes(bins.localModel);
  return {
    ...base,
    installed: listed.models.length > 0,
    version: `${name ?? "OpenAI-compatible server"} · ${listed.models.length} model${listed.models.length === 1 ? "" : "s"}`,
    models: listed.models,
    hint: !listed.models.length
      ? "The local model server has no models yet. Install one with tool support, e.g. `ollama pull qwen3:8b`."
      : missing
        ? `KEELBOARD_LOCAL_MODEL is ${bins.localModel}, which the server does not list.`
        : null,
  };
}

/** Checks which provider CLIs are installed and signed in on this machine, and whether a local model server is running. */
export async function checkProviders(bins: ProviderBins): Promise<ProviderStatus[]> {
  const version = (cli: CliCommand | null) => {
    if (!cli) return null;
    const r = runQuick(cli, ["--version"]);
    return r.status === 0 ? firstLine(r.stdout) : null;
  };
  const claudePath = resolveClaudeBin(bins.claudeBin);
  const claude: CliCommand | null = claudePath ? { command: claudePath, prefixArgs: [] } : null;
  const codex = resolveCli("codex", bins.codexBin);
  const gemini = resolveCli("gemini", bins.geminiBin);
  const codexIn = codex ? codexSignedIn(codex) : null;
  const geminiIn = gemini ? geminiSignedIn() : null;
  const local = await checkLocalModels(bins);
  return [
    {
      id: "claude",
      label: PROVIDER_LABELS.claude,
      installed: Boolean(claude),
      version: version(claude),
      // Claude Code has no quick sign-in check; a signed-out run fails with a clear message.
      signedIn: null,
      hint: claude ? null : "Install Claude Code (npm install -g @anthropic-ai/claude-code), then run `claude` once to sign in.",
    },
    {
      id: "codex",
      label: PROVIDER_LABELS.codex,
      installed: Boolean(codex),
      version: version(codex),
      signedIn: codexIn,
      hint: !codex
        ? "Install Codex (npm install -g @openai/codex), then run `codex login` and choose Sign in with ChatGPT."
        : codexIn
          ? null
          : "Run `codex login` in a terminal and choose Sign in with ChatGPT.",
    },
    {
      id: "gemini",
      label: PROVIDER_LABELS.gemini,
      installed: Boolean(gemini),
      version: version(gemini),
      signedIn: geminiIn,
      hint: !gemini
        ? "Install Gemini CLI (npm install -g @google/gemini-cli), then run `gemini` once and choose Sign in with Google."
        : geminiIn
          ? null
          : "Run `gemini` in a terminal once and choose Sign in with Google.",
    },
    local,
  ];
}

/** checkProviders, remembered for 30 seconds: each check starts three CLIs. */
export function cachedProviderCheck(bins: ProviderBins): () => Promise<ProviderStatus[]> {
  let at = 0;
  let last: Promise<ProviderStatus[]> | null = null;
  return () => {
    if (!last || Date.now() - at > 30_000) {
      at = Date.now();
      last = checkProviders(bins);
      last.catch(() => {
        last = null;
      });
    }
    return last;
  };
}
