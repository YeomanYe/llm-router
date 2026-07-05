# llm-router 设计稿

- 日期：2026-07-05
- 状态：草案（待评审）
- 关联项目：`../free-llm-router`（依赖）、`../llm-local-library`（潜在消费方）

## 1. 背景与动机

现有两个相关项目：

- **`free-llm-router`**：配置驱动的 Node.js LLM 路由器，支持 OpenRouter / Groq / 智谱 Z.AI / Cloudflare Workers AI 等免费或低价 provider，核心能力是 tier 分级（`high-1`…`low-3`）、retry、跨 provider fallback。它通过 `createRouterFromConfig` / `createRouterFromFile` 暴露公开 API，并导出 `OpenAICompatibleProvider`、`ModelRouter` 等。
- **`llm-local-library`**：基于大模型的本地知识库问答系统（Python），当前用单一 OpenAI 兼容配置（`LLM_API_KEY` / `LLM_BASE_URL`）调模型。

需求：再做一个 `llm-router`，它**既能调用免费 LLM（复用 free-llm-router），又能调用付费大模型（MiniMax、智谱 GLM-4 付费档等）**，作为统一上层入口，并允许配置"先免费后付费"或"先付费后免费"。

### 1.1 关键发现（避免重复造轮子）

调研 `free-llm-router` 源码后确认：

1. `createRouterFromConfig` 的 `providers` 数组已支持**任意** `type: "openai-compatible"` 的 provider——只要配 `baseUrl` + `apiKey` + `staticModels`，就能接 MiniMax / 智谱付费档，无需写新代码。
2. `freeOnly` 配置项已能切换"只走免费"与"全走"。
3. tier 机制（`high-1`…`low-3`）天然能表达"模型质量/成本排序"。

**结论**：`llm-router` 的核心增量不是"新 provider 能力"，而是**编排**——把付费与免费混在同一套配置里，用 tier 表达顺序策略，给上层一个统一、语义清晰的入口，并补齐 `free-llm-router` 没有专门服务的"付费优先 / 成本/质量分层"场景。

## 2. 目标 / 非目标

### 目标

- 作为**统一上层入口**，聚合付费 + 免费 LLM。
- 复用 `free-llm-router` 作为免费子能力（依赖其公开 API，不改其源码）。
- 复用 `OpenAICompatibleProvider` 接入付费 provider（MiniMax、智谱 GLM-4 付费档等）。
- 复用 tier 机制表达调用顺序：付费优先（付费模型进 high 档）或免费优先（免费模型进 high 档），由配置决定。
- 既支持从环境变量读 key，也支持配置内 `env/KEY` 引用（沿用 free-llm-router 的解析约定）。
- 可作为库被 Node 项目 import，也可暴露 CLI。

### 非目标（YAGNI）

- 不重写 provider 抽象、retry、fallback、tier 引擎——全部复用。
- 不做计费/额度记账（key 自带额度，由 provider 侧计费）。
- 不在本期与 `llm-local-library`（Python）做跨语言集成——先做 Node 侧的 `llm-router`，知识库的接入留作后续子项目。
- 不做 monorepo 改造（见 §3）。

## 3. 仓库结构决策

**方案 A：独立仓库 + 依赖复用**（已选定）

- `free-llm-router` 零改动，继续作为独立可发布 npm 包。
- `llm-router` 作为新独立仓库，开发期用 `"free-llm-router": "file:../free-llm-router"` 依赖；待 free-llm-router 正式发布后切语义化版本号。
- 理由：`llm-router` 是 `free-llm-router` 公开 API 的**消费者**而非内部实现共享者；独立仓库边界清晰、生命周期解耦、零迁移成本。
- 单向迁移路径保留：未来若需共享内部代码，再升级为 monorepo（搬 packages/ + 加 workspace）是低成本单向操作。

## 4. 架构

```
            ┌──────────────────────────────────────────┐
上层调用方 ──▶│ llm-router（聚合层 / 编排）              │
（知识库、  │  - 顺序策略（tier 归档：付费档/免费档）    │
 CLI、库）  │  - 付费 provider 配置（MiniMax / 智谱…）  │
            │  - 统一入口 createUnifiedRouter(config)    │
            └───────────────┬──────────────────────────┘
                            │ 复用公开 API
                            ▼
            ┌──────────────────────────────────────────┐
            │ free-llm-router（不动）                  │
            │  OpenAICompatibleProvider / ModelRouter   │
            │  tier / retry / fallback                  │
            └──────────────────────────────────────────┘
```

