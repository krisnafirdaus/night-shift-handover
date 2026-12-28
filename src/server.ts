// Vercel finds the entry file by this import. It then waits for listen(), so keep exports and top-level await out of here.
import "fastify";
import { buildServer } from "./http.ts";

buildServer().listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
