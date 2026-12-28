import Fastify from "fastify";

export function buildServer() {
  const app = Fastify({ logger: true });
  app.get("/health", async () => ({ ok: true }));
  return app;
}

if (import.meta.main) {
  await buildServer().listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
}
