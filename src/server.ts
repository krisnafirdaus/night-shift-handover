import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError, type FastifyServerOptions } from "fastify";
import { z } from "zod";
import { wordThreads } from "./compose.ts";
import { buildHandover, type Deps, type Log } from "./handover.ts";
import { GenerationError, type Generated } from "./llm.ts";
import { extractNotes } from "./prose.ts";
import { HandoverRequest } from "./schema.ts";
import { addDays, localDate } from "./shift.ts";

// Each path is written out in full, because hosts that bundle the server only ship files they can see being read.
const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const fonts: Record<string, Buffer> = {
  "atkinson-hyperlegible-next-latin.woff2": readFileSync(new URL("../web/fonts/atkinson-hyperlegible-next-latin.woff2", import.meta.url)),
  "atkinson-hyperlegible-next-latin-ext.woff2": readFileSync(new URL("../web/fonts/atkinson-hyperlegible-next-latin-ext.woff2", import.meta.url)),
};

function loadSample() {
  const { hotel, events } = JSON.parse(readFileSync(new URL("../data/events.json", import.meta.url), "utf8"));
  const proseText = readFileSync(new URL("../data/night-logs.md", import.meta.url), "utf8");
  // An entry logged after 07:00 belongs to the next morning.
  const mornings = events.map((e: { timestamp: string }) => addDays(localDate(Date.parse(e.timestamp) - 7 * 3_600_000, hotel.timezone), 1)).sort();
  const days: string[] = [];
  for (let d = mornings[0]; d <= mornings.at(-1); d = addDays(d, 1)) days.push(d);
  return { hotel, events, proseText, mornings: days };
}

/** Allows only the page's own script and style, by hash, and no other origin. */
function contentSecurityPolicy() {
  const hash = (tag: string) => `'sha256-${createHash("sha256").update(page.split(`<${tag}>`)[1]!.split(`</${tag}>`)[0]!).digest("base64")}'`;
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

  app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(page));
  app.get<{ Params: { file: string } }>("/fonts/:file", async (req, reply) => {
    const font = Object.hasOwn(fonts, req.params.file) ? fonts[req.params.file] : undefined;
    if (!font) return reply.callNotFound();
    return reply.type("font/woff2").header("cache-control", "public, max-age=31536000, immutable").send(font);
  });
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

// Vercel imports this file instead of running it, and waits for the import to finish before it accepts requests.
// Awaiting listen() here would make the two wait for each other.
if (import.meta.main || process.env.VERCEL) {
  void buildServer().listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
}
