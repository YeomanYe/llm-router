import { NoAvailableModelError } from "free-llm-router";
import { describe, expect, it } from "vitest";
import { chatWithTiers } from "../chat.js";

// Minimal fake router: maps a tier → result or an error to throw.
function fakeRouter(byTier: Record<string, { provider: string; model: string } | Error>) {
  return {
    // biome-ignore lint/suspicious/noExplicitAny: test double
    async chat(req: any): Promise<any> {
      const hit = byTier[req.tier];
      if (hit instanceof Error) throw hit;
      if (!hit) throw new NoAvailableModelError(`no model at ${req.tier}`);
      return { id: "x", content: "OK", raw: {}, ...hit };
    },
    // biome-ignore lint/suspicious/noExplicitAny: unused in these tests
  } as any;
}

describe("chatWithTiers", () => {
  it("returns the first tier that serves and echoes its tier", async () => {
    const router = fakeRouter({ "medium-2": { provider: "minimax", model: "abab6.5-chat" } });
    const res = await chatWithTiers(router, [{ role: "user", content: "hi" }], [
      "medium-1",
      "medium-2",
      "medium-3",
    ]);
    expect(res.provider).toBe("minimax");
    expect(res.model).toBe("abab6.5-chat");
    expect(res.tier).toBe("medium-2");
    expect(res.content).toBe("OK");
  });

  it("advances past NoAvailableModelError tiers to a later free tier", async () => {
    const router = fakeRouter({ "medium-3": { provider: "openrouter", model: "some/model:free" } });
    const res = await chatWithTiers(router, [{ role: "user", content: "hi" }], [
      "medium-1",
      "medium-2",
      "medium-3",
    ]);
    expect(res.provider).toBe("openrouter");
    expect(res.tier).toBe("medium-3");
  });

  it("advances past a throwing tier (e.g. paid provider error) to the next", async () => {
    const router = fakeRouter({
      "medium-1": new Error("minimax 500"),
      "medium-2": { provider: "openrouter", model: "free/x:free" },
    });
    const res = await chatWithTiers(router, [{ role: "user", content: "hi" }], [
      "medium-1",
      "medium-2",
    ]);
    expect(res.provider).toBe("openrouter");
  });

  it("rethrows the last error when every tier fails", async () => {
    const router = fakeRouter({});
    await expect(
      chatWithTiers(router, [{ role: "user", content: "hi" }], ["medium-1", "medium-2"]),
    ).rejects.toThrow(/no model/);
  });

  it("throws when no tiers are provided", async () => {
    const router = fakeRouter({});
    await expect(
      chatWithTiers(router, [{ role: "user", content: "hi" }], []),
    ).rejects.toThrow(/at least one tier/);
  });
});
