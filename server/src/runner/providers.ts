import { PROVIDER_LABELS, type Provider, type ProviderStatus } from "@keelboard/shared";
import { resolveClaudeBin } from "./claude.js";
import { type CliCommand, resolveCli, runQuick } from "./cli.js";
import { codexSignedIn } from "./codex.js";
import { geminiSignedIn } from "./gemini.js";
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
}

const firstLine = (s: string) => s.trim().split(/\r?\n/)[0] || null;

/** Checks which provider CLIs are installed and signed in on this machine. */
export function checkProviders(bins: ProviderBins): ProviderStatus[] {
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
  ];
}

/** checkProviders, remembered for a minute: each check starts three CLIs. */
export function cachedProviderCheck(bins: ProviderBins): () => ProviderStatus[] {
  let at = 0;
  let last: ProviderStatus[] = [];
  return () => {
    if (Date.now() - at > 60_000) {
      last = checkProviders(bins);
      at = Date.now();
    }
    return last;
  };
}
