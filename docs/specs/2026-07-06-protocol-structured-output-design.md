# free-llm-router / llm-router 协议与结构化输出改造设计

- 日期：2026-07-06
- 状态：定稿
- 涉及项目：`free-llm-router`（主战场）、`llm-router`（薄改）
- 验收参照：`wechat-monitor/src/llm/client.ts` 的用法（本期不改 wechat-monitor）

## 1. 背景与动机

`wechat-monitor` 通过 Vercel AI SDK（`ai` + `@ai-sdk/anthropic`）调用 LLM，两类用法：
- `generateObject` + Zod schema 做**结构化输出**（摘要、术语表），靠 schema 强约束杜绝畸形 JSON。
- 手搓 `fetch` 打 Anthropic Messages API（`/v1/messages`、`x-api-key`、`content:[{type,text}]`）做自由文本（综述、检索词）。

当前 `free-llm-router` 只支持 OpenAI Chat Completions 协议、且只返回纯文本 `{content}`，无法接管 wechat-monitor。

目标动机（两者都要）：①统一入口；②任务级选模型（关键任务走 Claude，轻任务可走便宜/免费）。

## 2. 目标 / 非目标

### 目标
- free-llm-router 新增 `AnthropicMessagesProvider`，支持 Anthropic Messages 协议。
- `ProviderAdapter` 新增可选 `object()` 能力，支持 JSON Schema 强约束的结构化输出；Anthropic 走原生 tool-use，OpenAI 走 tool-calling。
- free-llm-router 的 `router.object()` 编排方法，复用现有 retry/fallback。
- llm-router 透传：`PaidProviderConfig` 加 `protocol` 字段；便捷使用 `router.object()`。
- 提供验证脚本证明覆盖 wechat-monitor 的三类用法（结构化摘要、自由文本综述、OpenAI 路径结构化）。

### 非目标（YAGNI）
- 不改 wechat-monitor 源码。
- 不在 router 层做协议转换（协议差异封在 provider 内部）。
- 不做 streaming 的 object。
- 不引入新依赖（Anthropic 协议手搓 fetch，与现有 provider 风格一致）。
- 不动 tier / strategy 机制。

## 3. 已确认的源码事实（避免重复造轮子）

- `ChatRequest` 已含 `maxTokens` / `timeoutMs` / `signal` / `model` → per-call 控制无需新增。
- `request.model` + `fallbackToRest:false`（默认）已是"硬指定模型" → model 直选无需新逻辑，llm-router 透传即可。
- `ProviderAdapter` 已是稳定接口，加可选 `object()` 不破坏现有 provider。
- zod 自身可产出 JSON Schema（`z.toJSONSchema()`，zod v3.24+；如不可用则用 `zod-to-json-schema`——但优先用 zod 自带，避免新依赖）。

## 4. 架构

```
调用方
  router.chat({model?, tier?, messages, maxTokens, timeoutMs})
  router.object({schema, model?, tier?, messages, ...})
        │
        ▼
free-llm-router
  ProviderAdapter
    ├─ OpenAICompatibleProvider  (chat 已有；新增 object: tool-calling)
    └─ AnthropicMessagesProvider (新增: chat + object: tool-use)
```

协议差异、结构化输出差异全部封在 provider 内部；router 层只做候选选择 + retry/fallback，统一返回 `ChatResponse` / `ObjectResponse`。

## 5. 组件改动（文件级）

### A. free-llm-router

**A1. `src/types.ts`**
- `ProviderAdapter` 加可选 `object?(request: ObjectRequest & { model: string }): Promise<ObjectResponse>`。
- 新增 `ObjectRequest extends ChatRequest { schema: Record<string, unknown>; schemaName?: string }`。
- 新增 `ObjectResponse { id; model; provider; object: unknown; raw: unknown; usage?: ChatUsage }`。

**A2. `src/providers/anthropic.ts`（新增，约 150 行）**
- 构造：`{ name, baseUrl, apiKey, headers?, staticModels?, timeoutMs? }`。
- `chat()`：`POST {baseUrl}/v1/messages`，body `{model, max_tokens, system?, messages:[{role,content}]}`，headers 双鉴权 `x-api-key` + `Authorization: Bearer` + `anthropic-version: 2023-06-01`。解析 `content[].text` 拼接为 `ChatResponse.content`。复用 `TimeoutError`/`isRetryableError`。
- `object()`：把 `schema` 包成 Anthropic tool `{name: schemaName??"structured_output", input_schema: schema, description}`，请求加 `tools` + `tool_choice:{type:"tool", name}`。从响应 `content[]` 找 `type==="tool_use"` 取 `input` 作为 `ObjectResponse.object`。
- `listModels()`：返回 `staticModels`（Anthropic 无公开列表端点）。
- `kind = "anthropic-messages"`。

**A3. `src/providers/openaiCompatible.ts`**
- 新增 `object()`：把 schema 包成 `{type:"function", function:{name, parameters: schema, description}}`，请求加 `tools` + `tool_choice:{type:"function", function:{name}}`。从 `tool_calls[0].function.arguments`（JSON.parse）取对象。
- 老的 `chat()` 不动。

