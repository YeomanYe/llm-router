import { readFile } from "node:fs/promises";
import { createRouterFromConfig, type ModelRouter } from "free-llm-router";
import { parseUnifiedConfig, type UnifiedRouterConfig } from "./config.js";
import { applyStrategy, type MergedProvider } from "./strategy.js";

/**
 * Build a free-llm-router RouterConfig from a UnifiedRouterConfig by applying
 * the strategy's qualityScore banding and merging paid + free providers.
 *
 * `discoverModels` is intentionally NOT touched here. Paid providers set
 * `discoverModels:false` themselves in `paidToMerged` (their models are
 * statically declared and must survive an empty /models response). Free
 * passthrough providers are passed through untouched so the engine's default
 * discovery (`true`) supplies their catalog — free-only/free-first configs
 * would otherwise get an empty catalog and throw NoAvailableModelError.
 */
function toRouterConfig(config: UnifiedRouterConfig) {
  const providers: MergedProvider[] = applyStrategy(config);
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
