import type { PaidProviderConfig, UnifiedRouterConfig } from "./config.js";

export type MergedProvider = {
  type: "openai-compatible" | "cloudflare-workers-ai" | "anthropic-messages";
  name: string;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  staticModels?: Array<{
    id: string;
    qualityScore?: number;
    free?: boolean;
    contextWindow?: number;
  }>;
  discoverModels?: boolean;
  freeModelPatterns?: string[];
  accountId?: string;
  apiToken?: string;
  // passthrough for any other free-llm-router provider fields
  [key: string]: unknown;
};

const HIGH_BAND: [number, number] = [0.667, 1.0];
const LOW_BAND: [number, number] = [0.0, 0.333];

function scaleInto(score: number | undefined, band: [number, number]): number {
  const s = score ?? 0.5;
  const [low, high] = band;
  const span = high - low;
  return Number((low + s * span).toFixed(4));
}

function paidToMerged(
  p: PaidProviderConfig,
  band: [number, number],
): MergedProvider {
  // Paid providers are static-model-driven by design: every model is declared
  // explicitly in `models`, so we disable endpoint discovery to keep a
  // successful-but-empty /models response from dropping them out of the
  // catalog. (Operator may still opt back in by setting discoverModels:true on
  // the paid config — but PaidProviderConfig has no such field today, so the
  // engine's default is overridden to false here.)
  const type: MergedProvider["type"] =
    p.protocol === "anthropic" ? "anthropic-messages" : "openai-compatible";
  return {
    type,
    name: p.name,
    baseUrl: p.baseUrl,
    apiKey: p.apiKey,
    headers: p.headers,
    timeoutMs: p.timeoutMs,
    discoverModels: false,
    staticModels: p.models.map((m) => ({
      id: m.id,
      qualityScore: scaleInto(m.qualityScore, band),
      free: false,
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
    })),
  };
}

function freeToMerged(
  f: UnifiedRouterConfig["free"] extends (infer T)[] | undefined ? T : never,
): MergedProvider {
  // passthrough; free providers carry their own staticModels/freeModelPatterns.
  return { ...(f as object) } as MergedProvider;
}

export function applyStrategy(config: UnifiedRouterConfig): MergedProvider[] {
  const { strategy, paid = [], free = [] } = config;
  const merged: MergedProvider[] = [];

  switch (strategy) {
    case "paid-first":
      merged.push(...paid.map((p) => paidToMerged(p, HIGH_BAND)));
      merged.push(...free.map(freeToMerged).map((p) => ({ ...p })));
      // free providers: clamp any explicit qualityScore into low band via staticModels rewrite is out of scope (free tier scores already low). Mark band by leaving discovery as-is.
      break;
    case "free-first":
      merged.push(...free.map(freeToMerged));
      merged.push(...paid.map((p) => paidToMerged(p, LOW_BAND)));
      break;
    case "paid-only":
      if (paid.length === 0) {
        throw new Error(
          "strategy 'paid-only' requires at least one paid provider; none configured",
        );
      }
      merged.push(...paid.map((p) => paidToMerged(p, HIGH_BAND)));
      break;
    case "free-only":
      if (free.length === 0) {
        throw new Error(
          "strategy 'free-only' requires at least one free provider; none configured",
        );
      }
      merged.push(...free.map(freeToMerged));
      break;
  }

  return merged;
}
