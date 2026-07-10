import { describe, expect, it } from "vitest";
import { parseUnifiedConfig } from "../config.js";

describe("parseUnifiedConfig", () => {
  const validPaid = {
    name: "minimax",
    baseUrl: "https://api.minimaxi.com/v1",
    apiKey: "env/MINIMAX_API_KEY",
    models: [{ id: "abab6.5-chat", qualityScore: 0.9 }],
  };
  const validFree = {
    type: "openai-compatible",
    name: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "env/OPEN_ROUTER_API_KEY",
  };

  it("accepts a full valid config", () => {
    const cfg = parseUnifiedConfig({
      paid: [validPaid],
      free: [validFree],
      strategy: "paid-first",
    });
    expect(cfg.strategy).toBe("paid-first");
    expect(cfg.paid?.[0].name).toBe("minimax");
    expect(cfg.free?.[0].type).toBe("openai-compatible");
  });

  it("rejects an unknown strategy", () => {
    expect(() => parseUnifiedConfig({ strategy: "balanced" })).toThrow();
  });

  it("rejects a baseUrl that is not a URL", () => {
    expect(() =>
      parseUnifiedConfig({
        strategy: "paid-only",
        paid: [{ ...validPaid, baseUrl: "not-a-url" }],
      }),
    ).toThrow();
  });

  it("accepts cloudflare free provider", () => {
    const cfg = parseUnifiedConfig({
      strategy: "free-only",
      free: [
        {
          type: "cloudflare-workers-ai",
          apiToken: "env/CLOUDFLARE_WORKER_AI_TOKEN",
          staticModels: [{ id: "@cf/meta/llama-3-8b-instruct" }],
        },
      ],
    });
    expect(cfg.free?.[0].type).toBe("cloudflare-workers-ai");
  });

  it("treats paid/free as optional but strategy as required", () => {
    expect(() => parseUnifiedConfig({})).toThrow();
    expect(parseUnifiedConfig({ strategy: "free-only" }).strategy).toBe(
      "free-only",
    );
  });

  it("accepts the shuffle router-level flag", () => {
    const cfg = parseUnifiedConfig({
      strategy: "paid-only",
      paid: [validPaid],
      shuffle: true,
    });
    expect(cfg.shuffle).toBe(true);
  });
});
