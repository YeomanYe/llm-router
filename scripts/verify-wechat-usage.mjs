// Task 8: Verification that the new llm-router capabilities cover
// wechat-monitor's LLM usage patterns.
//
// wechat-monitor historically issued two shapes of LLM call:
//   1. Structured output (JSON matching a schema) — served today by
//      router.object(), backed by Anthropic tool_use or OpenAI tool_calls.
//   2. Plain chat completion (free text) — served by router.chat().
//
// This script drives createUnifiedRouter in `paid-only` mode with two paid
// providers wired via the Task-7 `protocol` field:
//   - an Anthropic-protocol provider (claude-sonnet-4-6)  -> /v1/messages
//   - an OpenAI-protocol provider  (gpt-4o)              -> /chat/completions
//
// globalThis.fetch is mocked so no real network is touched. The mock inspects
// the request URL + body to decide which canned response to return.
//
// Run: node scripts/verify-wechat-usage.mjs
// Expected: 7 checks pass, exit 0.

import assert from "node:assert";
import { applyStrategy, createUnifiedRouter } from "../dist/index.js";

// ---------------------------------------------------------------------------
// Tiny test harness — keeps this script dependency-free.
// ---------------------------------------------------------------------------
const results = [];
function deepEqual(a, b) {
  // JSON round-trip compares structural equality for our plain-data schemas.
  return JSON.stringify(a) === JSON.stringify(b);
}
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message ? err.message : String(err)}`);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------------------
// fetch mock: route by URL path.
//   /v1/messages        -> Anthropic (tool_use when `tools` present, else text)
//   /chat/completions   -> OpenAI    (tool_calls when `tools` present, else text)
// ---------------------------------------------------------------------------
let lastAnthropicBody = null;
let lastOpenAiBody = null;

function jsonResponse(status, obj) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => obj,
    text: async () => JSON.stringify(obj),
  };
}

globalThis.fetch = async (url, init = {}) => {
  const urlString = typeof url === "string" ? url : url.toString();
  const body = init.body ? JSON.parse(init.body) : {};

  // Anthropic Messages API
  if (urlString.includes("/v1/messages")) {
    lastAnthropicBody = body;
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    if (hasTools) {
      // Structured-output path: respond with a tool_use block.
      return jsonResponse(200, {
        id: "msg_mock_structured",
        model: body.model,
        content: [
          {
            type: "tool_use",
            name: body.tools[0].name,
            input: { category: "urgent", summary: "User asks for a refund." },
          },
        ],
        usage: { input_tokens: 42, output_tokens: 18 },
      });
    }
    // Plain-chat path: respond with a text block.
    return jsonResponse(200, {
      id: "msg_mock_text",
      model: body.model,
      content: [{ type: "text", text: "Hello from mocked Anthropic." }],
      usage: { input_tokens: 10, output_tokens: 7 },
    });
  }

  // OpenAI-compatible Chat Completions
  if (urlString.includes("/chat/completions")) {
    lastOpenAiBody = body;
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    if (hasTools) {
      const args = JSON.stringify({
        category: "urgent",
        summary: "User asks for a refund.",
      });
      return jsonResponse(200, {
        id: "chatcmpl_mock_structured",
        model: body.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_mock",
                  type: "function",
                  function: { name: body.tools[0].function.name, arguments: args },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 16, total_tokens: 56 },
      });
    }
    return jsonResponse(200, {
      id: "chatcmpl_mock_text",
      model: body.model,
      choices: [
        {
          message: { role: "assistant", content: "Hello from mocked OpenAI." },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 9, completion_tokens: 6, total_tokens: 15 },
    });
  }

  // Anything else (e.g. /models discovery) — empty 200 so listModels no-ops.
  return jsonResponse(200, { data: [] });
};

// ---------------------------------------------------------------------------
// Build the router: paid-only, Anthropic + OpenAI via `protocol` field.
// ---------------------------------------------------------------------------
const router = createUnifiedRouter({
  strategy: "paid-only",
  paid: [
    {
      name: "anthropic-paid",
      baseUrl: "https://api.anthropic.com",
      apiKey: "test-anthropic-key",
      models: [{ id: "claude-sonnet-4-6", qualityScore: 0.95 }],
      protocol: "anthropic",
    },
    {
      name: "openai-paid",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "test-openai-key",
      models: [{ id: "gpt-4o", qualityScore: 0.9 }],
      protocol: "openai",
    },
  ],
});

const SCHEMA = {
  type: "object",
  properties: {
    category: { type: "string" },
    summary: { type: "string" },
  },
  required: ["category", "summary"],
  additionalProperties: false,
};

console.log("\n=== wechat-monitor usage verification ===\n");

// ---------------------------------------------------------------------------
// Section 0: protocol field wires paid providers to the right provider type
// ---------------------------------------------------------------------------
console.log("[0] protocol field maps paid providers to merged provider types");
check("paid-only + protocol field emits anthropic-messages + openai-compatible", () => {
  const merged = applyStrategy({
    strategy: "paid-only",
    paid: [
      {
        name: "anthropic-paid",
        baseUrl: "https://api.anthropic.com",
        apiKey: "test-anthropic-key",
        models: [{ id: "claude-sonnet-4-6", qualityScore: 0.95 }],
        protocol: "anthropic",
      },
      {
        name: "openai-paid",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test-openai-key",
        models: [{ id: "gpt-4o", qualityScore: 0.9 }],
        protocol: "openai",
      },
    ],
  });
  const anthropic = merged.find((m) => m.name === "anthropic-paid");
  const openai = merged.find((m) => m.name === "openai-paid");
  assert.ok(anthropic, "anthropic-paid provider missing");
  assert.ok(openai, "openai-paid provider missing");
  assert.strictEqual(anthropic.type, "anthropic-messages");
  assert.strictEqual(openai.type, "openai-compatible");
});

// ---------------------------------------------------------------------------
// Section 1: Anthropic-protocol structured output (router.object)
// ---------------------------------------------------------------------------
console.log("\n[1] Anthropic protocol — structured output via router.object()");
await checkAsync(
  "anthropic.object returns parsed object matching schema",
  async () => {
    lastAnthropicBody = null;
    const res = await router.object({
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "Classify: I want my money back" }],
      schema: SCHEMA,
      schemaName: "ticket_classification",
    });
    assert.strictEqual(res.provider, "anthropic-paid");
    assert.strictEqual(res.model, "claude-sonnet-4-6");
    const obj = res.object;
    assert.strictEqual(obj.category, "urgent");
    assert.strictEqual(obj.summary, "User asks for a refund.");
    assert.ok(res.usage, "usage should be populated");
    assert.strictEqual(res.usage.promptTokens, 42);
  },
);

check(
  "anthropic.object sent tools with input_schema (tool_use request shape)",
  () => {
    assert.ok(lastAnthropicBody, "fetch was not called for anthropic");
    assert.ok(Array.isArray(lastAnthropicBody.tools), "tools[] missing");
    assert.strictEqual(lastAnthropicBody.tools[0].name, "ticket_classification");
    assert.ok(
      deepEqual(lastAnthropicBody.tools[0].input_schema, SCHEMA),
      "input_schema must carry the caller's JSON schema",
    );
    assert.strictEqual(lastAnthropicBody.tool_choice.type, "tool");
  },
);

// ---------------------------------------------------------------------------
// Section 2: OpenAI-protocol structured output (router.object)
// ---------------------------------------------------------------------------
console.log("\n[2] OpenAI protocol — structured output via router.object()");
await checkAsync(
  "openai.object returns parsed object matching schema",
  async () => {
    lastOpenAiBody = null;
    const res = await router.object({
      model: "gpt-4o",
      messages: [{ role: "user", content: "Classify: refund please" }],
      schema: SCHEMA,
      schemaName: "ticket_classification",
    });
    assert.strictEqual(res.provider, "openai-paid");
    assert.strictEqual(res.model, "gpt-4o");
    assert.strictEqual(res.object.category, "urgent");
    assert.strictEqual(res.object.summary, "User asks for a refund.");
  },
);

check(
  "openai.object sent tools with function.parameters (tool_calls shape)",
  () => {
    assert.ok(lastOpenAiBody, "fetch was not called for openai");
    assert.ok(Array.isArray(lastOpenAiBody.tools), "tools[] missing");
    assert.strictEqual(lastOpenAiBody.tools[0].type, "function");
    assert.strictEqual(
      lastOpenAiBody.tools[0].function.name,
      "ticket_classification",
    );
    assert.ok(
      deepEqual(lastOpenAiBody.tools[0].function.parameters, SCHEMA),
      "function.parameters must carry the caller's JSON schema",
    );
    assert.strictEqual(lastOpenAiBody.tool_choice.type, "function");
  },
);

// ---------------------------------------------------------------------------
// Section 3: Plain chat completion (router.chat) — both protocols
// ---------------------------------------------------------------------------
console.log("\n[3] Plain chat completion via router.chat()");
await checkAsync("anthropic.chat returns free text", async () => {
  const res = await router.chat({
    model: "claude-sonnet-4-6",
    messages: [{ role: "user", content: "say hi" }],
  });
  assert.strictEqual(res.provider, "anthropic-paid");
  assert.strictEqual(res.content, "Hello from mocked Anthropic.");
});

await checkAsync("openai.chat returns free text", async () => {
  const res = await router.chat({
    model: "gpt-4o",
    messages: [{ role: "user", content: "say hi" }],
  });
  assert.strictEqual(res.provider, "openai-paid");
  assert.strictEqual(res.content, "Hello from mocked OpenAI.");
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
console.log("");
if (failed > 0) {
  process.exit(1);
}
