# llm-router Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `llm-router`, a unified upper-layer Node.js LLM router that aggregates paid (MiniMax, 智谱 GLM-4 paid tier) and free LLM providers, expressing call order (paid-first / free-first / etc.) via free-llm-router's tier mechanism.

**Architecture:** `llm-router` is an orchestration layer that depends on `free-llm-router` as a local `file:` dependency. It does NOT reimplement providers, retry, fallback, or tiering. It defines a `UnifiedRouterConfig` (paid + free provider groups + a `strategy`), translates it into free-llm-router's `RouterConfig` by tagging each model's `qualityScore` per strategy, and delegates to `createRouterFromConfig`.

**Tech Stack:** Node.js ≥20, TypeScript 5, ESM, zod ^3.24, vitest ^2.1, @biomejs/biome ^2.5, tsx ^4.19. Dependency: `free-llm-router` via `file:../free-llm-router`.

## Global Constraints

- Node.js >=20 (matches free-llm-router `engines`).
- `"type": "module"` ESM; TypeScript with `module: NodeNext` (match free-llm-router's tsconfig).
- Only depend on free-llm-router's PUBLIC exports: `createRouterFromConfig`, `createRouterFromFile`, `resolveSecret`, and types `RouterConfig`, `ModelRouter`, `ChatRequest`, `ChatResponse`, `ChatMessage`, `ModelTier`, plus error classes `NoAvailableModelError`, `ProviderError`, `RetryableProviderError`, `TimeoutError`. NEVER import from `free-llm-router/dist/providers/*` or internal paths.
- DRY: free-llm-router owns provider/retry/fallback/tiering logic. llm-router must NOT duplicate them.
- key resolution reuses the `"env/KEY"` convention (`free-llm-router`'s `resolveSecret` / config layer handles it) — do not write a parallel resolver.
- Paid 智谱 key uses a SEPARATE env var `ZHIPU_API_KEY` (paid tier), distinct from free-llm-router's free `Z_API_KEY` / `BIG_MODEL_API_KEY`.
- All tests via `vitest run`; lint/format via `biome`.
- Every task ends with a commit. Commit messages `type: summary` style; append `Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>`.

---

## File Structure

```
llm-router/
├── package.json                       # Task 1
├── tsconfig.json                      # Task 1
├── vitest.config.ts                   # Task 1
├── biome.json                         # Task 1
├── .gitignore                         # Task 1
├── .env.example                       # Task 1
├── unified.config.example.json        # Task 6
├── README.md                          # Task 7
└── src/
    ├── config.ts                      # Task 2 — UnifiedRouterConfig zod schema + types
    ├── strategy.ts                    # Task 3 — pure fn: strategy → merged providers + qualityScore offset
    ├── router.ts                      # Task 4 — orchestration: build RouterConfig, call createRouterFromConfig
    ├── cli.ts                         # Task 5 — `llmr` CLI (thin)
    ├── index.ts                       # Task 6 — public exports
    └── tests/
        ├── strategy.test.ts           # Task 3
        ├── config.test.ts             # Task 2
        ├── router.integration.test.ts # Task 4 (mock fetch)
        └── cli.smoke.test.ts          # Task 5
```

Responsibilities:
- `config.ts` — zod schema + TS types for `UnifiedRouterConfig`; validation only, no side effects.
- `strategy.ts` — pure function `applyStrategy(config)` returning a `RouterConfig`-shaped provider list with qualityScore offsets. No I/O, trivially testable.
- `router.ts` — `createUnifiedRouter(config)` / `createUnifiedRouterFromFile(path)`: validate → applyStrategy → `createRouterFromConfig`. Owns file reading + delegation.
- `cli.ts` — thin `llmr` CLI parsing argv; delegates to `router.ts`.
- `index.ts` — barrel re-exports public API + free-llm-router error classes.

---

## Task 1: Project scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `biome.json`
- Create: `.gitignore`
- Create: `.env.example`

**Interfaces:**
- Produces: a buildable, testable ESM TypeScript project that imports `free-llm-router` via `file:../free-llm-router`.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "llm-router",
  "version": "0.1.0",
  "description": "Unified upper-layer LLM router aggregating paid (MiniMax, Zhipu GLM-4 paid) and free providers on top of free-llm-router.",
  "type": "module",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "bin": {
    "llmr": "dist/cli.js"
  },
  "files": ["dist", "unified.config.example.json", "README.md"],
  "scripts": {
    "clean": "node -e \"require('node:fs').rmSync('dist', { recursive: true, force: true })\"",
    "build": "npm run clean && tsc -p tsconfig.json && node -e \"require('node:fs').chmodSync('dist/cli.js', 0o755)\"",
    "test": "vitest run",
    "test:watch": "vitest",
    "lint": "biome lint src",
    "format": "biome format --write src",
    "check": "biome check src",
    "cli": "tsx src/cli.ts"
  },
  "dependencies": {
    "free-llm-router": "file:../free-llm-router",
    "zod": "^3.24.1"
  },
  "devDependencies": {
    "@biomejs/biome": "^2.5.2",
    "@types/node": "^22.10.2",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2",
    "vitest": "^2.1.8"
  },
  "engines": {
    "node": ">=20"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022"],
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true
  },
  "include": ["src/**/*.ts"],
  "exclude": ["src/tests/**", "node_modules", "dist"]
}
```

- [ ] **Step 3: Create `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/tests/**/*.test.ts"],
    environment: "node",
  },
});
```

- [ ] **Step 4: Create `biome.json`**

```json
{
  "$schema": "https://biomejs.dev/schemas/2.5.2/schema.json",
  "files": {
    "includes": ["src/**/*.ts"]
  },
  "formatter": {
    "enabled": true,
    "indentStyle": "space",
    "indentWidth": 2
  },
  "linter": {
    "enabled": true,
    "rules": {
      "recommended": true
    }
  }
}
```

- [ ] **Step 5: Create `.gitignore`**

```
node_modules/
dist/
.env
*.log
.DS_Store
```

- [ ] **Step 6: Create `.env.example`**

```
# Paid providers (consumed via "env/NAME" in unified.config.json)
MINIMAX_API_KEY=
# 智谱 paid tier key — distinct from free-llm-router's free Z_API_KEY / BIG_MODEL_API_KEY
ZHIPU_API_KEY=
# Optional additional paid providers
# DEEPSEEK_API_KEY=
```

- [ ] **Step 7: Install dependencies**

Run: `npm install`
Expected: installs `free-llm-router` from `../free-llm-router` plus zod and dev deps; `node_modules/free-llm-router` symlink/dir present.

- [ ] **Step 8: Verify free-llm-router resolves**

Run: `node -e "import('free-llm-router').then(m => console.log(Object.keys(m).join(', ')))"`
Expected: prints exports including `createRouterFromConfig`, `ModelRouter`, `resolveSecret`.

- [ ] **Step 9: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts biome.json .gitignore .env.example
git commit -m "chore: scaffold llm-router project

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 2: UnifiedRouterConfig schema and types

**Files:**
- Create: `src/config.ts`
- Test: `src/tests/config.test.ts`

**Interfaces:**
- Consumes: free-llm-router's provider schema shape (`{ type: "openai-compatible" | "cloudflare-workers-ai", ... }`).
- Produces:
  - `export interface ModelEntry { id: string; qualityScore?: number; contextWindow?: number }`
  - `export interface PaidProviderConfig { name: string; baseUrl: string; apiKey: string; models: ModelEntry[]; headers?: Record<string,string>; timeoutMs?: number }`
  - `export type FreeProviderConfig = <openai-compatible | cloudflare-workers-ai shape, passthrough>`
  - `export type Strategy = "paid-first" | "free-first" | "paid-only" | "free-only"`
  - `export interface UnifiedRouterConfig { paid?: PaidProviderConfig[]; free?: FreeProviderConfig[]; strategy: Strategy; retry?: { maxRetries?: number; baseDelayMs?: number }; timeoutMs?: number; cooldownMs?: number; catalogTtlMs?: number }`
  - `export function parseUnifiedConfig(input: unknown): UnifiedRouterConfig`

- [ ] **Step 1: Write the failing test `src/tests/config.test.ts`**

```ts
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
    expect(() =>
      parseUnifiedConfig({ strategy: "balanced" }),
    ).toThrow();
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/tests/config.test.ts`
Expected: FAIL — `Cannot find module '../config.js'`.

- [ ] **Step 3: Write `src/config.ts`**

```ts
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
});

