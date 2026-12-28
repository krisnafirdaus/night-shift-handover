import { buildServer } from "./http.ts";

// Kept free of exports and top-level await: Vercel imports this file and waits for listen() to be called.
buildServer().listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