`llm-router` 不持有自己的 provider 实现和路由引擎，它的工作是：

1. 解析一份**统一配置**（包含付费与免费两组 provider + 顺序策略）。
2. 把这份配置翻译成 `free-llm-router` 的 `RouterConfig`（二者 provider schema 一致，几乎直通）。
3. 调 `createRouterFromConfig` 得到 `ModelRouter`，原样返回/薄封装。

### 4.1 顺序策略如何落到 tier

tier 是 free-llm-router 既有的九档（`high-1/2/3`、`medium-1/2/3`、`low-1/2/3`），调用时 `router.chat({ tier })` 决定从哪一档起按 fallback 链往下走。

`llm-router` 的策略 = **如何把每个模型归入哪个 tier**，由配置驱动：

| 配置策略 | 含义 | tier 归档示例 |
|---|---|---|
| `paid-first` | 付费优先，免费兜底 | 付费模型 → `high-*`；免费模型 → `low-*` |
| `free-first` | 免费优先，付费兜底 | 免费模型 → `high-*`；付费模型 → `low-*` |
| `paid-only` | 仅付费 | 仅配付费 provider，全部归 high |
| `free-only` | 仅免费 | 仅配免费 provider（等价于直接用 free-llm-router） |

归档通过 `staticModels` 里给每个模型设 `qualityScore`（free-llm-router 已支持，用于 tier 自动归类与排序）实现，**不引入新概念**。

## 5. 组件

### 5.1 统一配置 schema（`src/config.ts`）

```ts
// llm-router 自己的、面向用户的配置；内部转成 free-llm-router 的 RouterConfig
interface UnifiedRouterConfig {
  // 付费 provider 组（OpenAI 兼容端点）
  paid?: PaidProviderConfig[];
  // 免费 provider 组（直接透传 free-llm-router 的 provider schema）
  free?: FreeProviderConfig[];
  // 顺序策略
  strategy: "paid-first" | "free-first" | "paid-only" | "free-only";
  // 全局参数（透传）
  retry?: { maxRetries?: number; baseDelayMs?: number };
  timeoutMs?: number;
  cooldownMs?: number;
  catalogTtlMs?: number;
}

interface PaidProviderConfig {
  name: string;            // 如 "minimax"、"zhipu-paid"
  baseUrl: string;         // 如 https://api.minimaxi.com/v1
  apiKey: string;          // 字面量或 "env/MINIMAX_API_KEY"
  models: ModelEntry[];    // 静态模型清单（id + qualityScore）
  headers?: Record<string, string>;
  timeoutMs?: number;
}

interface ModelEntry {
  id: string;              // 如 "abab6.5-chat"、"glm-4"
  qualityScore?: number;   // 0~1，参与 tier 归档与排序
  contextWindow?: number;
}
```

- `FreeProviderConfig` 直接复用 free-llm-router 的 provider discriminated union（`openai-compatible` | `cloudflare-workers-ai`），透传不重定义。
- 用 zod 校验（与 free-llm-router 一致）。

### 5.2 编排核心（`src/router.ts`）

```ts
export async function createUnifiedRouterFromFile(path: string): Promise<ModelRouter>;
export function createUnifiedRouter(config: UnifiedRouterConfig): ModelRouter;
```

职责：

1. 校验 `UnifiedRouterConfig`。
2. 根据 `strategy`，把 `paid` / `free` 两组 provider 合并、并给每个模型的 `qualityScore` 打上"档位偏移"（实现 paid-first / free-first）。
3. 组装成 free-llm-router 的 `RouterConfig`，调 `createRouterFromConfig`。
4. 返回 `ModelRouter`（直接复用，不包一层，避免无谓抽象）。

### 5.3 key 解析

完全沿用 free-llm-router 的 `"env/KEY"` 约定 + `process.env`。`llm-router` 自身的 `.env.example` 暴露：

```
MINIMAX_API_KEY=
ZHIPU_API_KEY=        # 智谱付费档（区别于 free-llm-router 的免费 Z_API_KEY/BIG_MODEL_API_KEY）
# DEEPSEEK_API_KEY=   # 可选扩展
```

知识库等消费方按需把这些 key 放进自己的环境，或由 `llm-router` 的 `.env` 加载。

### 5.4 CLI（`src/cli.ts`，薄）

