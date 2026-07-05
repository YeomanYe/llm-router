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

Note: tiers are derived by free-llm-router from each model's qualityScore/contextWindow/capabilities; pick the tier that matches your declared models (e.g. medium-1) rather than assuming high-1.

## CLI

```bash
npm run build
./dist/cli.js chat "summarize this" --config unified.config.json --tier high-1
./dist/cli.js ping   # prints the count of models discovered/declared by the router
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
