import { readFile } from "node:fs/promises";
import { createRouterFromConfig, type ModelRouter } from "free-llm-router";
import { parseUnifiedConfig, type UnifiedRouterConfig } from "./config.js";
import { applyStrategy, type MergedProvider } from "./strategy.js";

/**
 * 过滤掉 apiKey 引用了缺失环境变量的 provider。
 * free-llm-router 的 env/NAME 解析对缺失变量会抛错(导致整个 router 构造失败);
 * 这里在构造前移除这类 provider,让"没配 OpenRouter key 就只用 minimax"这种
 * 可选 fallback 场景能正常工作。过滤后若 strategy 的主组空了,自动降级 strategy。
 */
function filterUnavailableProviders(config: UnifiedRouterConfig): UnifiedRouterConfig {
  const isAvailable = (p: { apiKey?: string }): boolean => {
    const key = p.apiKey;
    if (!key || !key.startsWith("env/")) return true;
    const name = key.slice("env/".length);
    const resolved = process.env[name];
    return typeof resolved === "string" && resolved.length > 0;
  };
  const paid = (config.paid ?? []).filter(isAvailable);
  // free providers are zod-passthrough objects; narrow to the shape isAvailable reads.
  const free = (config.free ?? []).filter((p) => isAvailable(p as { apiKey?: string }));
  let strategy = config.strategy;
  if (paid.length === 0 && (strategy === "paid-first" || strategy === "paid-only")) {
    strategy = free.length > 0 ? "free-only" : strategy;
  }
  if (free.length === 0 && (strategy === "free-first" || strategy === "free-only")) {
    strategy = paid.length > 0 ? "paid-only" : strategy;
  }
  return { ...config, paid, free, strategy };
}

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
    ...(config.shuffle !== undefined ? { shuffle: config.shuffle } : {}),
    ...(config.fallbackTiers ? { fallback: { tiers: config.fallbackTiers } } : {}),
    // paid-first/free-first/free-only 都过滤 discovered 的非免费模型;
    // 只有 paid-only 不需要过滤(全是 static paid 模型,没有 discovered 模型)。
    freeOnly: config.strategy !== "paid-only",
    providers,
  };
}

export function createUnifiedRouter(config: UnifiedRouterConfig): ModelRouter {
  const validated = parseUnifiedConfig(config);
  const filtered = filterUnavailableProviders(validated);
  const routerConfig = toRouterConfig(filtered);
  return createRouterFromConfig(routerConfig);
}

export async function createUnifiedRouterFromFile(
  path: string,
): Promise<ModelRouter> {
  const raw = await readFile(path, "utf8");
  const json = JSON.parse(raw);
  return createUnifiedRouter(json);
}
