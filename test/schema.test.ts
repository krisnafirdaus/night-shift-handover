import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";

const valid = {
  hotel: { id: "lumen-sg", name: "Lumen Boutique Hotel", timezone: "+08:00" },
  events: [] as unknown[],
  proseText: "",
  morningDate: "2026-05-30",
};
const event = {
  id: "e1",
  timestamp: "2026-05-29T23:40:00+08:00",
  type: "maintenance",
  room: "112",
  guest: null,
  description: "Aircon broken.",
  status: "unresolved",
};

const post = (payload: unknown) =>
  buildServer({ logger: false }).inject({
    method: "POST",
    url: "/handover",
    headers: { "content-type": "application/json" },
    payload: typeof payload === "string" ? payload : JSON.stringify(payload),
  });

describe("POST /handover validation", () => {
  it.each([
    ["malformed JSON", "{not json"],
    ["missing hotel", { ...valid, hotel: undefined }],
    ["impossible morning date", { ...valid, morningDate: "2026-02-30" }],
    ["morning date with a time", { ...valid, morningDate: "2026-05-30T07:00:00Z" }],
    ["bad timezone", { ...valid, hotel: { ...valid.hotel, timezone: "Singapore" } }],
    ["events not an array", { ...valid, events: {} }],
    ["proseText not a string", { ...valid, proseText: null }],
    ["timestamp without offset", { ...valid, events: [{ ...event, timestamp: "2026-05-29T23:40:00" }] }],
    ["impossible timestamp", { ...valid, events: [{ ...event, timestamp: "2026-05-32T23:40:00+08:00" }] }],
    ["numeric room", { ...valid, events: [{ ...event, room: 112 }] }],
  ])("rejects %s with 400", async (_name, payload) => {
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("invalid_request");
  });

  it("warns on an empty feed instead of claiming all is clear", async () => {
    const res = await post(valid);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      morningDate: "2026-05-30",
      items: [],
      sources: {},
      warnings: ["No input received; verify the feed."],
    });
  });
});