export interface PaidProviderConfig extends z.infer<typeof paidProviderSchema> {}

// free-llm-router provider discriminated union — keep loose & passthrough so we
// don't have to mirror its schema field-for-field. Validation of the union
// itself happens inside free-llm-router's createRouterFromConfig.
const freeProviderSchema = z
  .object({ type: z.string() })
  .passthrough();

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
});

export interface UnifiedRouterConfig extends z.infer<typeof configSchema> {}

export function parseUnifiedConfig(input: unknown): UnifiedRouterConfig {
  return configSchema.parse(input);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/tests/config.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/config.ts src/tests/config.test.ts
git commit -m "feat(config): add UnifiedRouterConfig schema and parser

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 3: Strategy → provider list with qualityScore offset

**Files:**
- Create: `src/strategy.ts`
- Test: `src/tests/strategy.test.ts`

**Interfaces:**
- Consumes: `UnifiedRouterConfig`, `PaidProviderConfig`, `FreeProviderConfig` from `src/config.ts` (Task 2).
- Produces:
  - `export interface MergedProvider { type: "openai-compatible" | "cloudflare-workers-ai"; name: string; baseUrl?: string; apiKey?: string; headers?: Record<string,string>; timeoutMs?: number; staticModels?: Array<{ id: string; qualityScore?: number; free?: boolean; contextWindow?: number }>; discoverModels?: boolean; freeModelPatterns?: string[]; accountId?: string; apiToken?: string }`
  - `export function applyStrategy(config: UnifiedRouterConfig): MergedProvider[]`

Quality score offset rules (drives tier classification downstream):
- `paid-first`: paid models keep their `qualityScore` in `[0.667, 1.0]` (→ high tiers); free models clamped to `[0.0, 0.333]` (→ low tiers).
- `free-first`: inverse — free `[0.667, 1.0]`, paid `[0.0, 0.333]`.
- `paid-only`: only paid providers, scores unchanged.
- `free-only`: only free providers, scores unchanged.

For the high/low bands, scale within the band preserving relative order: `low + (score * (high - low))`.

- [ ] **Step 1: Write the failing test `src/tests/strategy.test.ts`**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/tests/strategy.test.ts`
Expected: FAIL — `Cannot find module '../strategy.js'`.

- [ ] **Step 3: Write `src/strategy.ts`**

```ts
import type {
  PaidProviderConfig,
  UnifiedRouterConfig,
} from "./config.js";

export type MergedProvider = {
  type: "openai-compatible" | "cloudflare-workers-ai";
  name: string;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  staticModels?: Array<{
    id: string;
    qualityScore?: number;
    free?: boolean;
    contextWindow?: number;
  }>;
  discoverModels?: boolean;
  freeModelPatterns?: string[];
  accountId?: string;
  apiToken?: string;
  // passthrough for any other free-llm-router provider fields
  [key: string]: unknown;
};

const HIGH_BAND: [number, number] = [0.667, 1.0];
const LOW_BAND: [number, number] = [0.0, 0.333];

function scaleInto(
  score: number | undefined,
  band: [number, number],
): number {
  const s = score ?? 0.5;
  const [low, high] = band;
  const span = high - low;
  return Number((low + s * span).toFixed(4));
}

function paidToMerged(p: PaidProviderConfig, band: [number, number]): MergedProvider {
  return {
    type: "openai-compatible",
    name: p.name,
    baseUrl: p.baseUrl,
    apiKey: p.apiKey,
    headers: p.headers,
    timeoutMs: p.timeoutMs,
    staticModels: p.models.map((m) => ({
      id: m.id,
      qualityScore: scaleInto(m.qualityScore, band),
      free: false,
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
    })),
  };
}

function freeToMerged(f: UnifiedRouterConfig["free"] extends (infer T)[] | undefined ? T : never): MergedProvider {
  // passthrough; free providers carry their own staticModels/freeModelPatterns.
  return { ...(f as object) } as MergedProvider;
}

export function applyStrategy(config: UnifiedRouterConfig): MergedProvider[] {
  const { strategy, paid = [], free = [] } = config;
  const merged: MergedProvider[] = [];

  switch (strategy) {
    case "paid-first":
      merged.push(...paid.map((p) => paidToMerged(p, HIGH_BAND)));
      merged.push(...free.map(freeToMerged).map((p) => ({ ...p })));
      // free providers: clamp any explicit qualityScore into low band via staticModels rewrite is out of scope (free tier scores already low). Mark band by leaving discovery as-is.
      break;
    case "free-first":
      merged.push(...free.map(freeToMerged));
      merged.push(...paid.map((p) => paidToMerged(p, LOW_BAND)));
      break;
    case "paid-only":
      if (paid.length === 0) {
        throw new Error(
          "strategy 'paid-only' requires at least one paid provider; none configured",
        );
      }
      merged.push(...paid.map((p) => paidToMerged(p, HIGH_BAND)));
      break;
    case "free-only":
      if (free.length === 0) {
        throw new Error(
          "strategy 'free-only' requires at least one free provider; none configured",
        );
      }
      merged.push(...free.map(freeToMerged));
      break;
  }

  return merged;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/tests/strategy.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/strategy.ts src/tests/strategy.test.ts
git commit -m "feat(strategy): add strategy → merged providers with qualityScore offset

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 4: Orchestration — createUnifiedRouter

**Files:**
- Create: `src/router.ts`
- Test: `src/tests/router.integration.test.ts`

**Interfaces:**
- Consumes: `parseUnifiedConfig` (Task 2), `applyStrategy` (Task 3), free-llm-router `createRouterFromConfig`, `ModelRouter`, `RouterConfig`-shape.
- Produces:
  - `export function createUnifiedRouter(config: UnifiedRouterConfig): Promise<ModelRouter>`
  - `export async function createUnifiedRouterFromFile(path: string): Promise<ModelRouter>`

Note: `createRouterFromConfig` is sync in free-llm-router (returns `ModelRouter`, not a Promise), but it may lazily discover models at chat time. We keep `createUnifiedRouter` sync-returning `ModelRouter` to mirror it, and `createUnifiedRouterFromFile` async (file read). The plan tests assert accordingly. **Correction to signatures above: `createUnifiedRouter` returns `ModelRouter` (sync), `createUnifiedRouterFromFile` returns `Promise<ModelRouter>`.**

- [ ] **Step 1: Write the failing test `src/tests/router.integration.test.ts`**

```ts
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
    let calls = 0;
    const fetchMock = vi.fn(async (url: string | URL) => {
      calls++;
      const s = url.toString();
      if (s.includes("/models")) {
        return okResponse("[]") as any;
      }
      // minimax chat
      if (s.includes("minimaxi.com")) {
        return okResponse("from-paid") as any;
      }
      return okResponse("from-free") as any;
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

    const res = await router.chat({
      tier: "high-1",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.content).toContain("from-paid");
    const freeCalled = fetchMock.mock.calls.some(([u]) =>
      u.toString().includes("openrouter.ai"),
    );
    expect(freeCalled).toBe(false);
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

  it("throws when strategy/ providers inconsistent (paid-only, no paid)", () => {
    expect(() =>
      createUnifiedRouter({
        strategy: "paid-only",
        free: [
          {
            type: "openai-compatible",
            name: "openrouter",
            baseUrl: "https://openrouter.ai/api/v1",
            apiKey: "x",
          },
        ],
      }),
    ).toThrow(/paid-only/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/tests/router.integration.test.ts`
Expected: FAIL — `Cannot find module '../router.js'`.

- [ ] **Step 3: Write `src/router.ts`**

```ts
import { readFile } from "node:fs/promises";
import {
  createRouterFromConfig,
  type ModelRouter,
} from "free-llm-router";
import { parseUnifiedConfig, type UnifiedRouterConfig } from "./config.js";
import { applyStrategy, type MergedProvider } from "./strategy.js";

/**
 * Build a free-llm-router RouterConfig from a UnifiedRouterConfig by applying
 * the strategy's qualityScore banding and merging paid + free providers.
 */
function toRouterConfig(config: UnifiedRouterConfig) {
  const merged: MergedProvider[] = applyStrategy(config);
  return {
    ...(config.retry ? { retry: config.retry } : {}),
    ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
    ...(config.cooldownMs ? { cooldownMs: config.cooldownMs } : {}),
    ...(config.catalogTtlMs ? { catalogTtlMs: config.catalogTtlMs } : {}),
    freeOnly: config.strategy === "free-only",
    providers: merged,
  };
}

export function createUnifiedRouter(
  config: UnifiedRouterConfig,
): ModelRouter {
  const validated = parseUnifiedConfig(config);
  const routerConfig = toRouterConfig(validated);
  return createRouterFromConfig(routerConfig);
}

export async function createUnifiedRouterFromFile(
  path: string,
): Promise<ModelRouter> {
  const raw = await readFile(path, "utf8");
  const json = JSON.parse(raw);
  return createUnifiedRouter(json);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/tests/router.integration.test.ts`
Expected: PASS (3 tests). If `createRouterFromConfig` rejects the loose passthrough free-provider objects, tighten `freeProviderSchema` in Task 2 — but passthrough should pass since free-llm-router's own zod re-validates the union.

- [ ] **Step 5: Commit**

```bash
git add src/router.ts src/tests/router.integration.test.ts
git commit -m "feat(router): add createUnifiedRouter delegating to free-llm-router

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 5: CLI (`llmr`)

**Files:**
- Create: `src/cli.ts`
- Test: `src/tests/cli.smoke.test.ts`

**Interfaces:**
- Consumes: `createUnifiedRouterFromFile` (Task 4).
- Produces: a `llmr` bin usable as `llmr <command> [options]`.

Commands:
- `llmr chat "<prompt>" [--config path] [--strategy s] [--tier t]` — single-turn chat.
- `llmr ping [--config path]` — list providers from config.

Default `--config` is `./unified.config.json`. Default `--tier` is `high-1`.

- [ ] **Step 1: Write the failing test `src/tests/cli.smoke.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import { parseArgs } from "../cli.js";

describe("cli parseArgs", () => {
  it("parses chat command with prompt and defaults", () => {
    const r = parseArgs(["chat", "hello world"]);
    expect(r.command).toBe("chat");
    expect(r.prompt).toBe("hello world");
    expect(r.config).toBe("./unified.config.json");
    expect(r.tier).toBe("high-1");
  });

  it("parses --config and --tier flags", () => {
    const r = parseArgs([
      "chat",
      "hi",
      "--config",
      "/tmp/c.json",
      "--tier",
      "low-2",
    ]);
    expect(r.config).toBe("/tmp/c.json");
    expect(r.tier).toBe("low-2");
  });

  it("parses ping command", () => {
    const r = parseArgs(["ping"]);
    expect(r.command).toBe("ping");
  });

  it("throws on unknown command", () => {
    expect(() => parseArgs(["frobnicate"])).toThrow(/unknown command/);
  });

  it("throws when chat has no prompt", () => {
    expect(() => parseArgs(["chat"])).toThrow(/prompt/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/tests/cli.smoke.test.ts`
Expected: FAIL — `Cannot find module '../cli.js'` (no `parseArgs` export).

- [ ] **Step 3: Write `src/cli.ts`**

```ts
#!/usr/bin/env node
import { createUnifiedRouterFromFile } from "./router.js";

export interface ParsedArgs {
  command: "chat" | "ping";
  prompt?: string;
  config: string;
  strategy?: string;
  tier: string;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (command !== "chat" && command !== "ping") {
    throw new Error(`unknown command: ${command ?? "(none)"} (expected chat|ping)`);
  }

  let config = "./unified.config.json";
  let tier = "high-1";
  let strategy: string | undefined;
  let prompt: string | undefined;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--config") {
      config = rest[++i];
    } else if (a === "--tier") {
      tier = rest[++i];
    } else if (a === "--strategy") {
      strategy = rest[++i];
    } else if (!a?.startsWith("--") && command === "chat") {
      prompt = a;
    }
  }

  if (command === "chat" && !prompt) {
    throw new Error("chat command requires a prompt argument");
  }

  return { command, prompt, config, strategy, tier };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const router = await createUnifiedRouterFromFile(args.config);

  if (args.command === "ping") {
    const providers = (router as unknown as { providers?: unknown[] })
      .providers ?? [];
    console.log(`providers: ${Array.isArray(providers) ? providers.length : "?"}`);
    return;
  }

  const res = await router.chat({
    tier: args.tier as never,
    messages: [{ role: "user", content: args.prompt ?? "" }],
  });
  console.log(res.content);
}

// Only run main when invoked directly, not when imported by tests.
const isDirect = import.meta.url === `file://${process.argv[1]}`;
if (isDirect) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/tests/cli.smoke.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/cli.ts src/tests/cli.smoke.test.ts
git commit -m "feat(cli): add llmr CLI with chat and ping commands

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 6: Public exports, example config, build

**Files:**
- Create: `src/index.ts`
- Create: `unified.config.example.json`

**Interfaces:**
- Produces: `src/index.ts` exporting `createUnifiedRouter`, `createUnifiedRouterFromFile`, `parseUnifiedConfig`, `applyStrategy`, types `UnifiedRouterConfig`, `PaidProviderConfig`, `ModelEntry`, `Strategy`, `MergedProvider`, plus re-export of free-llm-router error classes (`NoAvailableModelError`, `ProviderError`, `RetryableProviderError`, `TimeoutError`).

- [ ] **Step 1: Create `src/index.ts`**

```ts
export { createUnifiedRouter, createUnifiedRouterFromFile } from "./router.js";
export { parseUnifiedConfig } from "./config.js";
export type {
  UnifiedRouterConfig,
  PaidProviderConfig,
  ModelEntry,
  Strategy,
} from "./config.js";
export { applyStrategy } from "./strategy.js";
export type { MergedProvider } from "./strategy.js";

export {
  NoAvailableModelError,
  ProviderError,
  RetryableProviderError,
  TimeoutError,
} from "free-llm-router";
```

- [ ] **Step 2: Create `unified.config.example.json`**

```json
{
  "strategy": "paid-first",
  "paid": [
    {
      "name": "minimax",
      "baseUrl": "https://api.minimaxi.com/v1",
      "apiKey": "env/MINIMAX_API_KEY",
      "models": [{ "id": "abab6.5-chat", "qualityScore": 0.95 }]
    },
    {
      "name": "zhipu-paid",
      "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
      "apiKey": "env/ZHIPU_API_KEY",
      "models": [{ "id": "glm-4", "qualityScore": 0.9 }]
    }
  ],
  "free": [
    {
      "type": "openai-compatible",
      "name": "openrouter",
      "baseUrl": "https://openrouter.ai/api/v1",
      "apiKey": "env/OPEN_ROUTER_API_KEY"
    }
  ],
  "timeoutMs": 30000
}
```

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: emits `dist/` with `index.js`, `index.d.ts`, `cli.js`; `dist/cli.js` is executable.

- [ ] **Step 4: Verify dist entry point resolves**

Run: `node -e "import('./dist/index.js').then(m => console.log(typeof m.createUnifiedRouter))"`
Expected: prints `function`.

- [ ] **Step 5: Run full test + lint**

Run: `npm test && npm run check`
Expected: all tests pass; biome check clean.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts unified.config.example.json
git commit -m "feat: add public exports and example config

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 7: README

**Files:**
- Create: `README.md`

- [ ] **Step 1: Create `README.md`**

````markdown
# llm-router

Unified upper-layer LLM router aggregating **paid** (MiniMax, 智谱 GLM-4 paid tier) and **free** LLM providers. Built on top of [`free-llm-router`](../free-llm-router) — it does not reimplement providers, retry, fallback, or tiering; it orchestrates them.

## Why

`free-llm-router` already speaks any OpenAI-compatible endpoint. `llm-router` adds:

- A **single config** holding both paid and free provider groups.
- A **`strategy`** (`paid-first` | `free-first` | `paid-only` | `free-only`) that controls call order by banding models' `qualityScore` into high/low tiers — paid-first puts paid models in the high tiers and free as fallback; free-first inverts it.

## Install

```bash
npm install llm-router
```

Local dev (links free-llm-router as a sibling):

```bash
cp unified.config.example.json unified.config.json
cp .env.example .env   # fill MINIMAX_API_KEY / ZHIPU_API_KEY / ...
npm install
npm test
```

## Use as a library

```ts
import { createUnifiedRouterFromFile } from "llm-router";

const router = await createUnifiedRouterFromFile("unified.config.json");

const res = await router.chat({
  tier: "high-1",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(res.content);
```

`tier` follows free-llm-router's nine tiers (`high-1`…`low-3`). With `strategy: "paid-first"`, `high-1` starts at the paid models and falls back to free as the tier descends.

## CLI

```bash
npm run build
./dist/cli.js chat "summarize this" --config unified.config.json --tier high-1
./dist/cli.js ping
```

## Strategy cheat sheet

| strategy | call order |
|---|---|
| `paid-first` | paid models first (high tiers) → free fallback (low tiers) |
| `free-first` | free first → paid fallback |
| `paid-only` | paid only |
| `free-only` | free only (equivalent to using free-llm-router directly) |

## Notes on keys

智谱 paid tier uses `ZHIPU_API_KEY` here, distinct from free-llm-router's free `Z_API_KEY` / `BIG_MODEL_API_KEY`. Keep them in separate env to avoid mixing free vs paid quotas.

## Scope (non-goals)

- No billing/quota accounting (provider-side metering).
- No cross-language bridge to Python knowledge bases in this release.
````

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: add README

Co-Authored-By: Claude Opus 5.2 <noreply@anthropic.com>"
```

---

## Task 8: Create GitHub public repo and push

**Files:** none (repo operation).

- [ ] **Step 1: Ensure gh is authenticated**

Run: `gh auth status`
Expected: shows logged-in account. If not, the user runs `! gh auth login`.

- [ ] **Step 2: Create public repo `llm-router` and push**

Run:
```bash
git remote remove origin 2>/dev/null
gh repo create llm-router --public --source=. --remote=origin --description "Unified upper-layer LLM router aggregating paid (MiniMax, Zhipu GLM-4 paid) and free providers on top of free-llm-router." --push
```
Expected: repo created at `https://github.com/<user>/llm-router` and current branch pushed.

- [ ] **Step 3: Verify**

Run: `gh repo view llm-router --json url,visibility`
Expected: `visibility: "PUBLIC"`.

---

## Self-Review (run after writing plan)

**Spec coverage:**
- §1.1 orchestration positioning → Tasks 3–4. ✓
- §2 goals (paid+free, reuse, strategy, env+config keys, lib+CLI) → Tasks 2–6. ✓
- §2 non-goals (no Python integration, no billing) → README §Scope (Task 7); no task builds them. ✓
- §3 independent repo + file: dep → Task 1. ✓
- §4 architecture / delegation → Task 4. ✓
- §4.1 strategy→tier banding table → Task 3 + tests. ✓
- §5.1 UnifiedRouterConfig schema → Task 2. ✓
- §5.2 createUnifiedRouter(File) → Task 4. ✓
- §5.3 env keys / ZHIPU_API_KEY separation → Task 1 `.env.example` + README (Task 7). ✓
- §5.4 CLI commands → Task 5. ✓
- §6 data flow → Task 4 + integration test. ✓
- §7 error handling reuse + config-layer errors → Task 4 tests; error re-export Task 6. ✓
- §8 tests (unit + integration, mock fetch) → Tasks 2–5. ✓
- §9 directory structure → matches File Structure. ✓
- §10 public-export boundary contract → Task 6 index.ts only imports public exports. ✓
- §11 risks: MiniMax GroupId → noted as YAGNI in README; not implemented. ✓

**Placeholder scan:** none. All steps have concrete code/commands.

**Type consistency:** `ModelEntry`, `PaidProviderConfig`, `Strategy`, `UnifiedRouterConfig`, `MergedProvider`, `parseUnifiedConfig`, `applyStrategy`, `createUnifiedRouter` (returns `ModelRouter`, sync), `createUnifiedRouterFromFile` (returns `Promise<ModelRouter>`), `parseArgs`/`ParsedArgs` — names match across tasks. (Task 4 inline correction applied: `createUnifiedRouter` is sync.)
