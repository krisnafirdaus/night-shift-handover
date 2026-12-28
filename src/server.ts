import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import rateLimit from "@fastify/rate-limit";
import serveStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyServerOptions } from "fastify";
import { z } from "zod";
import { wordThreads } from "./compose.ts";
import { buildHandover, type Deps, type Log } from "./handover.ts";
import { GenerationError, type Generated } from "./llm.ts";
import { extractNotes } from "./prose.ts";
import { HandoverRequest } from "./schema.ts";
import { addDays, localDate } from "./shift.ts";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

function loadSample() {
  const { hotel, events } = JSON.parse(readFileSync(path("../data/events.json"), "utf8"));
  const proseText = readFileSync(path("../data/night-logs.md"), "utf8");
  // An entry logged after 07:00 belongs to the next morning.
  const mornings = events.map((e: { timestamp: string }) => addDays(localDate(Date.parse(e.timestamp) - 7 * 3_600_000, hotel.timezone), 1)).sort();
  const days: string[] = [];
  for (let d = mornings[0]; d <= mornings.at(-1); d = addDays(d, 1)) days.push(d);
  return { hotel, events, proseText, mornings: days };
}

/** Allows only the page's own script and style, by hash, and no other origin. */
function contentSecurityPolicy() {
  const html = readFileSync(path("../web/index.html"), "utf8");
  const hash = (tag: string) => `'sha256-${createHash("sha256").update(html.split(`<${tag}>`)[1]!.split(`</${tag}>`)[0]!).digest("base64")}'`;
  return `default-src 'none'; script-src ${hash("script")}; style-src ${hash("style")}; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

const usage = (g: Generated<unknown> & { cached: boolean }) => ({ model: g.model, cached: g.cached, durationMs: g.durationMs, inputTokens: g.inputTokens, outputTokens: g.outputTokens });

const modelDeps = (log: Log): Pick<Deps, "extract" | "word"> => ({
  extract: async (prose, events) => {
    const result = await extractNotes(prose, events);
    log("info", "prose.read", usage(result));
    return result.value.notes;
  },
  word: async (threads) => {
    const result = await wordThreads(threads);
    log("info", "wording.written", usage(result));
    return result.value.items;
  },
});

export function buildServer(options: { logger?: FastifyServerOptions["logger"]; deps?: Pick<Deps, "extract" | "word"> } = {}) {
  const app = Fastify({ logger: options.logger ?? true, bodyLimit: 512 * 1024, trustProxy: (_address, hop) => hop < 1 });
  const sample = loadSample();
  const headers = { "content-security-policy": contentSecurityPolicy(), "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
  app.addHook("onRequest", async (_req, reply) => void reply.headers(headers));

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, "request.failed");
    const code = status === 500 ? "internal_error" : status === 429 ? "rate_limited" : "invalid_request";
    return reply.code(status).send({ error: { code, message: status === 500 ? "The handover could not be generated." : err.message } });
  });

  app.register(serveStatic, { root: path("../web") });
  app.get("/health", async () => ({ ok: true }));
  app.get("/sample", async () => sample);

  app.register(async (api) => {
    await api.register(rateLimit, { max: 20, timeWindow: "1 minute" });
    api.post("/handover", async (req, reply) => {
      const parsed = HandoverRequest.safeParse(req.body);
      if (!parsed.success) {
        const message = z.prettifyError(parsed.error);
        req.log.warn({ fields: parsed.error.issues.slice(0, 5).map((i) => i.path.join(".")) }, "request.invalid");
        return reply.code(400).send({ error: { code: "invalid_request", message } });
      }
      const { hotel, morningDate } = parsed.data;
      const child = req.log.child({ hotelId: hotel.id, morningDate });
      const log: Log = (level, event, fields) => child[level](fields, event);
      try {
        return await buildHandover(parsed.data, { ...(options.deps ?? modelDeps(log)), log });
      } catch (err) {
        if (!(err instanceof GenerationError)) throw err;
        child.error({ code: err.code, cause: (err.cause as Error | undefined)?.message }, "handover.failed");
        return reply.code(502).send({ error: { code: err.code, message: "The written log could not be read, so no handover was produced." } });
      }
    });
  });

  return app;
}

// Vercel imports this file instead of running it.
if (import.meta.main || process.env.VERCEL) {
  await buildServer().listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
}