**A4. `src/config.ts`**
- provider discriminated union 加一支 `anthropic-messages`：`{ type:"anthropic-messages", name, baseUrl: url, apiKey, headers?, staticModels?, timeoutMs? }`。
- `createRouterFromConfig` 加分支，`resolveSecretList` 解析 apiKey（与 openai-compatible 一致，支持多 key fallback）。

**A5. `src/router.ts`**
- 新增 `async object(request: ObjectRequest): Promise<ObjectResponse>`。
- 候选选择复用现有 `request.model`/tier 逻辑；过滤掉未实现 `object()` 的 provider。
- retry/fallback 复用现有 `executeWithRetry` 逻辑（与 chat 同构）。

**A6. `src/index.ts`**
- 导出 `AnthropicMessagesProvider`、`ObjectRequest`、`ObjectResponse`。

### B. llm-router

**B1. `src/config.ts`**
- `PaidProviderConfig` 加可选 `protocol: "openai" | "anthropic"`（默认 `"openai"`）。
- zod schema 加 `protocol: z.enum(["openai","anthropic"]).optional()`。
- `ModelEntry` 不变。

**B2. `src/strategy.ts`**
- `paidToMerged`：根据 `protocol` 产出 `type:"anthropic-messages"` 或 `type:"openai-compatible"`；anthropic 时把 `models` 映射成 `staticModels`（id + qualityScore），不带 baseUrl/apiKey 之外的 openai 专属字段。

**B3. `src/router.ts`**
- 无需新方法；`createUnifiedRouter` 返回的 `ModelRouter` 已有 `.object()`（A5）。
- 仅在导出/类型层面保证 `ObjectRequest`/`ObjectResponse` 可用。

**B4. `src/index.ts`**
- 重导出 `ObjectRequest`、`ObjectResponse` 类型。

### C. 验证脚本 `scripts/verify-wechat-usage.mjs`（入库，演示用）

mock fetch，演示：
1. Anthropic provider `object()`：schema = 摘要对象，model = `claude-sonnet-4-6` → 返回结构化摘要。
2. Anthropic provider `chat()`：maxTokens=4000, timeoutMs=120000 → 自由文本综述。
3. OpenAI provider `object()`：证明 OpenAI 路径 tool-calling 也通。

## 6. 数据流

```
router.object({schema, model:"claude-sonnet-4-6", messages})
  → 候选过滤(model 匹配 + provider 实现了 object)
  → AnthropicMessagesProvider.object()
  → POST /v1/messages (tools + tool_choice)
  → 解析 tool_use.input
  → ObjectResponse.object
```

## 7. 错误处理

- 复用 free-llm-router 既有错误体系（`NoAvailableModelError`/`ProviderError`/`RetryableProviderError`/`TimeoutError`）。
- provider.object() 内部：HTTP 非 2xx → `ProviderError`；超时 → `TimeoutError`；模型未返回 tool_use / tool_calls 解析失败 → `ProviderError("model did not return structured output")`，可被上层 retry。

## 8. 测试

- **free-llm-router**
  - `tests/providers/anthropic.test.ts`：mock fetch，验证 chat 请求格式（双鉴权头、messages 结构）、响应解析；object 请求带 tools/tool_choice、解析 tool_use.input；非 2xx 抛 ProviderError。
  - `tests/providers/openaiCompatible.object.test.ts`：object 走 tool-calling、解析 tool_calls。
  - `tests/router.object.test.ts`：router.object() 的 model 直选、跳过无 object() 的 provider、fallback。
  - `tests/config.test.ts`：anthropic-messages 配置分支构造 provider。
- **llm-router**
  - `src/tests/strategy.test.ts` 扩展：protocol=anthropic 产出 anthropic-messages provider。
  - `src/tests/router.integration.test.ts` 扩展：anthropic provider 透传。
- 复用 vitest + mock fetch 风格。

## 9. 边界契约

- llm-router 只依赖 free-llm-router 公开导出：新增 `AnthropicMessagesProvider`、`ObjectRequest`、`ObjectResponse`、`router.object()`。
- 不触及 free-llm-router 内部模块（除新增 provider 文件）。

## 10. 风险与未决

- **zod → JSON Schema**：优先用 zod 自带；若 zod 版本不带，回退手写最小 JSON Schema 或加 `zod-to-json-schema` 依赖（届时决定）。本期验证脚本用裸 JSON Schema 常量，规避该问题。
- **Anthropic tool-use 的 schema 兼容性**：Anthropic 要求 `input_schema` 是 JSON Schema 对象，且不支持 `$ref`/部分关键字。验证脚本用扁平 schema 规避；复杂 schema 的兼容性留作后续。
- **object() 与 chat() 的候选池分离**：实现了 object() 的 provider 才进 object 候选池，避免选到不支持结构化的 provider。已在 A5 说明。
