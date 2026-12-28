import { createHash } from "node:crypto";
import { z } from "zod";

const DEFAULT_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
/** Tried in order. On the sample log the first read all nine notes; lightning skipped two and misquoted one. */
const DEFAULT_MODELS = [
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3.5-lightning:free",
  "openrouter/free",
];
const REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_BUDGET_MS = 110_000;
const MAX_TOKENS = 8192;

/** The model could not produce usable output. `code` says why, for the log and the API error. */
export class GenerationError extends Error {
  code: string;
  constructor(code: string, options?: ErrorOptions) {
    super(`generation failed: ${code}`, options);
    this.code = code;
  }
}

export type Generated<T> = { value: T; model: string; inputTokens: number; outputTokens: number; durationMs: number };

export type GenerateOptions = {
  fetch?: typeof globalThis.fetch;
  /** Time for the whole answer, across every model tried. */
  budgetMs?: number;
};

type OpenRouterChoice = {
  finish_reason?: string | null;
  message?: {
    content?: string | Array<{ type?: string; text?: string } | string> | null;
  };
};

type OpenRouterResponse = {
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: OpenRouterChoice[];
};

function resolveEndpoint(): string {
  const raw = process.env.OPENROUTER_BASE_URL?.trim();
  if (!raw) return DEFAULT_ENDPOINT;
  return raw.endsWith("/chat/completions") ? raw : `${raw.replace(/\/+$/, "")}/chat/completions`;
}

function resolveModels(): string[] {
  const raw = process.env.OPENROUTER_MODELS?.trim();
  if (!raw) return DEFAULT_MODELS;
  const parsed = raw.split(",").map((m) => m.trim()).filter(Boolean);
  return parsed.length ? parsed : DEFAULT_MODELS;
}

function enforceStrictObjects(node: unknown): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) enforceStrictObjects(item);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.type === "object" && obj.additionalProperties === undefined) {
    obj.additionalProperties = false;
  }
  for (const value of Object.values(obj)) enforceStrictObjects(value);
}

function toStrictJsonSchema<T>(schema: z.ZodType<T>): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = raw;
  enforceStrictObjects(rest);
  return rest;
}

function extractTextContent(content: NonNullable<OpenRouterChoice["message"]>["content"]): string | null {
  if (typeof content === "string") return content.trim() || null;
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part === "string" ? part : part?.type === "text" && typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
    return joined || null;
  }
  return null;
}

function parseJsonObject(raw: string): unknown {
  let cleaned = raw.trim();
  const fenced = cleaned.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fenced) cleaned = fenced[1]!.trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new SyntaxError("No valid JSON object found");
  }
}

const timedOut = (err: unknown) => err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");

type AttemptFailure = { code: string; cause?: unknown };

async function callOpenRouter(
  fetchFn: typeof globalThis.fetch,
  endpoint: string,
  apiKey: string,
  model: string,
  system: string,
  user: string,
  options: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: true; data: OpenRouterResponse } | { ok: false; status: number; failure: AttemptFailure }> {
  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: MAX_TOKENS,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...options,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (timedOut(err)) return { ok: false, status: 0, failure: { code: "model_timeout", cause: err } };
    return { ok: false, status: 0, failure: { code: "model_call_failed", cause: err } };
  }

  // Only 401 means the key is bad. A 403 can be one model refusing the input, so the next one still gets a try.
  if (res.status === 401) {
    throw new GenerationError("model_auth");
  }
  if (res.status === 429) {
    return { ok: false, status: 429, failure: { code: "model_rate_limited", cause: new Error("OpenRouter rate limited (429)") } };
  }
  if (!res.ok) {
    await res.text().catch(() => "");
    return { ok: false, status: res.status, failure: { code: `model_http_${res.status}`, cause: new Error(`OpenRouter HTTP ${res.status}`) } };
  }

  try {
    const data = (await res.json()) as OpenRouterResponse;
    return { ok: true, data };
  } catch (err) {
    if (timedOut(err)) return { ok: false, status: 0, failure: { code: "model_timeout", cause: err } };
    return { ok: false, status: res.status, failure: { code: "model_invalid_output", cause: new Error("The response body was not JSON") } };
  }
}

