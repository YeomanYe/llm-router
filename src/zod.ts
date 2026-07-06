import type { ModelRouter } from "free-llm-router";
import type {
  ChatMessage,
  ModelTier,
  ObjectResponse,
} from "free-llm-router";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ZodType } from "zod";

/**
 * Options for objectFromZod. Mirrors the relevant subset of free-llm-router's
 * ObjectRequest minus `schema` (we derive it from the Zod type) and `model`
 * (the router picks the model).
 */
export interface ObjectFromZodOptions {
  messages: ChatMessage[];
  tier?: ModelTier;
  maxTokens?: number;
  timeoutMs?: number;
  /** Optional tool name surfaced to the model (providers default to "structured_output"). */
  schemaName?: string;
  providers?: string[];
  models?: string[];
  /** Exclude these providers (content-validation failure rotation). */
  excludeProviders?: string[];
  fallbackToRest?: boolean;
}

/**
 * Call `router.object()` with a Zod schema instead of a hand-built JSON Schema.
 * Converts the schema via `zod-to-json-schema` and returns the parsed object
 * typed as `T` (the Zod inference). The runtime shape is NOT re-validated
 * against the Zod schema here — providers already enforce JSON Schema at the
 * model layer; callers wanting strict validation should run `schema.parse()`
 * on the result.
 *
 * Type parameter `T` is inferred from `schema` so callers get back a typed
 * object without an extra cast.
 */
export async function objectFromZod<T>(
  router: ModelRouter,
  schema: ZodType<T>,
  options: ObjectFromZodOptions,
): Promise<ObjectResponse & { object: T }> {
  const jsonSchema = zodToJsonSchema(schema, { target: "jsonSchema2019-09" }) as Record<
    string,
    unknown
  >;
  const response = await router.object({
    schema: jsonSchema,
    messages: options.messages,
    ...(options.tier ? { tier: options.tier } : {}),
    ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.schemaName ? { schemaName: options.schemaName } : {}),
    ...(options.providers ? { providers: options.providers } : {}),
    ...(options.models ? { models: options.models } : {}),
    ...(options.excludeProviders ? { excludeProviders: options.excludeProviders } : {}),
    ...(options.fallbackToRest ? { fallbackToRest: options.fallbackToRest } : {}),
  });
  return { ...response, object: response.object as T };
}
