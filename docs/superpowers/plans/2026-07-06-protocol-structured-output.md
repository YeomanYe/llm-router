# Provider Protocol + Structured Output Refactor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Anthropic Messages protocol support and JSON-Schema-constrained structured output (`object()`) to `free-llm-router`, surface them through `llm-router`, and verify the combination covers `wechat-monitor`'s LLM usage patterns.

**Architecture:** Protocol and structured-output differences are encapsulated inside providers. `free-llm-router` gains a new `AnthropicMessagesProvider` and an optional `object()` method on `ProviderAdapter` (Anthropic uses native tool-use, OpenAI uses tool-calling). `ModelRouter.object()` mirrors `chat()`'s candidate-selection + retry/fallback, filtered to providers that implement `object()`. `llm-router` adds a `protocol` field to paid-provider config and transparently passes `model`/`object()` through.

**Tech Stack:** Node.js ≥20, TypeScript 5, ESM, zod ^3.24 (note: zod 3.25, which has NO `toJSONSchema` — that's a v4 API; JSON Schema is supplied by callers, not generated), vitest ^2.1.

## Global Constraints

- Two repos involved: `/Users/ym/Documents/projects/free-llm-router` (Tasks 1–6) and `/Users/ym/Documents/projects/llm-router` (Tasks 7–8). Each task commits in its own repo.
- ESM `"type":"module"`, TypeScript strict, NodeNext module resolution in both repos.
- free-llm-router: providers are hand-rolled `fetch` (NO new HTTP deps). Reuse `ProviderError`/`RetryableProviderError`/`TimeoutError`/`NoAvailableModelError`/`isRetryableError` from `src/errors.js`.
- Anthropic auth: BOTH `x-api-key` AND `Authorization: Bearer` headers plus `anthropic-version: 2023-06-01` (matches wechat-monitor's dual-auth pattern).
- `object()` receives an already-built JSON Schema object (`Record<string, unknown>`) — providers do NOT convert Zod. Callers own schema→JSON-Schema.
- NO `zod-to-json-schema` dependency (YAGNI); verify script uses bare JSON Schema constants.
- Every task: TDD (write test, see fail, implement, see pass), then commit. Commit messages `type: summary`; append `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`.
- Both repos currently on branch `master` (free-llm-router has a remote; llm-router's remote is `origin` = github.com:YeomanYe/llm-router.git). Do not switch branches.
- Commit identity in free-llm-router: check `git config user.name`; if unset, pass `-c user.name="ym" -c user.email="ym@local"`.

---

## File Structure

### free-llm-router (`/Users/ym/Documents/projects/free-llm-router`)
```
src/
├── types.ts                 # Task 1 — add ObjectRequest, ObjectResponse, ProviderAdapter.object?
├── providers/
│   ├── anthropic.ts         # Task 2 — NEW: AnthropicMessagesProvider (chat + object)
│   └── openaiCompatible.ts  # Task 3 — add object() via tool-calling
├── config.ts                # Task 4 — add anthropic-messages provider branch
├── router.ts                # Task 5 — add router.object() + callObjectWithRetry
└── index.ts                 # Task 6 — export new symbols
tests/
├── anthropicProvider.test.ts        # Task 2
├── openaiCompatible.object.test.ts  # Task 3
├── config.test.ts                   # Task 4 (extend)
└── router.object.test.ts            # Task 5
```

### llm-router (`/Users/ym/Documents/projects/llm-router`)
```
src/
├── config.ts                # Task 7 — add protocol field
├── strategy.ts              # Task 7 — paidToMerged honors protocol
├── router.ts                # Task 7 — (no logic change; types pass-through)
├── index.ts                 # Task 7 — re-export ObjectRequest/ObjectResponse
└── tests/strategy.test.ts   # Task 7 — extend
scripts/
└── verify-wechat-usage.mjs  # Task 8 — NEW verify script (committed)
```

---

## Task 1: Types — ObjectRequest, ObjectResponse, ProviderAdapter.object?

**Repo:** `/Users/ym/Documents/projects/free-llm-router`

**Files:**
- Modify: `src/types.ts`
- Test: `tests/types.test.ts` (create — a small compile/runtime shape test; if the repo has no types.test convention, instead add the assertion to `tests/packageSurface.test.ts`)

**Interfaces:**
- Produces:
  - `export interface ObjectRequest extends ChatRequest { schema: Record<string, unknown>; schemaName?: string }`
  - `export interface ObjectResponse { id: string; model: string; provider: string; object: unknown; raw: unknown; usage?: ChatUsage }`
  - `ProviderAdapter` gains optional `object?(request: ObjectRequest & { model: string }): Promise<ObjectResponse>`

- [ ] **Step 1: Read the current `ProviderAdapter` and `ChatResponse` blocks**

Run: `grep -n "ProviderAdapter\|ChatResponse\|ChatUsage" src/types.ts`
Note the line numbers of the `ProviderAdapter` interface (for the `object?` addition) and `ChatResponse` (model for `ObjectResponse`).

- [ ] **Step 2: Write the failing test `tests/types.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import type { ObjectRequest, ObjectResponse, ProviderAdapter } from "../src/types.js";
import type { ChatRequest } from "../src/types.js";

describe("structured-output types", () => {
  it("ObjectRequest extends ChatRequest with schema + optional schemaName", () => {
    const req: ObjectRequest = {
      ...({} as ChatRequest),
      messages: [],
      schema: { type: "object", properties: {} },
    };
    expect(req.schema).toEqual({ type: "object", properties: {} });
    expect(req.schemaName).toBeUndefined();
  });

  it("ObjectResponse carries object + raw + identity", () => {
    const res: ObjectResponse = {
      id: "1",
      model: "m",
      provider: "p",
      object: { ok: true },
      raw: {},
    };
    expect(res.object).toEqual({ ok: true });
  });

  it("ProviderAdapter.object is optional", () => {
    const p: ProviderAdapter = {
      name: "x",
      kind: "test",
      listModels: async () => [],
      chat: async () => ({} as never),
    };
    expect(p.object).toBeUndefined();
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/types.test.ts`
Expected: FAIL — `ObjectRequest` / `ObjectResponse` not exported from `src/types.ts`.

- [ ] **Step 4: Modify `src/types.ts`**

Add after the `ChatResponse` interface (keep `ChatUsage` referenced — it already exists in the file):

```ts
export interface ObjectRequest extends ChatRequest {
  /** JSON Schema object describing the desired output shape. Callers build it. */
  schema: Record<string, unknown>;
  /** Optional tool name; providers default to "structured_output". */
  schemaName?: string;
}

export interface ObjectResponse {
  id: string;
  model: string;
  provider: string;
  /** The model's output parsed into the requested schema shape. */
  object: unknown;
  raw: unknown;
  usage?: ChatUsage;
}
```

Add the optional method inside `ProviderAdapter` (after `streamChat?`):

```ts
  // Optional structured output. Providers that can enforce a JSON Schema
  // (Anthropic tool-use, OpenAI tool-calling) implement this; others leave it
  // undefined and the router skips them for object() calls.
  object?(request: ObjectRequest & { model: string }): Promise<ObjectResponse>;
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/types.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 6: Run full suite to ensure nothing broke**

Run: `npx vitest run`
Expected: all pre-existing tests still pass plus the 3 new ones.

- [ ] **Step 7: Commit**

```bash
git add src/types.ts tests/types.test.ts
git commit -m "feat(types): add ObjectRequest/ObjectResponse + ProviderAdapter.object?

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 2: AnthropicMessagesProvider (chat + object)

**Repo:** `/Users/ym/Documents/projects/free-llm-router`

**Files:**
- Create: `src/providers/anthropic.ts`
- Test: `tests/anthropicProvider.test.ts`

**Interfaces:**
- Consumes: `ProviderAdapter`, `ChatRequest`, `ChatResponse`, `ObjectRequest`, `ObjectResponse`, `DiscoveredModel` from `src/types.js`; `ProviderError`, `TimeoutError`, `isRetryableError` from `src/errors.js`.
- Produces:
  - `export interface AnthropicProviderOptions { name: string; baseUrl: string; apiKey: string; headers?: Record<string,string>; staticModels?: Array<{ id: string; qualityScore?: number; contextWindow?: number; free?: boolean }>; timeoutMs?: number }`
  - `export class AnthropicMessagesProvider implements ProviderAdapter` with `readonly kind = "anthropic-messages"`, `listModels()`, `chat()`, `object()`.

- [ ] **Step 1: Read the OpenAI-compatible provider as the style template**

Run: `sed -n '1,80p' src/providers/openaiCompatible.ts`
Note: how it strips trailing slash from baseUrl, how it builds headers, how it parses non-2xx into `ProviderError`, and how `TimeoutError` is thrown on abort. Mirror these patterns.

- [ ] **Step 2: Write the failing test `tests/anthropicProvider.test.ts`**

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicMessagesProvider } from "../src/providers/anthropic.js";
import { ProviderError } from "../src/errors.js";

function anthropicRes(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("AnthropicMessagesProvider", () => {
  afterEach(() => vi.restoreAllMocks());

  const opts = {
    name: "anthropic",
    baseUrl: "https://api.anthropic.com",
    apiKey: "sk-test",
    staticModels: [{ id: "claude-sonnet-4-6", qualityScore: 0.95 }],
  };

  it("chat sends /v1/messages with dual auth + anthropic-version and parses content text", async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        captured = { url, init };
        return anthropicRes({
          id: "msg_1",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "Hello" }, { type: "text", text: " world" }],
          usage: { input_tokens: 5, output_tokens: 2 },
        });
      }),
    );
    const p = new AnthropicMessagesProvider(opts);
    const res = await p.chat({
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 100,
    });
    expect(captured!.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = captured!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-test");
    expect(headers["authorization"]).toBe("Bearer sk-test");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(captured!.init.body as string);
    expect(body.model).toBe("claude-sonnet-4-6");
    expect(body.max_tokens).toBe(100);
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(res.content).toBe("Hello world");
    expect(res.model).toBe("claude-sonnet-4-6");
    expect(res.provider).toBe("anthropic");
  });

  it("chat lifts a leading system message into the system field", async () => {
    let captured: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        captured = init;
        return anthropicRes({ id: "1", model: "m", content: [{ type: "text", text: "ok" }] });
      }),
    );
    const p = new AnthropicMessagesProvider(opts);
    await p.chat({
      model: "claude-sonnet-4-6",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "hi" },
      ],
      maxTokens: 50,
    });
    const body = JSON.parse((captured as RequestInit).body as string);
    expect(body.system).toBe("be brief");
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("chat throws ProviderError on non-2xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => anthropicRes({ error: "bad" }, 400)),
    );
    const p = new AnthropicMessagesProvider(opts);
    await expect(
      p.chat({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "x" }], maxTokens: 10 }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("object sends tools + tool_choice and returns tool_use.input as object", async () => {
    let captured: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        captured = init;
        return anthropicRes({
          id: "msg_2",
          model: "claude-sonnet-4-6",
          content: [
            { type: "tool_use", id: "tu_1", name: "structured_output", input: { category: "AI", is_ad: false } },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        });
      }),
    );
    const p = new AnthropicMessagesProvider(opts);
    const res = await p.object({
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "summarize" }],
      maxTokens: 200,
      schema: { type: "object", properties: { category: { type: "string" } } },
    });
    const body = JSON.parse((captured as RequestInit).body as string);
    expect(body.tools).toEqual([
      {
        name: "structured_output",
        description: "Return structured output matching the schema",
        input_schema: { type: "object", properties: { category: { type: "string" } } },
      },
    ]);
    expect(body.tool_choice).toEqual({ type: "tool", name: "structured_output" });
    expect(res.object).toEqual({ category: "AI", is_ad: false });
    expect(res.model).toBe("claude-sonnet-4-6");
  });

  it("object honors schemaName when provided", async () => {
    let captured: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        captured = init;
        return anthropicRes({
          id: "1",
          model: "m",
          content: [{ type: "tool_use", id: "x", name: "my_tool", input: { a: 1 } }],
        });
      }),
    );
    const p = new AnthropicMessagesProvider(opts);
    await p.object({
      model: "claude-sonnet-4-6",
      messages: [{ role: "user", content: "x" }],
      maxTokens: 10,
      schema: { type: "object" },
      schemaName: "my_tool",
    });
    const body = JSON.parse((captured as RequestInit).body as string);
    expect(body.tools[0].name).toBe("my_tool");
    expect(body.tool_choice).toEqual({ type: "tool", name: "my_tool" });
  });

  it("object throws ProviderError when model returns no tool_use", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        anthropicRes({ id: "1", model: "m", content: [{ type: "text", text: "I refuse" }] }),
      ),
    );
    const p = new AnthropicMessagesProvider(opts);
    await expect(
      p.object({
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: "x" }],
        maxTokens: 10,
        schema: { type: "object" },
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("listModels returns staticModels with provider tag", async () => {
    const p = new AnthropicMessagesProvider(opts);
    const models = await p.listModels();
    expect(models.length).toBe(1);
    expect(models[0].id).toBe("claude-sonnet-4-6");
    expect(models[0].provider).toBe("anthropic");
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/anthropicProvider.test.ts`
Expected: FAIL — `Cannot find module '../src/providers/anthropic.js'`.

- [ ] **Step 4: Create `src/providers/anthropic.ts`**

```ts
import {
  isRetryableError,
  ProviderError,
  TimeoutError,
} from "../errors.js";
import type {
  ChatRequest,
  ChatResponse,
  DiscoveredModel,
  ObjectRequest,
  ObjectResponse,
  ProviderAdapter,
} from "../types.js";

export interface AnthropicStaticModel {
  id: string;
  qualityScore?: number;
  contextWindow?: number;
  free?: boolean;
}

export interface AnthropicProviderOptions {
  name: string;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  staticModels?: AnthropicStaticModel[];
  timeoutMs?: number;
}

const DEFAULT_TOOL_NAME = "structured_output";
const ANTHROPIC_VERSION = "2023-06-01";

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/** Split leading system message(s) into Anthropic's top-level `system` field. */
function splitSystem(messages: ChatRequest["messages"]): {
  system?: string;
  messages: ChatRequest["messages"];
} {
  const system: string[] = [];
  let i = 0;
  while (i < messages.length && messages[i].role === "system") {
    const c = messages[i].content;
    system.push(typeof c === "string" ? c : JSON.stringify(c));
    i += 1;
  }
  return {
    ...(system.length > 0 ? { system: system.join("\n\n") } : {}),
    messages: messages.slice(i),
  };
}

export class AnthropicMessagesProvider implements ProviderAdapter {
  readonly kind = "anthropic-messages";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly headers: Record<string, string>;
  private readonly staticModels: AnthropicStaticModel[];
  private readonly timeoutMs?: number;

  constructor(opts: AnthropicProviderOptions) {
    this.baseUrl = stripTrailingSlash(opts.baseUrl);
    this.apiKey = opts.apiKey;
    this.headers = opts.headers ?? {};
    this.staticModels = opts.staticModels ?? [];
    this.timeoutMs = opts.timeoutMs;
  }

  private authHeaders(): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-api-key": this.apiKey,
      authorization: `Bearer ${this.apiKey}`,
      "anthropic-version": ANTHROPIC_VERSION,
      ...this.headers,
    };
  }

  private async request(path: string, body: unknown, timeoutMs?: number): Promise<unknown> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs ?? this.timeoutMs ?? 60_000);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        signal: ac.signal,
        headers: this.authHeaders(),
        body: JSON.stringify(body),
      });
    } catch (e) {
      if (ac.signal.aborted) throw new TimeoutError(`anthropic request timed out`);
      throw new ProviderError(`anthropic fetch failed: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ProviderError(`anthropic HTTP ${res.status}: ${text}`);
    }
    return res.json();
  }

  async listModels(): Promise<DiscoveredModel[]> {
    return this.staticModels.map((m) => ({
      id: m.id,
      provider: this.name,
      ...(m.qualityScore !== undefined ? { qualityScore: m.qualityScore } : {}),
      ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
      ...(m.free !== undefined ? { free: m.free } : {}),
      capabilities: { chat: true, tools: true, vision: false },
      tier: undefined,
    }));
  }

  async chat(request: ChatRequest & { model: string }): Promise<ChatResponse> {
    const { system, messages } = splitSystem(request.messages);
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxTokens ?? 1024,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      ...(system ? { system } : {}),
    };
    const data = (await this.request("/v1/messages", body, request.timeoutMs)) as {
      id: string;
      model: string;
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens: number; output_tokens: number };
    };
    const content = (data.content ?? [])
      .map((b) => b.text ?? "")
      .join("");
    return {
      id: data.id,
      model: data.model,
      provider: this.name,
      content,
      raw: data,
      ...(data.usage
        ? {
            usage: {
              promptTokens: data.usage.input_tokens,
              completionTokens: data.usage.output_tokens,
            },
          }
        : {}),
    };
  }

  async object(request: ObjectRequest & { model: string }): Promise<ObjectResponse> {
    const toolName = request.schemaName ?? DEFAULT_TOOL_NAME;
    const { system, messages } = splitSystem(request.messages);
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxTokens ?? 1024,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      tools: [
        {
          name: toolName,
          description: "Return structured output matching the schema",
          input_schema: request.schema,
        },
      ],
      tool_choice: { type: "tool", name: toolName },
      ...(system ? { system } : {}),
    };
    const data = (await this.request("/v1/messages", body, request.timeoutMs)) as {
      id: string;
      model: string;
      content?: Array<{ type: string; input?: unknown }>;
      usage?: { input_tokens: number; output_tokens: number };
    };
    const toolUse = (data.content ?? []).find((b) => b.type === "tool_use");
    if (!toolUse || toolUse.input === undefined) {
      throw new ProviderError("anthropic model did not return structured output");
    }
    return {
      id: data.id,
      model: data.model,
      provider: this.name,
      object: toolUse.input,
      raw: data,
      ...(data.usage
        ? {
            usage: {
              promptTokens: data.usage.input_tokens,
              completionTokens: data.usage.output_tokens,
            },
          }
        : {}),
    };
  }

  readonly name: string;
  constructor_name(opts: AnthropicProviderOptions) {}
}
```

**IMPORTANT — fix the duplicate constructor.** The file above ends with a stray `name`/`constructor_name` block from the template. In your real file, `name` must be a constructor-assigned readonly field. Replace the tail so the constructor is single and `name` is set there. Concretely, the `constructor(opts)` MUST set `this.name = opts.name;` and the class MUST NOT have a second constructor or a `constructor_name` method. Remove the last three lines (`readonly name: string;`, `constructor_name(...) {}`) and instead add `this.name = opts.name;` as the first line inside the real `constructor`.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/anthropicProvider.test.ts`
Expected: PASS (7 tests). If a test fails on the `name` field, confirm Step 4's fix was applied (`this.name = opts.name` in the single constructor).

- [ ] **Step 6: Run full suite**

Run: `npx vitest run`
Expected: all green (existing + 7 new).

- [ ] **Step 7: Commit**

```bash
git add src/providers/anthropic.ts tests/anthropicProvider.test.ts
git commit -m "feat(provider): add AnthropicMessagesProvider (chat + object via tool-use)

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 3: OpenAICompatibleProvider.object() via tool-calling

**Repo:** `/Users/ym/Documents/projects/free-llm-router`

**Files:**
- Modify: `src/providers/openaiCompatible.ts` (add `object()` method to the class)
- Test: `tests/openaiCompatible.object.test.ts` (create)

**Interfaces:**
- Consumes: `ObjectRequest`, `ObjectResponse` from `src/types.js`; `ProviderError` from `src/errors.js`; the class's existing private helpers for headers/body.
- Produces: `OpenAICompatibleProvider` gains `object(request)`.

- [ ] **Step 1: Read the existing chat() body and shared request helper**

Run: `sed -n '140,210p' src/providers/openaiCompatible.ts`
Identify: the URL (`${this.baseUrl}/chat/completions`), the headers builder, the non-2xx handling, and how `ChatResponse` is assembled. `object()` will reuse the same endpoint + headers; only the request body (adds `tools`/`tool_choice`) and response parsing (reads `tool_calls[0].function.arguments`) differ.

- [ ] **Step 2: Write the failing test `tests/openaiCompatible.object.test.ts`**

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAICompatibleProvider } from "../src/providers/openaiCompatible.js";
import { ProviderError } from "../src/errors.js";

function oaiRes(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("OpenAICompatibleProvider.object", () => {
  afterEach(() => vi.restoreAllMocks());

  const base = {
    name: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "or-key",
  };

  it("sends tools + tool_choice and parses tool_calls[0].function.arguments", async () => {
    let captured: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        captured = init;
        return oaiRes({
          id: "chatcmpl-1",
          model: "gpt-4o-mini",
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "structured_output", arguments: '{"category":"AI","is_ad":false}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 8, completion_tokens: 4 },
        });
      }),
    );
    const p = new OpenAICompatibleProvider(base);
    const res = await p.object({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "summarize" }],
      maxTokens: 200,
      schema: { type: "object", properties: { category: { type: "string" } } },
    });
    const body = JSON.parse((captured as RequestInit).body as string);
    expect(body.tools).toEqual([
      {
        type: "function",
        function: {
          name: "structured_output",
          description: "Return structured output matching the schema",
          parameters: { type: "object", properties: { category: { type: "string" } } },
        },
      },
    ]);
    expect(body.tool_choice).toEqual({ type: "function", function: { name: "structured_output" } });
    expect(res.object).toEqual({ category: "AI", is_ad: false });
    expect(res.provider).toBe("openrouter");
  });

  it("honors schemaName", async () => {
    let captured: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        captured = init;
        return oaiRes({
          id: "1",
          model: "m",
          choices: [{ message: { tool_calls: [{ function: { name: "my_tool", arguments: "{}" } }] } }],
        });
      }),
    );
    const p = new OpenAICompatibleProvider(base);
    await p.object({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      maxTokens: 10,
      schema: { type: "object" },
      schemaName: "my_tool",
    });
    const body = JSON.parse((captured as RequestInit).body as string);
    expect(body.tools[0].function.name).toBe("my_tool");
    expect(body.tool_choice).toEqual({ type: "function", function: { name: "my_tool" } });
  });

  it("throws ProviderError when arguments is not valid JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        oaiRes({
          id: "1",
          model: "m",
          choices: [{ message: { tool_calls: [{ function: { name: "structured_output", arguments: "not-json" } }] } }],
        }),
      ),
    );
    const p = new OpenAICompatibleProvider(base);
    await expect(
      p.object({ model: "m", messages: [{ role: "user", content: "x" }], maxTokens: 10, schema: { type: "object" } }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("throws ProviderError when no tool_calls returned", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        oaiRes({ id: "1", model: "m", choices: [{ message: { content: "no tools" } }] }),
      ),
    );
    const p = new OpenAICompatibleProvider(base);
    await expect(
      p.object({ model: "m", messages: [{ role: "user", content: "x" }], maxTokens: 10, schema: { type: "object" } }),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/openaiCompatible.object.test.ts`
Expected: FAIL — `p.object is not a function`.

- [ ] **Step 4: Add `object()` to the `OpenAICompatibleProvider` class**

Add this method inside the class (next to `chat()`). It reuses the same `/chat/completions` endpoint and the same headers/error handling that `chat()` uses — if `chat()` uses a private helper like `private async post(path, body, timeoutMs)` or inlines fetch, mirror exactly that for the request, only changing the body and the response parsing.

```ts
  async object(request: ObjectRequest & { model: string }): Promise<ObjectResponse> {
    const toolName = request.schemaName ?? "structured_output";
    const body = {
      model: request.model,
      max_tokens: request.maxTokens ?? 1024,
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
      tools: [
        {
          type: "function",
          function: {
            name: toolName,
            description: "Return structured output matching the schema",
            parameters: request.schema,
          },
        },
      ],
      tool_choice: { type: "function", function: { name: toolName } },
    };

    // IMPORTANT: use the SAME fetch/error-handling path as chat().
    // If chat() does: const res = await fetch(`${this.baseUrl}/chat/completions`, {...})
    // then duplicate that block here. Do NOT introduce a second HTTP path.
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.buildHeaders(), // ← use the class's existing headers method/field; if it's named differently, use that exact name
      body: JSON.stringify(body),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ProviderError(`openai-compatible HTTP ${res.status}: ${text}`);
    }
    const data = (await res.json()) as {
      id: string;
      model: string;
      choices?: Array<{
        message?: {
          tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
        };
      }>;
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    const call = data.choices?.[0]?.message?.tool_calls?.[0];
    const args = call?.function?.arguments;
    if (!args) {
      throw new ProviderError("openai-compatible model did not return structured output");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(args);
    } catch {
      throw new ProviderError("openai-compatible tool arguments were not valid JSON");
    }
    return {
      id: data.id,
      model: data.model,
      provider: this.name,
      object: parsed,
      raw: data,
      ...(data.usage
        ? { usage: { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens } }
        : {}),
    };
  }
```

**IMPORTANT:** Before finalizing, open `src/providers/openaiCompatible.ts` and make `object()`'s fetch block identical in shape to `chat()`'s fetch block (same URL construction, same headers accessor name, same timeout/abort handling). If `chat()` applies a timeout via `AbortController` + `request.timeoutMs ?? this.timeoutMs`, replicate that here. Do not regress `chat()`'s reliability guarantees.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/openaiCompatible.object.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Run full suite**

Run: `npx vitest run`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add src/providers/openaiCompatible.ts tests/openaiCompatible.object.test.ts
git commit -m "feat(provider): OpenAICompatibleProvider.object via tool-calling

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 4: config.ts — anthropic-messages provider branch

**Repo:** `/Users/ym/Documents/projects/free-llm-router`

**Files:**
- Modify: `src/config.ts`
- Test: `tests/config.test.ts` (extend)

**Interfaces:**
- Consumes: `AnthropicMessagesProvider` from Task 2.
- Produces: `createRouterFromConfig` accepts `{ type: "anthropic-messages", ... }` providers and constructs the provider.

- [ ] **Step 1: Read the current provider schema + createRouterFromConfig branches**

Run: `sed -n '30,120p' src/config.ts`
Note: `providerSchema` discriminated union, and the `config.providers.flatMap(...)` switch on `provider.type`.

- [ ] **Step 2: Write failing test additions to `tests/config.test.ts`**

Append to the existing describe block (find an existing test that builds a router and mirror its style):

```ts
  it("constructs an anthropic-messages provider", () => {
    const router = createRouterFromConfig({
      providers: [
        {
          type: "anthropic-messages",
          name: "anthropic",
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-test",
          staticModels: [{ id: "claude-sonnet-4-6" }],
        },
      ],
    });
    expect(router).toBeDefined();
    // provider is private; verify indirectly via listModels through the router if exposed,
    // otherwise just assert construction did not throw.
  });

  it("anthropic-messages resolves env/ apiKey", () => {
    process.env.ANTHROPIC_TEST_KEY = "from-env";
    const router = createRouterFromConfig({
      providers: [
        {
          type: "anthropic-messages",
          name: "anthropic",
          baseUrl: "https://api.anthropic.com",
          apiKey: "env/ANTHROPIC_TEST_KEY",
          staticModels: [{ id: "claude-sonnet-4-6" }],
        },
      ],
    });
    expect(router).toBeDefined();
    delete process.env.ANTHROPIC_TEST_KEY;
  });

  it("rejects anthropic-messages with missing apiKey", () => {
    expect(() =>
      createRouterFromConfig({
        providers: [
          {
            type: "anthropic-messages",
            name: "anthropic",
            baseUrl: "https://api.anthropic.com",
            // apiKey missing
            staticModels: [{ id: "claude-sonnet-4-6" }],
          } as unknown as Record<string, unknown>,
        ],
      }),
    ).toThrow();
  });
```

Also ensure the test file imports `createRouterFromConfig` from `../src/config.js` (it likely already does; check).

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL — `Invalid input` from zod (the `anthropic-messages` discriminator isn't in the union yet).

- [ ] **Step 4: Modify `src/config.ts`**

Add the schema (next to `cloudflareProviderSchema`):

```ts
const anthropicProviderSchema = z.object({
  type: z.literal("anthropic-messages"),
  name: z.string(),
  baseUrl: z.string().url(),
  apiKey: z.string(),
  headers: z.record(z.string()).optional(),
  staticModels: z.array(staticModelSchema).optional(),
  timeoutMs: z.number().int().positive().optional(),
});
```

Add to the discriminated union:

```ts
const providerSchema = z.discriminatedUnion("type", [
  openAICompatibleProviderSchema,
  cloudflareProviderSchema,
  anthropicProviderSchema,
]);
```

Add the import:

```ts
import { AnthropicMessagesProvider } from "./providers/anthropic.js";
```

Add a branch in `config.providers.flatMap(...)`. The existing code returns `ProviderAdapter[]` per provider; add (mirroring the openai-compatible branch's `resolveSecretList` for multi-key fallback):

```ts
    if (provider.type === "anthropic-messages") {
      const apiKeys = resolveSecretList(provider.apiKey);
      return apiKeys.map(
        (apiKey, index) =>
          new AnthropicMessagesProvider({
            name: instanceName(provider.name, index),
            baseUrl: provider.baseUrl,
            apiKey,
            headers: provider.headers,
            staticModels: provider.staticModels,
            timeoutMs: provider.timeoutMs,
          }),
      );
    }
```

Place this branch before the final `return` that handles cloudflare (or alongside it — match the existing structure).

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/config.test.ts`
Expected: PASS (existing + 3 new).

- [ ] **Step 6: Run full suite**

Run: `npx vitest run`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add src/config.ts tests/config.test.ts
git commit -m "feat(config): add anthropic-messages provider branch

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 5: ModelRouter.object() + callObjectWithRetry

**Repo:** `/Users/ym/Documents/projects/free-llm-router`

**Files:**
- Modify: `src/router.ts`
- Test: `tests/router.object.test.ts` (create)

**Interfaces:**
- Consumes: `ObjectRequest`, `ObjectResponse` from `src/types.js`; existing `selectCandidates`, `NoAvailableModelError`, `isRetryableError`, `recordSuccess`, `recordError`, `sleep`, retry config.
- Produces: `ModelRouter.object(request: ObjectRequest): Promise<ObjectResponse>`.

- [ ] **Step 1: Read chat() (99-127) and callWithRetry (around 209-240)**

Run: `sed -n '99,127p' src/router.ts && grep -n "callWithRetry" src/router.ts`
`object()` will mirror `chat()` exactly, except: (a) filter candidates to those whose provider implements `.object`, (b) call a new `callObjectWithRetry` that invokes `provider.object(...)` instead of `provider.chat(...)`.

- [ ] **Step 2: Write the failing test `tests/router.object.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import { ModelRouter } from "../src/router.js";
import type { ObjectRequest, ObjectResponse, ProviderAdapter, ChatRequest } from "../src/types.js";
import { NoAvailableModelError, ProviderError } from "../src/errors.js";

/** A fake provider that implements object() and succeeds. */
function withObject(toolName: string): { provider: ProviderAdapter; calls: number } {
  let calls = 0;
  const provider: ProviderAdapter = {
    name: "p-with",
    kind: "test",
    listModels: async () => [{ id: "m1", provider: "p-with", qualityScore: 0.9, tier: "medium-1", capabilities: { chat: true, tools: true, vision: false } }],
    chat: async () => ({ id: "1", model: "m1", provider: "p-with", content: "x", raw: {} }),
    object: async (req): Promise<ObjectResponse> => {
      calls += 1;
      return { id: "1", model: req.model, provider: "p-with", object: { ok: true }, raw: {} };
    },
  };
  return { provider, get calls() { return calls; } } as never;
}

describe("ModelRouter.object", () => {
  it("calls a provider that implements object() and returns its object", async () => {
    const { provider } = withObject("ignored");
    const router = new ModelRouter({ providers: [provider] });
    const req: ObjectRequest = {
      model: "m1",
      messages: [{ role: "user", content: "x" }],
      schema: { type: "object" },
    };
    const res = await router.object(req);
    expect(res.object).toEqual({ ok: true });
  });

  it("skips providers without object() and throws NoAvailableModelError if none have it", async () => {
    const noObject: ProviderAdapter = {
      name: "p-without",
      kind: "test",
      listModels: async () => [{ id: "m2", provider: "p-without", qualityScore: 0.5, tier: "low-2", capabilities: { chat: true, tools: false, vision: false } }],
      chat: async () => ({ id: "1", model: "m2", provider: "p-without", content: "", raw: {} }),
    };
    const router = new ModelRouter({ providers: [noObject] });
    await expect(
      router.object({ model: "m2", messages: [{ role: "user", content: "x" }], schema: { type: "object" } }),
    ).rejects.toBeInstanceOf(NoAvailableModelError);
  });

  it("falls back to the next provider when the first object() throws a retryable error then second succeeds", async () => {
    let first = true;
    const flaky: ProviderAdapter = {
      name: "flaky",
      kind: "test",
      listModels: async () => [{ id: "mf", provider: "flaky", qualityScore: 0.5, tier: "low-2", capabilities: { chat: true, tools: true, vision: false } }],
      chat: async () => ({ id: "1", model: "mf", provider: "flaky", content: "", raw: {} }),
      object: async () => {
        if (first) { first = false; throw new (class extends ProviderError {})(`rate limited`); }
        return { id: "1", model: "mf", provider: "flaky", object: { recovered: true }, raw: {} };
      },
    };
    const good: ProviderAdapter = {
      name: "good",
      kind: "test",
      listModels: async () => [{ id: "mg", provider: "good", qualityScore: 0.6, tier: "low-2", capabilities: { chat: true, tools: true, vision: false } }],
      chat: async () => ({ id: "1", model: "mg", provider: "good", content: "", raw: {} }),
      object: async (req) => ({ id: "2", model: req.model, provider: "good", object: { ok: true }, raw: {} }),
    };
    // Note: this test asserts fallback across providers, which requires the flaky
    // error to be non-retryable OR retries exhausted within one provider before
    // moving on. chat() moves to the next candidate after callWithRetry throws.
    // To make this deterministic, ModelRouter retry config maxRetries=0 so the
    // flaky provider throws once and the router falls through to `good`.
    const router = new ModelRouter({ providers: [flaky, good], retry: { maxRetries: 0, baseDelayMs: 0 } });
    const res = await router.object({ tier: "low-2", messages: [{ role: "user", content: "x" }], schema: { type: "object" } });
    expect(res.object).toEqual({ ok: true });
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/router.object.test.ts`
Expected: FAIL — `router.object is not a function`.

- [ ] **Step 4: Modify `src/router.ts`**

Add the import of `ObjectRequest`/`ObjectResponse` to the existing `import type { ... } from "./types.js"` (both are now exported by Task 1).

Add `async object(request: ObjectRequest): Promise<ObjectResponse>` next to `chat()`:

```ts
  async object(request: ObjectRequest): Promise<ObjectResponse> {
    const all = await this.selectCandidates(request);
    // Only providers that implement object() can serve structured-output calls.
    const candidates = all.filter((c) => typeof c.provider.object === "function");
    if (candidates.length === 0) {
      throw new NoAvailableModelError();
    }
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return await this.callObjectWithRetry(candidate, request);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError instanceof Error) throw lastError;
    throw new NoAvailableModelError();
  }
```

Add the private retry helper (mirror `callWithRetry` exactly, swapping `provider.chat` for `provider.object` and the return type):

```ts
  private async callObjectWithRetry(candidate: Candidate, request: ObjectRequest): Promise<ObjectResponse> {
    const effectiveRequest = { ...request, timeoutMs: request.timeoutMs ?? this.defaultTimeoutMs };
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retry.maxRetries; attempt += 1) {
      const started = Date.now();
      try {
        const response = await candidate.provider.object!({
          ...effectiveRequest,
          model: candidate.model.id,
        });
        this.recordSuccess(
          candidate.provider.name,
          candidate.model.id,
          { id: response.id, model: response.model, provider: response.provider, content: "", raw: response.raw, ...(response.usage ? { usage: response.usage } : {}) },
          Date.now() - started,
        );
        return response;
      } catch (error) {
        lastError = error;
        const retryable = isRetryableError(error);
        this.recordError(candidate.provider.name, candidate.model.id, retryable, error);
        if (!retryable) break;
        if (attempt < this.retry.maxRetries) {
          await sleep(this.retry.baseDelayMs * attempt);
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error("object failed");
  }
```

Notes:
- `recordSuccess`'s 4th param is a `ChatResponse`-shaped object in the existing code; the call above synthesizes a minimal one so usage/latency bookkeeping keeps working without changing `recordSuccess`'s signature. If `recordSuccess` only reads `response.usage` and ignores `content`, this is safe — confirm by reading `recordSuccess` (around line 302) before finalizing; if it reads other fields, supply them too.
- The `!` on `provider.object!` is safe because `callObjectWithRetry` is only called for candidates filtered to `typeof c.provider.object === "function"`.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/router.object.test.ts`
Expected: PASS (3 tests). If test 3 (fallback) fails because the flaky `ProviderError` is retryable and maxRetries>0 default keeps retrying within the provider, confirm the router was constructed with `retry: { maxRetries: 0 }` as the test specifies.

- [ ] **Step 6: Run full suite**

Run: `npx vitest run`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add src/router.ts tests/router.object.test.ts
git commit -m "feat(router): ModelRouter.object() with structured-output fallback

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 6: Build + export new symbols + version bump

**Repo:** `/Users/ym/Documents/projects/free-llm-router`

**Files:**
- Modify: `src/index.ts`
- Modify: `package.json` (version bump 0.1.0 → 0.2.0 — minor, since this adds API)

**Interfaces:**
- Produces: package exports `AnthropicMessagesProvider`, `AnthropicProviderOptions`, `ObjectRequest`, `ObjectResponse`.

- [ ] **Step 1: Update `src/index.ts`**

Add (alongside existing exports):

```ts
export { AnthropicMessagesProvider } from "./providers/anthropic.js";
export type { AnthropicProviderOptions } from "./providers/anthropic.js";
export type { ObjectRequest, ObjectResponse } from "./types.js";
```

- [ ] **Step 2: Bump version in `package.json`**

Change `"version": "0.1.0"` to `"version": "0.2.0"`.

- [ ] **Step 3: Rebuild and verify exports resolve**

Run: `npm run build && node -e "import('./dist/index.js').then(m => console.log(['AnthropicMessagesProvider','ObjectRequest' in m ? 'ObjectRequest-type-only' : 'no'].join(',')))"`
Expected: build succeeds; prints `AnthropicMessagesProvider,...` (`ObjectRequest` is type-only so won't appear at runtime — that's fine).

Better runtime check:
Run: `node -e "import('./dist/index.js').then(m => console.log(typeof m.AnthropicMessagesProvider))"`
Expected: prints `function`.

- [ ] **Step 4: Run full suite once more**

Run: `npx vitest run`
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add src/index.ts package.json
git commit -m "feat: export AnthropicMessagesProvider + object types; bump 0.2.0

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 7: llm-router — protocol field + passthrough

**Repo:** `/Users/ym/Documents/projects/llm-router`

**Files:**
- Modify: `src/config.ts`
- Modify: `src/strategy.ts`
- Modify: `src/index.ts`
- Test: `src/tests/strategy.test.ts` (extend)

**Interfaces:**
- Consumes: free-llm-router 0.2.0 (Task 6) — `file:../free-llm-router` already resolves; rebuild of sibling picks up new exports.
- Produces: `PaidProviderConfig.protocol?: "openai" | "anthropic"`; `paidToMerged` emits `type:"anthropic-messages"` when `protocol === "anthropic"`.

- [ ] **Step 1: Reinstall to pick up sibling's new build**

Run: `cd /Users/ym/Documents/projects/llm-router && npm install`
Expected: completes (the `file:../free-llm-router` symlink means the rebuilt dist is already visible, but reinstall ensures lockfile consistency). Then verify:
Run: `node -e "import('free-llm-router').then(m => console.log(typeof m.AnthropicMessagesProvider))"`
Expected: prints `function`. If it prints `undefined`, rebuild the sibling: `cd ../free-llm-router && npm run build`.

- [ ] **Step 2: Read current `paidProviderSchema` and `paidToMerged`**

Run: `grep -n "paidProviderSchema\|paidToMerged\|protocol" src/config.ts src/strategy.ts`
Note `paidToMerged`'s return shape (`type: "openai-compatible"`, name, baseUrl, apiKey, headers, timeoutMs, staticModels).

- [ ] **Step 3: Write failing test additions to `src/tests/strategy.test.ts`**

Append:

```ts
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
        } as any,
      ],
    });
    const p = merged.find((m) => m.name === "anthropic-paid")!;
    expect(p.type).toBe("anthropic-messages");
    expect(p.baseUrl).toBe("https://api.anthropic.com");
    expect(p.staticModels?.[0].id).toBe("claude-sonnet-4-6");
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
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npm test -- src/tests/strategy.test.ts`
Expected: FAIL — `protocol` not accepted / merged type still `openai-compatible`.

- [ ] **Step 5: Modify `src/config.ts`**

Add `protocol` to `paidProviderSchema`:

```ts
const paidProviderSchema = z.object({
  name: z.string(),
  baseUrl: z.string().url(),
  apiKey: z.string(),
  models: z.array(modelEntrySchema).min(1),
  headers: z.record(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
  protocol: z.enum(["openai", "anthropic"]).optional(),
});
```

And to the `PaidProviderConfig` interface (it's `z.infer`-derived, so it picks up automatically — but if the interface is hand-written, add `protocol?: "openai" | "anthropic"`).

- [ ] **Step 6: Modify `src/strategy.ts` `paidToMerged`**

Change the `type` field to depend on `protocol`:

```ts
function paidToMerged(p: PaidProviderConfig, band: [number, number]): MergedProvider {
  const type: MergedProvider["type"] = p.protocol === "anthropic" ? "anthropic-messages" : "openai-compatible";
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
```

- [ ] **Step 7: Modify `src/index.ts`**

Add to the re-exports from `free-llm-router`:

```ts
export type { ObjectRequest, ObjectResponse } from "free-llm-router";
```

- [ ] **Step 8: Run test to verify it passes**

Run: `npm test -- src/tests/strategy.test.ts`
Expected: PASS (7 existing + 2 new = 9).

- [ ] **Step 9: Run full suite + lint + build**

Run: `npm test && npm run check && npm run build`
Expected: all green; build emits dist.

- [ ] **Step 10: Commit**

```bash
git add src/config.ts src/strategy.ts src/index.ts src/tests/strategy.test.ts
git commit -m "feat: protocol field for anthropic paid providers; re-export object types

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 8: Verify script covering wechat-monitor usage patterns

**Repo:** `/Users/ym/Documents/projects/llm-router`

**Files:**
- Create: `scripts/verify-wechat-usage.mjs`

**Interfaces:**
- Consumes: `createUnifiedRouter` from `./dist/index.js`; free-llm-router's `AnthropicMessagesProvider` path via llm-router config.

- [ ] **Step 1: Create `scripts/verify-wechat-usage.mjs`**

```js
// Verifies llm-router covers wechat-monitor's three LLM usage patterns.
// Uses mocked fetch — no real network. Run after `npm run build`.
import { createUnifiedRouter } from "../dist/index.js";

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    category: { type: "string" },
    is_ad: { type: "boolean" },
    ad_reason: { type: "string" },
    summary: { type: "string" },
  },
  required: ["category", "is_ad", "summary"],
};

globalThis.fetch = async (url, init) => {
  const u = url.toString();
  const body = init?.body ? JSON.parse(init.body) : {};

  // Anthropic endpoint
  if (u.endsWith("/v1/messages")) {
    // structured-output request has tools
    if (body.tools) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "msg_1",
          model: body.model,
          content: [{ type: "tool_use", id: "tu_1", name: body.tools[0].name, input: { category: "AI", is_ad: false, ad_reason: "", summary: "这是一篇关于 LLM 路由的文章摘要。" } }],
          usage: { input_tokens: 50, output_tokens: 30 },
        }),
      };
    }
    // free-text chat
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: "msg_2",
        model: body.model,
        content: [{ type: "text", text: "## 深度综述\n\n今天有 3 篇文章聚焦 LLM 编排层……" }],
        usage: { input_tokens: 200, output_tokens: 400 },
      }),
    };
  }

  // OpenAI-compatible endpoint (for the OpenAI object() check)
  if (u.endsWith("/chat/completions")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: "cc_1",
        model: body.model,
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "c1", type: "function", function: { name: body.tools?.[0]?.function?.name ?? "structured_output", arguments: JSON.stringify({ tags: ["AI", "router"] }) } }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    };
  }

  return { ok: false, status: 404, json: async () => ({}), text: async () => "no mock" };
};

process.env.ANTHROPIC_PAID_KEY = "fake-anthropic";
process.env.OPENROUTER_KEY = "fake-or";

let pass = 0;
const fail = [];
function check(name, cond) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail.push(name); console.log(`  ❌ ${name}`); }
}

const router = createUnifiedRouter({
  strategy: "paid-only",
  paid: [
    {
      name: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "env/ANTHROPIC_PAID_KEY",
      models: [{ id: "claude-sonnet-4-6", qualityScore: 0.95 }],
      protocol: "anthropic",
    },
    {
      name: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "env/OPENROUTER_KEY",
      models: [{ id: "gpt-4o-mini", qualityScore: 0.8 }],
      protocol: "openai",
    },
  ],
});

console.log("\n=== ① 结构化摘要 (router.object, Anthropic tool-use) ===");
const obj = await router.object({
  model: "claude-sonnet-4-6",
  messages: [{ role: "user", content: "标题:LLM 路由\n正文:……" }],
  maxTokens: 300,
  schema: SUMMARY_SCHEMA,
  schemaName: "summary",
});
check("返回对象有 category", obj.object?.category === "AI");
check("返回对象有 is_ad", obj.object?.is_ad === false);
check("返回对象有 summary", typeof obj.object?.summary === "string");

console.log("\n=== ② 自由文本综述 (router.chat, Anthropic messages, long maxTokens) ===");
const text = await router.chat({
  model: "claude-sonnet-4-6",
  messages: [{ role: "user", content: "写一份今天的深度综述" }],
  maxTokens: 4000,
  timeoutMs: 120000,
});
check("返回 markdown 综述", text.content.includes("综述"));

console.log("\n=== ③ OpenAI 路径结构化输出 (router.object, tool-calling) ===");
const obj2 = await router.object({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "打标签" }],
  maxTokens: 100,
  schema: { type: "object", properties: { tags: { type: "array", items: { type: "string" } } } },
});
check("OpenAI 路径返回对象", Array.isArray(obj2.object?.tags));

console.log(`\n结果: ${pass} 通过, ${fail.length} 失败`);
process.exit(fail.length ? 1 : 0);
```

- [ ] **Step 2: Run the verify script**

Run: `node scripts/verify-wechat-usage.mjs`
Expected: prints three sections, all checks ✅, ends with `结果: 7 通过, 0 失败`, exit 0.

- [ ] **Step 3: Run full suite (ensure nothing regressed)**

Run: `npm test && npm run check`
Expected: green.

- [ ] **Step 4: Commit**

```bash
git add scripts/verify-wechat-usage.mjs
git commit -m "test: add verify script covering wechat-monitor LLM usage patterns

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:**
- spec §5 A1 types → Task 1 ✓
- spec §5 A2 AnthropicMessagesProvider → Task 2 ✓
- spec §5 A3 OpenAI object() → Task 3 ✓
- spec §5 A4 config anthropic-messages → Task 4 ✓
- spec §5 A5 router.object() → Task 5 ✓
- spec §5 A6 index exports → Task 6 ✓
- spec §5 B1/B2/B3/B4 llm-router protocol + passthrough → Task 7 ✓
- spec §5 C verify script → Task 8 ✓
- spec §7 errors (ProviderError on missing tool_use / bad JSON) → Tasks 2, 3 ✓
- spec §8 tests per provider + router + config → Tasks 1–5 ✓
- spec §9 boundary (llm-router only public exports) → Task 7 imports only from `free-llm-router` root ✓
- spec §10 zod→JSON-Schema decision → Global Constraints + verify script uses bare JSON Schema ✓

**Placeholder scan:** No TBD/TODO. Each code step has full code. (Task 2 Step 4 contains an explicit "fix the duplicate constructor" instruction with the exact correction — this is intentional guidance, not a placeholder; the implementer must produce a single valid constructor. The plan flags this loudly.)

**Type consistency:**
- `ObjectRequest` / `ObjectResponse` defined Task 1, used Tasks 2/3/5/7 — names match.
- `AnthropicMessagesProvider` / `AnthropicProviderOptions` defined Task 2, exported Task 6, consumed Task 7 — match.
- `PaidProviderConfig.protocol` added Task 7, read in `paidToMerged` Task 7 — match.
- `MergedProvider["type"]` includes `"anthropic-messages"` — verify Task 7's `paidToMerged` cast target is valid against `MergedProvider` defined in llm-router's `src/strategy.ts` (it includes both `openai-compatible` and `anthropic-messages` in its type union per the original plan). If `MergedProvider` in the current code only lists `openai-compatible`, Task 7 must also extend the `MergedProvider.type` union to include `"anthropic-messages"`. **Action: Task 7 Step 6 must ensure `MergedProvider["type"]` includes `"anthropic-messages"`** — added as an explicit note below.

**Task 7 Step 6 addendum (must do):** Before the test in Step 3 passes, confirm `MergedProvider`'s `type` field in `src/strategy.ts` is `type: "openai-compatible" | "cloudflare-workers-ai"` — it currently does NOT include `"anthropic-messages"`. Add `"anthropic-messages"` to that union, otherwise `paidToMerged`'s `const type: MergedProvider["type"]` assignment won't typecheck. This is a one-line type widening, part of Task 7.
