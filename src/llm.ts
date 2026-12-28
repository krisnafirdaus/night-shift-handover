import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

const MODEL = "claude-opus-5-6";

/** The model could not produce usable output. `code` says why, for the log and the API error. */
export class GenerationError extends Error {
  code: string;
  constructor(code: string, options?: ErrorOptions) {
    super(`generation failed: ${code}`, options);
    this.code = code;
  }
}

export type Generated<T> = { value: T; model: string; inputTokens: number; outputTokens: number; durationMs: number };

let client: Anthropic | undefined;

async function request<T>(schema: z.ZodType<T>, system: string, user: string): Promise<Generated<T>> {
  const started = Date.now();
  try {
    client ??= new Anthropic({ timeout: 90_000, maxRetries: 1 });
    const res = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16_000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: betaZodOutputFormat(schema) },
      system,
      messages: [{ role: "user", content: user }],
    });
    if (res.stop_reason !== "end_turn" || !res.parsed_output) throw new GenerationError(`model_${res.stop_reason ?? "no_output"}`);
    return { value: res.parsed_output, model: res.model, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, durationMs: Date.now() - started };
  } catch (err) {
    if (err instanceof GenerationError) throw err;
    if (err instanceof Anthropic.APIConnectionTimeoutError) throw new GenerationError("model_timeout", { cause: err });
    if (err instanceof Anthropic.AuthenticationError) throw new GenerationError("model_auth", { cause: err });
    if (err instanceof Anthropic.RateLimitError) throw new GenerationError("model_rate_limited", { cause: err });
    if (err instanceof Anthropic.APIError) throw new GenerationError(`model_http_${err.status ?? "connection"}`, { cause: err });
    throw new GenerationError("model_unusable_output", { cause: err });
  }
}

const cache = new Map<string, Promise<Generated<unknown>>>();
const CACHE_LIMIT = 200;

/** Same input, same answer: repeated and concurrent requests share one model call. Failures are not kept. */
export async function generate<T>(schema: z.ZodType<T>, system: string, user: string): Promise<Generated<T> & { cached: boolean }> {
  const key = createHash("sha256").update(system).update("\0").update(user).digest("hex");
  const hit = cache.get(key) as Promise<Generated<T>> | undefined;
  if (hit) return { ...(await hit), cached: true };
  const call = request(schema, system, user);
  cache.set(key, call);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  try {
    return { ...(await call), cached: false };
  } catch (err) {
    cache.delete(key);
    throw err;
  }
}