提供一个 `llmr` 命令，支持：

- `llmr chat --strategy paid-first --tier high-1 "prompt"`
- `llmr chat --strategy free-first --tier high-1 "prompt"`
- `llmr ping`（探活所有 provider）

复用 free-llm-router 的 tier 概念，不新造命令语义。

## 6. 数据流（典型调用）

```
用户配置 unified.config.json
  └─▶ createUnifiedRouterFromFile
        ├─▶ zod 校验 UnifiedRouterConfig
        ├─▶ 按 strategy 计算 provider 列表 + 模型 qualityScore 档位偏移
        ├─▶ 组装 free-llm-router RouterConfig
        └─▶ createRouterFromConfig(...)  → ModelRouter

router.chat({ tier: "high-1", messages })
  └─▶ ModelRouter 内部：按 tier 选候选 → retry → fallback（全部 free-llm-router 既有逻辑）
```

## 7. 错误处理

- 直接复用 free-llm-router 的错误体系（`NoAvailableModelError` / `ProviderError` / `RetryableProviderError` / `TimeoutError`，均由其导出）。
- `llm-router` 自身只新增**配置层**错误：strategy 非法、strategy 与 provider 组冲突（如 `paid-only` 但没配 `paid`）、key 缺失（`env/KEY` 解析失败时由 free-llm-router 抛出，llm-router 透传并补充配置定位信息）。

## 8. 测试

- **单元**：
  - `strategy` → provider 合并 + qualityScore 偏移 的纯函数（paid-first 下付费模型 qualityScore 高于免费、free-first 反之）。
  - 配置校验（zod schema 各分支）。
  - key 解析（`env/` 前缀、缺 key 抛错）。
- **集成**（用 mock fetch / nock，不打真实付费 API）：
  - `paid-first`：付费成功 → 不触达免费；付费失败 → fallback 到免费。
  - `free-first`：反之。
  - `paid-only` / `free-only`：另一组被完全排除。
- 复用 free-llm-router 的测试设施风格（vitest，与之一致）。

## 9. 目录结构（预期）

```
llm-router/
├── package.json            # 依赖 free-llm-router (file:../free-llm-router), zod
├── tsconfig.json
├── vitest.config.ts
├── biome.json              # 与 free-llm-router 一致
├── .env.example
├── unified.config.example.json
├── README.md
├── docs/specs/2026-07-05-llm-router-design.md   # 本文件
└── src/
    ├── index.ts            # 导出 createUnifiedRouter(File)、UnifiedRouterConfig 类型、错误重导出
    ├── config.ts           # UnifiedRouterConfig + zod schema + 转换为 RouterConfig
    ├── strategy.ts         # strategy → provider 合并 / qualityScore 偏移 的纯函数
    ├── cli.ts              # llmr 命令（薄）
    └── tests/
        ├── strategy.test.ts
        ├── config.test.ts
        └── integration.test.ts
```

## 10. 与 free-llm-router 的边界契约

`llm-router` 只依赖以下 free-llm-router 公开导出，不触及其内部模块：

- `createRouterFromConfig`、`createRouterFromFile`
- 类型：`RouterConfig`、`ModelRouter`、`ChatRequest`、`ChatResponse`、`ModelTier`
- 错误类：`NoAvailableModelError`、`ProviderError`、`RetryableProviderError`、`TimeoutError`

如果未来 free-llm-router 对上述任一导出做 breaking change，`llm-router` 跟随升级依赖版本即可——这正是独立仓库 + 版本化依赖的优势。

## 11. 风险与未决

- **付费 provider 的 tier 归档是否够用**：qualityScore 是单一维度，若 MiniMax 某模型质量高但延迟大，单一 score 无法表达。**缓解**：本期用 qualityScore 足够覆盖"付费优先/免费优先"二分；多维度排序是 free-llm-router 已有能力（`SortDimension`），需要时再暴露，不在本期。
- **付费 provider 的鉴权差异**：MiniMax 部分接口需要 `GroupId`。**缓解**：通过 `headers` 字段或后续按需在 `PaidProviderConfig` 加 `extraAuth` 字段（YAGNI，先不加，需要时再加）。
- **智谱付费 vs 免费的 key 区分**：free-llm-router 用 `Z_API_KEY`/`BIG_MODEL_API_KEY`（免费档），本设计用独立的 `ZHIPU_API_KEY` 指付费档，避免与环境中的免费 key 混淆。需在 README 明确说明。
