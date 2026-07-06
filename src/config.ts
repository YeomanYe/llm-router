import { z } from "zod";

export type Strategy = "paid-first" | "free-first" | "paid-only" | "free-only";

const strategySchema = z.enum([
  "paid-first",
  "free-first",
  "paid-only",
  "free-only",
]);

const modelEntrySchema = z.object({
  id: z.string(),
  qualityScore: z.number().min(0).max(1).optional(),
  contextWindow: z.number().int().positive().optional(),
});

export interface ModelEntry extends z.infer<typeof modelEntrySchema> {}

const paidProviderSchema = z.object({
  name: z.string(),
  baseUrl: z.string().url(),
  apiKey: z.string(),
  models: z.array(modelEntrySchema).min(1),
  headers: z.record(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
  protocol: z.enum(["openai", "anthropic"]).optional(),
});

export interface PaidProviderConfig
  extends z.infer<typeof paidProviderSchema> {}

// free-llm-router provider discriminated union — keep loose & passthrough so we
// don't have to mirror its schema field-for-field. Validation of the union
// itself happens inside free-llm-router's createRouterFromConfig.
const freeProviderSchema = z.object({ type: z.string() }).passthrough();

export type FreeProviderConfig = {
  type: "openai-compatible" | "cloudflare-workers-ai";
  [key: string]: unknown;
};

const configSchema = z.object({
  paid: z.array(paidProviderSchema).optional(),
  free: z.array(freeProviderSchema).optional(),
  strategy: strategySchema,
  retry: z
    .object({
      maxRetries: z.number().int().min(0).optional(),
      baseDelayMs: z.number().int().min(0).optional(),
    })
    .optional(),
  timeoutMs: z.number().int().positive().optional(),
  cooldownMs: z.number().int().positive().optional(),
  catalogTtlMs: z.number().int().min(0).optional(),
  /**
   * 限制候选模型池到这些 tier(free-llm-router 的 9 档)。
   * 不配时默认全部 9 档都可选。配了之后,只有 tier 落在这些档位里的模型才会被选中。
   * 例:["high-1","high-2","high-3","medium-1","medium-2","medium-3"] 排除 low-* 模型。
   */
  fallbackTiers: z
    .array(
      z.enum([
        "high-1", "high-2", "high-3",
        "medium-1", "medium-2", "medium-3",
        "low-1", "low-2", "low-3",
      ])
    )
    .optional(),
});

export interface UnifiedRouterConfig extends z.infer<typeof configSchema> {}

export function parseUnifiedConfig(input: unknown): UnifiedRouterConfig {
  return configSchema.parse(input);
}
