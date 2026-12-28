import { describe, expect, it } from "vitest";
import { GenerationError } from "../src/llm.ts";
import { buildServer } from "../src/server.ts";
import { sample, sampleNotes, sampleProse } from "./fixtures/sample-notes.ts";

const body = { hotel: sample.hotel, events: sample.events, proseText: sampleProse, morningDate: "2026-05-30" };
const post = (app: ReturnType<typeof buildServer>, payload: object = body) => app.inject({ method: "POST", url: "/handover", payload });

describe("server", () => {
  it("returns 502, never an empty handover, when the log cannot be read", async () => {
    const res = await post(buildServer({ logger: false, deps: { extract: async () => Promise.reject(new GenerationError("model_timeout")), word: async () => [] } }));
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: { code: "model_timeout" } });
    expect(res.json()).not.toHaveProperty("items");
  });

  it("logs hotel, night and counts, but no guest names or log text", async () => {
    const lines: string[] = [];
    const app = buildServer({ logger: { stream: { write: (l: string) => void lines.push(l) } }, deps: { extract: async () => sampleNotes, word: async () => [] } });
    expect((await post(app)).statusCode).toBe(200);
    const done = lines.map((l) => JSON.parse(l)).find((l) => l.msg === "handover.generated");
    expect(done).toMatchObject({ hotelId: "lumen-sg", morningDate: "2026-05-30", act: 6, eventsReceived: 26 });
    expect(done.reqId).toBeDefined();
    expect(lines.join("")).not.toMatch(/Suthkumar|Chen|compressor/);
  });

  it("limits how often one client can call the model", async () => {
    const app = buildServer({ logger: false, deps: { extract: async () => [], word: async () => [] } });
    const codes = await Promise.all(Array.from({ length: 21 }, async () => (await post(app)).statusCode));
    expect(codes.filter((c) => c === 429)).toHaveLength(1);
  });

  it("offers the mornings covered by the sample", async () => {
    const res = await buildServer({ logger: false }).inject("/sample");
    expect(res.json().mornings).toEqual(["2026-05-26", "2026-05-27", "2026-05-28", "2026-05-29", "2026-05-30"]);
  });
});
