import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { clearCache, generate, GenerationError } from "../src/llm.ts";

const SampleSchema = z.object({ answer: z.string(), count: z.number() });

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const okCompletion = (content: unknown, model = "z-ai/glm-5.3:free", finishReason = "stop") =>
  jsonResponse({
    model,
    usage: { prompt_tokens: 12, completion_tokens: 8 },
    choices: [{ finish_reason: finishReason, message: { content } }],
  });

describe("llm generate()", () => {
  const savedEnv = {
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    OPENROUTER_MODELS: process.env.OPENROUTER_MODELS,
    OPENROUTER_BASE_URL: process.env.OPENROUTER_BASE_URL,
  };

  beforeEach(() => {
    clearCache();
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    delete process.env.OPENROUTER_MODELS;
    delete process.env.OPENROUTER_BASE_URL;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("parses valid JSON schema output and sends the key and a strict schema", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return okCompletion(JSON.stringify({ answer: "ok", count: 2 }));
    };

    const res = await generate(SampleSchema, "system prompt", "user prompt", { fetch: mockFetch });
    expect(res).toMatchObject({
      value: { answer: "ok", count: 2 },
      model: "z-ai/glm-5.3:free",
      inputTokens: 12,
      outputTokens: 8,
      cached: false,
    });
    expect(capturedUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-openrouter-key");

    const body = JSON.parse(String(capturedInit?.body));
    expect(body.model).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(8192);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.$schema).toBeUndefined();
    expect(body.response_format.json_schema.schema.additionalProperties).toBe(false);
  });

  it("strips markdown code fences and parses array content parts", async () => {
    const mockFetch: typeof fetch = async () =>
      okCompletion([{ type: "text", text: '  ```json\n{"answer": "fenced", "count": 1}\n```  ' }]);

    const res = await generate(SampleSchema, "sys", "usr", { fetch: mockFetch });
    expect(res.value).toEqual({ answer: "fenced", count: 1 });
  });

  it("retries the same model with json_object when json_schema returns HTTP 400", async () => {
    const payloads: Array<{ reasoning?: unknown; model: string; response_format: { type: string }; system: string }> = [];
    let calls = 0;

    const mockFetch: typeof fetch = async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      payloads.push({ reasoning: body.reasoning, model: body.model, response_format: body.response_format, system: body.messages[0].content });
      if (calls === 1) return new Response("json_schema not supported", { status: 400 });
      return okCompletion(JSON.stringify({ answer: "fallback-format", count: 3 }), "z-ai/glm-5.3:free");
    };

    const res = await generate(SampleSchema, "base sys", "usr", { fetch: mockFetch });
    expect(calls).toBe(2);
    expect(res.value).toEqual({ answer: "fallback-format", count: 3 });
    expect(payloads[0]!.response_format.type).toBe("json_schema");
    expect(payloads[1]!.response_format.type).toBe("json_object");
    expect(payloads[1]!.system).toContain("JSON Schema");
    expect(payloads.map((p) => "reasoning" in p && p.reasoning)).toEqual([{ enabled: false }, undefined]);
  });

  it("falls back to the next model on 429 or invalid schema output", async () => {
    process.env.OPENROUTER_MODELS = "model-a:free, model-b:free, model-c:free";
    const tried: string[] = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      const model = JSON.parse(String(init?.body)).model as string;
      tried.push(model);
      if (model === "model-a:free") return new Response("rate limited", { status: 429 });
      if (model === "model-b:free") return okCompletion(JSON.stringify({ answer: "wrong-type", count: "bad" }), "model-b:free");
      return okCompletion(JSON.stringify({ answer: "from-c", count: 5 }), "model-c:free");
    };

    const res = await generate(SampleSchema, "sys", "usr", { fetch: mockFetch });
    expect(tried).toEqual(["model-a:free", "model-b:free", "model-c:free"]);
    expect(res.model).toBe("model-c:free");
    expect(res.value).toEqual({ answer: "from-c", count: 5 });
  });

  it("fails fast with model_auth on HTTP 401 without trying fallback models", async () => {
    process.env.OPENROUTER_MODELS = "model-a:free,model-b:free";
    let calls = 0;

    const mockFetch: typeof fetch = async () => {
      calls++;
      return new Response("unauthorized", { status: 401 });
    };

    await expect(generate(SampleSchema, "sys", "usr", { fetch: mockFetch })).rejects.toMatchObject({
      name: "Error",
      code: "model_auth",
    });
    expect(calls).toBe(1);
  });

  it("throws model_auth immediately when OPENROUTER_API_KEY is missing", async () => {
    delete process.env.OPENROUTER_API_KEY;
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      return okCompletion("{}");
    };

    await expect(generate(SampleSchema, "sys", "usr", { fetch: mockFetch })).rejects.toMatchObject({ code: "model_auth" });
    expect(calls).toBe(0);
  });

  it("throws GenerationError with the last failure code when all models fail", async () => {
    process.env.OPENROUTER_MODELS = "model-a:free,model-b:free";
    const mockFetch: typeof fetch = async (_url, init) => {
      const model = JSON.parse(String(init?.body)).model as string;
      if (model === "model-a:free") return new Response("rate limit", { status: 429 });
      return okCompletion("{}", "model-b:free", "length");
    };

    let caught: unknown;
    try {
      await generate(SampleSchema, "sys", "usr", { fetch: mockFetch });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(GenerationError);
    expect((caught as GenerationError).code).toBe("model_max_tokens");
  });

  it("caches successful responses and does not cache failures", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      if (calls === 1) return new Response("rate limit", { status: 429 });
      return okCompletion(JSON.stringify({ answer: "cached-ok", count: 7 }));
    };

    process.env.OPENROUTER_MODELS = "model-a:free";
    await expect(generate(SampleSchema, "sys", "same-user", { fetch: mockFetch })).rejects.toThrow(GenerationError);
    expect(calls).toBe(1);

    const first = await generate(SampleSchema, "sys", "same-user", { fetch: mockFetch });
    const second = await generate(SampleSchema, "sys", "same-user", { fetch: mockFetch });
    expect(calls).toBe(2);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.value).toEqual({ answer: "cached-ok", count: 7 });
  });
});
