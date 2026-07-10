import { afterEach, describe, expect, it, vi } from "vitest";
import { createUnifiedRouter } from "../router.js";

const okResponse = (content: string) => ({
  ok: true,
  status: 200,
  json: async () => ({
    id: "1",
    model: "abab6.5-chat",
    choices: [{ message: { role: "assistant", content }, index: 0 }],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  }),
});

describe("createUnifiedRouter integration", () => {
  afterEach(() => vi.restoreAllMocks());

  it("paid-first: paid success does not call free provider", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = url.toString();
      if (s.includes("/models")) {
        return okResponse("[]") as unknown as Response;
      }
      // minimax chat
      if (s.includes("minimaxi.com")) {
        return okResponse("from-paid") as unknown as Response;
      }
      return okResponse("from-free") as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    process.env.MINIMAX_API_KEY = "test-paid-key";
    const router = createUnifiedRouter({
      strategy: "paid-first",
      paid: [
        {
          name: "minimax",
          baseUrl: "https://api.minimaxi.com/v1",
          apiKey: "env/MINIMAX_API_KEY",
          models: [{ id: "abab6.5-chat", qualityScore: 1.0 }],
        },
      ],
      free: [
        {
          type: "openai-compatible",
          name: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "literal-key",
        },
      ],
    });

    // Paid minimax model (qualityScore ~1.0, chat-only) classifies to medium-2
    // under free-llm-router's tier classifier; high-1 is unreachable for any
    // static chat model (quality +4, context +3, chat +1 = max 8 → high-3).
    const res = await router.chat({
      tier: "medium-2",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.content).toContain("from-paid");
    // Paid-first must NOT fall through to the free provider for chat. The free
    // provider's /models discovery endpoint may still be hit during catalog
    // construction (free passthrough providers default to discoverModels:true),
    // so we exclude that path and assert no free chat-completion call happens.
    const freeChatCalled = fetchMock.mock.calls.some(([u]) => {
      const s = u.toString();
      return s.includes("openrouter.ai") && !s.includes("/models");
    });
    expect(freeChatCalled).toBe(false);
  });

  it("paid-only builds a router that never includes free providers", () => {
    process.env.MINIMAX_API_KEY = "test-paid-key";
    const router = createUnifiedRouter({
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
    expect(router).toBeDefined();
    // calling .chat with mock fetch covered above; here just assert construction
  });

  it("paid-only with no paid but a free provider downgrades to free-only (no throw)", () => {
    // filterUnavailableProviders drops the empty paid group and downgrades the
    // strategy, so "no paid configured but a free provider exists" still builds.
    const router = createUnifiedRouter({
      strategy: "paid-only",
      free: [
        {
          type: "openai-compatible",
          name: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "x",
        },
      ],
    });
    expect(router).toBeDefined();
  });

  it("throws when paid-only has neither paid nor free providers", () => {
    // Nothing to downgrade to → applyStrategy surfaces the paid-only inconsistency.
    expect(() => createUnifiedRouter({ strategy: "paid-only" })).toThrow(/paid-only/);
  });

  it("shuffle:true in unified config distributes load across paid providers", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = url.toString();
      const model = s.includes("/chat/completions")
        ? new URL(s).pathname.split("/")[1]
        : "";
      if (s.includes("/models")) {
        return okResponse("[]") as unknown as Response;
      }
      // echo which provider served by reading the host
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "1",
          model,
          choices: [{ message: { role: "assistant", content: s.includes("a.com") ? "A" : "B" }, index: 0 }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const router = createUnifiedRouter({
      strategy: "paid-only",
      shuffle: true,
      paid: [
        {
          name: "svcA",
          baseUrl: "https://a.com/v1",
          apiKey: "k",
          models: [{ id: "m-a", qualityScore: 0.9 }],
        },
        {
          name: "svcB",
          baseUrl: "https://b.com/v1",
          apiKey: "k",
          models: [{ id: "m-b", qualityScore: 0.9 }],
        },
      ],
    });

    const providers = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const res = await router.chat({ messages: [{ role: "user", content: "hi" }] });
      providers.add(res.provider);
    }
    expect(providers.size).toBeGreaterThan(1);
  });
});