async function request<T>(
  schema: z.ZodType<T>,
  system: string,
  user: string,
  options?: GenerateOptions,
): Promise<Generated<T>> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new GenerationError("model_auth");

  const started = Date.now();
  const fetchFn = options?.fetch ?? globalThis.fetch;
  const endpoint = resolveEndpoint();
  const models = resolveModels();
  const jsonSchema = toStrictJsonSchema(schema);

  let lastCode = "model_call_failed";
  let lastCause: unknown;

  const deadline = started + (options?.budgetMs ?? DEFAULT_BUDGET_MS);
  const timeLeft = () => Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now());

  for (const model of models) {
    if (timeLeft() <= 0) break;
    let attempt = await callOpenRouter(fetchFn, endpoint, apiKey, model, system, user, {
      response_format: { type: "json_schema", json_schema: { name: "response", strict: true, schema: jsonSchema } },
      // Reading a log is extraction. With a reasoning step the free models did not finish it in time.
      reasoning: { enabled: false },
    }, timeLeft());

    // Some models reject the schema, others insist on reasoning. Ask again without either.
    if (!attempt.ok && attempt.status === 400 && timeLeft() > 0) {
      const schemaSystem = `${system}\n\nReturn ONLY a valid JSON object matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
      attempt = await callOpenRouter(fetchFn, endpoint, apiKey, model, schemaSystem, user, {
        response_format: { type: "json_object" },
      }, timeLeft());
    }

    if (!attempt.ok) {
      lastCode = attempt.failure.code;
      lastCause = attempt.failure.cause;
      continue;
    }

    const choice = attempt.data.choices?.[0];
    if (choice?.finish_reason === "length") {
      lastCode = "model_max_tokens";
      lastCause = new Error(`Model ${model} stopped at max_tokens`);
      continue;
    }

    const text = extractTextContent(choice?.message?.content);
    if (!text) {
      lastCode = "model_invalid_output";
      lastCause = new Error(`Model ${model} returned empty content`);
      continue;
    }

    let parsed: unknown;
    try {
      parsed = parseJsonObject(text);
    } catch {
      // The parser's own message quotes the text, which can hold guest names, and this cause is logged.
      lastCode = "model_invalid_output";
      lastCause = new Error(`Model ${model} did not return valid JSON`);
      continue;
    }

    const validated = schema.safeParse(parsed);
    if (!validated.success) {
      lastCode = "model_invalid_output";
      lastCause = new Error(`Schema validation failed (${validated.error.issues.length} issue(s))`);
      continue;
    }

    return {
      value: validated.data,
      model: attempt.data.model ?? model,
      inputTokens: attempt.data.usage?.prompt_tokens ?? 0,
      outputTokens: attempt.data.usage?.completion_tokens ?? 0,
      durationMs: Date.now() - started,
    };
  }

  throw new GenerationError(lastCode, { cause: lastCause });
}

const cache = new Map<string, Promise<Generated<unknown>>>();
const CACHE_LIMIT = 200;

/** Clears the in-memory generation cache (intended for tests). */
export function clearCache(): void {
  cache.clear();
}

/** Same input, same answer: repeated and concurrent requests share one model call. Failures are not kept. */
export async function generate<T>(
  schema: z.ZodType<T>,
  system: string,
  user: string,
  options?: GenerateOptions,
): Promise<Generated<T> & { cached: boolean }> {
  const key = createHash("sha256").update(system).update("\0").update(user).digest("hex");
  const hit = cache.get(key) as Promise<Generated<T>> | undefined;
  if (hit) return { ...(await hit), cached: true };
  const call = request(schema, system, user, options);
  cache.set(key, call);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  try {
    return { ...(await call), cached: false };
  } catch (err) {
    cache.delete(key);
    throw err;
  }
}
