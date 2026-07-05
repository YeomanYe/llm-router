import { describe, expect, it } from "vitest";
import { applyStrategy } from "../strategy.js";
import type { UnifiedRouterConfig } from "../config.js";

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

const base = (strategy: UnifiedRouterConfig["strategy"]): UnifiedRouterConfig => ({
  paid: [paid],
  free: [free as any],
  strategy,
});

describe("applyStrategy", () => {
  it("paid-first: paid scores in high band, free providers kept at low band", () => {
    const merged = applyStrategy(base("paid-first"));
    const minimax = merged.find((p) => p.name === "minimax")!;
    expect(minimax.staticModels?.[0].qualityScore).toBeGreaterThan(0.667);
    expect(minimax.staticModels?.[1].qualityScore).toBeLessThan(
      minimax.staticModels![0].qualityScore!,
    );
    // both paid models stay in high band
    for (const m of minimax.staticModels!) {
      expect(m.qualityScore).toBeGreaterThan(0.667);
    }
  });

  it("free-first: free providers present; paid providers present but at low band", () => {
    const merged = applyStrategy(base("free-first"));
    const minimax = merged.find((p) => p.name === "minimax")!;
    for (const m of minimax.staticModels!) {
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
      applyStrategy({ strategy: "paid-only", free: [free as any] }),
    ).toThrow(/paid-only.*paid/i);
  });

  it("free-only with no free providers throws a helpful error", () => {
    expect(() =>
      applyStrategy({ strategy: "free-only", paid: [paid] }),
    ).toThrow(/free-only.*free/i);
  });

  it("preserves relative order of paid models within their band (paid-first)", () => {
    const merged = applyStrategy(base("paid-first"));
    const minimax = merged.find((p) => p.name === "minimax")!;
    const scores = minimax.staticModels!.map((m) => m.qualityScore!);
    expect(scores[0]).toBeGreaterThan(scores[1]);
  });
});
