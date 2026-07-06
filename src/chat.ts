import {
  type ChatMessage,
  type ModelRouter,
  NoAvailableModelError,
} from "free-llm-router";

export interface TierChatResult {
  content: string;
  provider: string;
  model: string;
  /** The tier that actually served the request. */
  tier: string;
}

export interface TierChatOptions {
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

/**
 * Try an ordered list of tiers until one serves the request.
 *
 * free-llm-router assigns each model a single tier derived from the whole
 * discovered catalog, so paid (e.g. MiniMax) and free models can land in
 * *disjoint* tiers with nothing bridging them in a single-tier call. This helper
 * keeps the "paid-first → free fallback" orchestration **inside the package**:
 * request tiers in order (e.g. ["medium-2","low-3"]) and return the first hit.
 *
 * A tier that yields no candidate model (`NoAvailableModelError`) or otherwise
 * throws is treated as a miss and we advance to the next tier. If every tier
 * fails, the last error is rethrown so the caller can degrade.
 */
export async function chatWithTiers(
  router: ModelRouter,
  messages: ChatMessage[],
  tiers: string[],
  opts: TierChatOptions = {},
): Promise<TierChatResult> {
  if (tiers.length === 0) {
    throw new Error("chatWithTiers requires at least one tier");
  }
  let lastErr: unknown;
  for (const tier of tiers) {
    try {
      const res = await router.chat({
        tier: tier as never,
        messages,
        ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
        ...(opts.temperature !== undefined
          ? { temperature: opts.temperature }
          : {}),
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      });
      return {
        content: res.content,
        provider: res.provider,
        model: res.model,
        tier,
      };
    } catch (err) {
      // NoAvailableModelError → this tier had no candidate; advance.
      // Any other provider error → free-llm-router already retried within the
      // tier, so we also advance to the next (fallback) tier rather than fail.
      lastErr = err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new NoAvailableModelError("no tier in the sequence produced a response");
}
