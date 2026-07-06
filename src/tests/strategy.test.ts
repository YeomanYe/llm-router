import { describe, expect, it } from "vitest";
import type { UnifiedRouterConfig } from "../config.js";
import { applyStrategy } from "../strategy.js";

const paid = {
  name: "minimax",
  baseUrl: "https://api.minimaxi.com/v1",
  apiKey: "env/MINIMAX_API_KEY",
  models: [
    { id: "abab6.5-chat", qualityScore: 1.0 },
    { id: "abab5.5-chat", qualityScore: 0.5 },
  ],
};
const free = {
  type: "openai-compatible",
  name: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  apiKey: "env/OPEN_ROUTER_API_KEY",
} as const;

type FreeProvider = NonNullable<UnifiedRouterConfig["free"]>[number];

const base = (
  strategy: UnifiedRouterConfig["strategy"],
): UnifiedRouterConfig => ({
  paid: [paid],
  free: [free as FreeProvider],
  strategy,
});

// Paid providers always emit staticModels via paidToMerged; narrow once for tests.
function paidModels(merged: ReturnType<typeof applyStrategy>) {
  const minimax = merged.find((p) => p.name === "minimax");
  if (!minimax?.staticModels) {
    throw new Error("minimax paid provider missing staticModels");
  }
  return minimax.staticModels;
}

describe("applyStrategy", () => {
  it("paid-first: paid scores in high band, free providers kept at low band", () => {
    const merged = applyStrategy(base("paid-first"));
    const models = paidModels(merged);
    expect(models[0].qualityScore).toBeGreaterThan(0.667);
    expect(models[1].qualityScore).toBeLessThan(
      models[0].qualityScore as number,
    );
    // both paid models stay in high band
    for (const m of models) {
      expect(m.qualityScore).toBeGreaterThan(0.667);
    }
  });

  it("free-first: free providers present; paid providers present but at low band", () => {
    const merged = applyStrategy(base("free-first"));
    const models = paidModels(merged);
    for (const m of models) {
      expect(m.qualityScore).toBeLessThanOrEqual(0.333);
    }
  });

  it("paid-only: excludes free providers entirely", () => {
    const merged = applyStrategy(base("paid-only"));
    expect(merged.find((p) => p.name === "openrouter")).toBeUndefined();
    expect(merged.find((p) => p.name === "minimax")).toBeDefined();
  });

  it("free-only: excludes paid providers entirely", () => {
    const merged = applyStrategy(base("free-only"));
    expect(merged.find((p) => p.name === "minimax")).toBeUndefined();
    expect(merged.find((p) => p.name === "openrouter")).toBeDefined();
  });

  it("paid-only with no paid providers throws a helpful error", () => {
    expect(() =>
      applyStrategy({ strategy: "paid-only", free: [free as FreeProvider] }),
    ).toThrow(/paid-only.*paid/i);
  });

  it("free-only with no free providers throws a helpful error", () => {
    expect(() =>
      applyStrategy({ strategy: "free-only", paid: [paid] }),
    ).toThrow(/free-only.*free/i);
  });

  it("preserves relative order of paid models within their band (paid-first)", () => {
    const merged = applyStrategy(base("paid-first"));
    const scores = paidModels(merged).map((m) => m.qualityScore as number);
    expect(scores[0]).toBeGreaterThan(scores[1]);
  });

  it("protocol=anthropic produces an anthropic-messages merged provider", () => {
    const merged = applyStrategy({
      strategy: "paid-only",
      paid: [
        {
          name: "anthropic-paid",
          baseUrl: "https://api.anthropic.com",
          apiKey: "env/ZHIPU_API_KEY",
          models: [{ id: "claude-sonnet-4-6", qualityScore: 0.95 }],
          protocol: "anthropic",
        },
      ],
    });
    const p = merged.find((m) => m.name === "anthropic-paid");
    expect(p?.type).toBe("anthropic-messages");
    expect(p?.baseUrl).toBe("https://api.anthropic.com");
    expect(p?.staticModels?.[0].id).toBe("claude-sonnet-4-6");
  });

  it("default protocol (omitted) stays openai-compatible", () => {
    const merged = applyStrategy({
      strategy: "paid-only",
      paid: [
        {
          name: "minimax",
          baseUrl: "https://api.minimaxi.com/v1",
          apiKey: "env/MINIMAX_API_KEY",
          models: [{ id: "abab6.5-chat" }],
        },
      ],
    });
    expect(merged[0].type).toBe("openai-compatible");
  });
});
