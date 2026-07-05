import { readFile } from "node:fs/promises";
import { createRouterFromConfig, type ModelRouter } from "free-llm-router";
import { parseUnifiedConfig, type UnifiedRouterConfig } from "./config.js";
import { applyStrategy, type MergedProvider } from "./strategy.js";

/**
 * Build a free-llm-router RouterConfig from a UnifiedRouterConfig by applying
 * the strategy's qualityScore banding and merging paid + free providers.
 */
function toRouterConfig(config: UnifiedRouterConfig) {
  const merged: MergedProvider[] = applyStrategy(config);
  // free-llm-router's openai-compatible provider defaults discoverModels=true.
  // UnifiedRouterConfig is explicit-first: providers declare their models via
  // staticModels (paid) or passthrough fields, and do not auto-discover unless
  // the operator sets discoverModels:true explicitly. Defaulting to false:
  //   - keeps statically-declared paid models in the catalog (a successful but
  //     empty /models response would otherwise discard them), and
  //   - prevents unintended network calls to free providers that have no
  //     declared models during catalog construction.
  const providers = merged.map((p) =>
    p.discoverModels === undefined ? { ...p, discoverModels: false } : p,
  );
  return {
    ...(config.retry ? { retry: config.retry } : {}),
    ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
    ...(config.cooldownMs ? { cooldownMs: config.cooldownMs } : {}),
    ...(config.catalogTtlMs ? { catalogTtlMs: config.catalogTtlMs } : {}),
    freeOnly: config.strategy === "free-only",
    providers,
  };
}

export function createUnifiedRouter(config: UnifiedRouterConfig): ModelRouter {
  const validated = parseUnifiedConfig(config);
  const routerConfig = toRouterConfig(validated);
  return createRouterFromConfig(routerConfig);
}

export async function createUnifiedRouterFromFile(
  path: string,
): Promise<ModelRouter> {
  const raw = await readFile(path, "utf8");
  const json = JSON.parse(raw);
  return createUnifiedRouter(json);
}
