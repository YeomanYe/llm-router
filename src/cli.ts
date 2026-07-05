#!/usr/bin/env node
import { createUnifiedRouterFromFile } from "./router.js";

export interface ParsedArgs {
  command: "chat" | "ping";
  prompt?: string;
  config: string;
  tier: string;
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
  let prompt: string | undefined;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--config") {
      config = rest[++i];
    } else if (a === "--tier") {
      tier = rest[++i];
    } else if (!a?.startsWith("--") && command === "chat") {
      prompt = a;
    }
  }

  if (command === "chat" && !prompt) {
    throw new Error("chat command requires a prompt argument");
  }

  return { command, prompt, config, tier };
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

  const res = await router.chat({
    tier: args.tier as never,
    messages: [{ role: "user", content: args.prompt ?? "" }],
  });
  console.log(res.content);
}

// Only run main when invoked directly, not when imported by tests.
const isDirect = import.meta.url === `file://${process.argv[1]}`;
if (isDirect) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
