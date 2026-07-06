#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chatWithTiers } from "./chat.js";
import { createUnifiedRouterFromFile } from "./router.js";

export interface ParsedArgs {
  command: "chat" | "ping";
  prompt?: string;
  config: string;
  tier: string;
  /**
   * Ordered tier fallback sequence (from `--tiers a,b,c`). When non-empty the
   * chat tries each tier in order until one serves — this is how "paid-first →
   * free fallback" stays inside the package. Empty ⇒ use the single `tier`.
   */
  tiers: string[];
  /** Emit a JSON envelope { content, provider, model, tier } instead of raw content. */
  json: boolean;
  /** Read the full messages array as JSON from stdin instead of a single prompt. */
  stdin: boolean;
  maxTokens?: number;
  temperature?: number;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (command !== "chat" && command !== "ping") {
    throw new Error(
      `unknown command: ${command ?? "(none)"} (expected chat|ping)`,
    );
  }

  let config = "./unified.config.json";
  let tier = "high-1";
  let tiers: string[] = [];
  let prompt: string | undefined;
  let json = false;
  let stdin = false;
  let maxTokens: number | undefined;
  let temperature: number | undefined;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--config") {
      config = rest[++i];
    } else if (a === "--tier") {
      tier = rest[++i];
    } else if (a === "--tiers") {
      tiers = (rest[++i] ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    } else if (a === "--max-tokens") {
      const n = Number(rest[++i]);
      if (Number.isFinite(n)) maxTokens = n;
    } else if (a === "--temperature") {
      const n = Number(rest[++i]);
      if (Number.isFinite(n)) temperature = n;
    } else if (a === "--json") {
      json = true;
    } else if (a === "--stdin") {
      stdin = true;
    } else if (!a?.startsWith("--") && command === "chat") {
      prompt = a;
    }
  }

  // chat needs a source of messages: either a positional prompt or piped stdin.
  if (command === "chat" && !prompt && !stdin) {
    throw new Error("chat command requires a prompt argument (or --stdin)");
  }

  return { command, prompt, config, tier, tiers, json, stdin, maxTokens, temperature };
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Build the messages array from --stdin (full JSON messages) or a single prompt. */
async function resolveMessages(args: ParsedArgs): Promise<ChatMessage[]> {
  if (args.stdin) {
    const raw = (await readStdin()).trim();
    if (!raw) throw new Error("--stdin given but stdin was empty");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error("--stdin payload must be a JSON array of {role, content}");
    }
    return parsed as ChatMessage[];
  }
  return [{ role: "user", content: args.prompt ?? "" }];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const router = await createUnifiedRouterFromFile(args.config);

  if (args.command === "ping") {
    // ping reports what it can without making chat calls: the count of models
    // the router has discovered/declared across all providers.
    const models = await router.listModels();
    console.log(`discovered models: ${models.length}`);
    return;
  }

  const messages = await resolveMessages(args);
  const opts = {
    ...(args.maxTokens !== undefined ? { maxTokens: args.maxTokens } : {}),
    ...(args.temperature !== undefined ? { temperature: args.temperature } : {}),
  };
  // With --tiers, try the ordered sequence (paid-first → free fallback) inside
  // the package; otherwise a single-tier call. Both surface provider/model.
  const res =
    args.tiers.length > 0
      ? await chatWithTiers(router, messages, args.tiers, opts)
      : await (async () => {
          const r = await router.chat({ tier: args.tier as never, messages, ...opts });
          return { content: r.content, provider: r.provider, model: r.model, tier: args.tier };
        })();

  if (args.json) {
    // Surface which provider/model actually served the request so callers can
    // record "写明用了哪个模型". provider/model come from free-llm-router's
    // ChatResponse; tier is the one that actually served.
    console.log(
      JSON.stringify({
        content: res.content,
        provider: res.provider,
        model: res.model,
        tier: res.tier,
      }),
    );
  } else {
    console.log(res.content);
  }
}

// Only run main when invoked directly, not when imported by tests.
// Compare realpaths so invocation via a symlinked bin (npm link / global
// install → `llmr`) still counts as direct: argv[1] is the symlink while
// import.meta.url is the resolved module path; a raw string compare would miss.
function invokedDirectly(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
const isDirect = invokedDirectly();
if (isDirect) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
