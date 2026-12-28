import Fastify, { type FastifyError, type FastifyServerOptions } from "fastify";
import { z } from "zod";
import { buildHandover } from "./handover.ts";
import { HandoverRequest } from "./schema.ts";

export function buildServer(options: { logger?: FastifyServerOptions["logger"] } = {}) {
  const app = Fastify({ logger: options.logger ?? true, bodyLimit: 512 * 1024 });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, "request.failed");
    const code = status === 500 ? "internal_error" : status === 429 ? "rate_limited" : "invalid_request";
    return reply.code(status).send({ error: { code, message: status === 500 ? "Handover could not be generated." : err.message } });
  });

  app.get("/health", async () => ({ ok: true }));

  app.post("/handover", async (req, reply) => {
    const parsed = HandoverRequest.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: "invalid_request", message: z.prettifyError(parsed.error) } });
    }
    return buildHandover(parsed.data);
  });

  return app;
}

if (import.meta.main) {
  await buildServer().listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
}
