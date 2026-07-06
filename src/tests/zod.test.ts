import { describe, expect, it } from "vitest";
import { z } from "zod";
import { objectFromZod } from "../zod.js";
import type { ModelRouter, ObjectResponse } from "free-llm-router";

// Minimal ModelRouter stub: captures what object() was called with, returns a
// canned ObjectResponse. Lets us assert the Zod → JSON Schema translation and
// option pass-through without a live provider.
function makeMockRouter(captured: { args?: unknown }, responseObject: unknown): ModelRouter {
  return {
    async object(args: never): Promise<ObjectResponse> {
      captured.args = args;
      return {
        id: "resp-1",
        model: "test-model",
        provider: "test",
        object: responseObject,
        raw: {},
      };
    },
  } as unknown as ModelRouter;
}

describe("objectFromZod", () => {
  it("converts a Zod schema to JSON Schema and forwards to router.object", async () => {
    const captured: { args?: unknown } = {};
    const schema = z.object({
      category: z.string(),
      is_ad: z.boolean(),
      tags: z.array(z.string()),
    });
    const router = makeMockRouter(captured, { category: "AI", is_ad: false, tags: ["x"] });

    const result = await objectFromZod(router, schema, {
      messages: [{ role: "user", content: "summarize" }],
      tier: "high-1",
      maxTokens: 200,
      schemaName: "summary_tool",
    });

    const args = captured.args as {
      schema: Record<string, unknown>;
      messages: unknown;
      tier: string;
      maxTokens: number;
      schemaName: string;
    };
    // Zod schema → JSON Schema shape
    expect(args.schema.type).toBe("object");
    expect(args.schema.properties).toMatchObject({
      category: { type: "string" },
      is_ad: { type: "boolean" },
      tags: { type: "array", items: { type: "string" } },
    });
    // options pass-through
    expect(args.tier).toBe("high-1");
    expect(args.maxTokens).toBe(200);
    expect(args.schemaName).toBe("summary_tool");
    expect(args.messages).toEqual([{ role: "user", content: "summarize" }]);

    // typed return
    expect(result.object).toEqual({ category: "AI", is_ad: false, tags: ["x"] });
    expect(result.id).toBe("resp-1");
  });

  it("omits optional fields when not provided (router uses its defaults)", async () => {
    const captured: { args?: unknown } = {};
    const schema = z.object({ n: z.number() });
    const router = makeMockRouter(captured, { n: 1 });

    await objectFromZod(router, schema, {
      messages: [{ role: "user", content: "x" }],
    });

    const args = captured.args as Record<string, unknown>;
    expect(args.tier).toBeUndefined();
    expect(args.maxTokens).toBeUndefined();
    expect(args.schemaName).toBeUndefined();
    expect(args.schema).toBeDefined();
  });

  it("infers T from the Zod schema so result.object is typed", async () => {
    const schema = z.object({ name: z.string(), count: z.number() });
    const router = makeMockRouter({}, { name: "ok", count: 3 });
    const result = await objectFromZod(router, schema, {
      messages: [{ role: "user", content: "x" }],
    });
    // Compile-time: these property accesses are type-checked against T
    expect(result.object.name).toBe("ok");
    expect(result.object.count).toBe(3);
  });
});
