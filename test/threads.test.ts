import { describe, expect, it } from "vitest";
import { buildHandover } from "../src/handover.ts";
import { sample, sampleNotes, sampleProse } from "./fixtures/sample-notes.ts";

const hotel = { id: "h", name: "H", timezone: "+08:00" };
const ev = (id: string, timestamp: string, over: object) => ({
  id, timestamp, type: "maintenance", room: null as string | null, guest: null as string | null, description: "", status: "unresolved", ...over,
});
const run = (events: ReturnType<typeof ev>[], morningDate = "2026-01-02") => buildHandover({ hotel, events, proseText: "", morningDate });

describe("reconciliation on unseen data", () => {
  it("counts 07:00 sharp in the shift and 07:01 out of it", async () => {
    const h = await run([
      ev("in", "2026-01-02T07:00:00+08:00", { room: "1", description: "Tap broken." }),
      ev("out", "2026-01-02T07:01:00+08:00", { room: "2", description: "Tap broken." }),
    ]);
    expect(h.items.map((i) => i.refs)).toEqual([["in"]]);
  });

  it("compares instants when an event uses another offset", async () => {
    const h = await run([ev("utc", "2026-01-01T23:30:00Z", { room: "1", description: "Tap broken." })]);
    expect(h.items).toHaveLength(0);
  });

  it("keeps two different faults in one room apart, so fixing one does not close the other", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { room: "101", description: "Aircon not cooling." }),
      ev("b", "2025-12-31T23:40:00+08:00", { room: "101", description: "Shower drain blocked." }),
      ev("c", "2026-01-02T01:00:00+08:00", { room: "101", description: "Shower drain cleared.", status: "resolved" }),
    ]);
    expect(h.items.map((i) => [i.refs, i.state])).toEqual([[["a"], "still_open"], [["b", "c"], "newly_resolved"]]);
  });

  it("joins a fault without a room when the subject matches", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "facilities", description: "Lobby lift stuck on level 3." }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "facilities", description: "Lobby lift running again.", status: "resolved" }),
    ]);
    expect(h.items).toMatchObject([{ refs: ["a", "b"], state: "newly_resolved" }]);
  });

  it("does not join guests who only share a name", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "deposit_issue", room: "101", guest: "Daniel Chen", description: "No deposit." }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "deposit_issue", room: "102", guest: "Daniel Foo", description: "Deposit paid.", status: "resolved" }),
    ]);
    expect(h.items.map((i) => i.refs)).toEqual([["a"], ["b"]]);
  });

  it("keeps a multi-room issue open until every room is done", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "compliance", description: "Passports not scanned: rooms 201, 202." }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "compliance", room: "201", description: "Passport scanned.", status: "resolved" }),
    ]);
    expect(h.items).toMatchObject([{ state: "still_open", rooms: ["202"] }]);
  });

  it("treats an unknown status as open and says so", async () => {
    const h = await run([ev("a", "2026-01-02T01:00:00+08:00", { room: "1", description: "Door sticks.", status: "wip" })]);
    expect(h.items[0]!.priority).toBe("pending");
    expect(h.items[0]!.flags[0]!.detail).toContain("wip");
  });

  it("keeps both entries when an id is reused with different content", async () => {
    const h = await run([
      ev("a", "2026-01-02T01:00:00+08:00", { room: "1", description: "Door sticks." }),
      ev("a", "2026-01-02T02:00:00+08:00", { room: "2", description: "Window cracked." }),
    ]);
    expect(Object.keys(h.sources)).toHaveLength(2);
    expect(h.warnings.join()).toContain("more than once");
  });

  it("matches guests across punctuation such as Mr. Chen, and Daniel Chen", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "check_in", room: "205", guest: "Daniel Chen", description: "Checked in.", status: "resolved" }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "check_in", room: "205", guest: "Mr. Chen,", description: "Room looks unoccupied." }),
    ]);
    expect(h.items).toHaveLength(1);
    expect(h.items[0]!.refs).toEqual(["a", "b"]);
  });

  it("joins a corridor prose note with rooms: [] to evt_0008 and evt_0013 into one resolved thread", async () => {
    const notes = sampleNotes.map((n) => (n.place?.includes("215") ? { ...n, rooms: [] } : n));
    const h = await buildHandover(
      { hotel: sample.hotel, events: sample.events, proseText: sampleProse, morningDate: "2026-05-29" },
      { extract: async () => notes },
    );
    const leak = h.items.filter((i) => i.refs.includes("evt_0008"));
    expect(leak).toHaveLength(1);
    expect(leak[0]!).toMatchObject({ state: "newly_resolved", priority: "fyi" });
    expect(leak[0]!.refs).toContain("evt_0013");
    expect(leak[0]!.refs).toHaveLength(3);
  });

  it.each([
    ["Li Na", "Li Na"],
    ["陈伟明", "陈伟明"],
    ["Zoë", "ZOË"],
    ["Daniel Chen", "Chen, Daniel"],
  ])("knows %s and %s are one guest", async (a, b) => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "deposit_issue", room: "101", guest: a, description: "Deposit not collected." }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "deposit_issue", room: "101", guest: b, description: "Deposit paid.", status: "resolved" }),
    ]);
    expect(h.items).toMatchObject([{ refs: ["a", "b"], state: "newly_resolved" }]);
  });

  it("does not let the next guest in a room close the last guest's debt because they share a first name", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "deposit_issue", room: "101", guest: "Daniel Chen", description: "Deposit not collected." }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "deposit_issue", room: "101", guest: "Daniel Foo", description: "Deposit paid.", status: "resolved" }),
    ]);
    expect(h.items.find((i) => i.refs.includes("a"))).toMatchObject({ refs: ["a"], state: "still_open" });
  });

  it("does not join two roomless faults that only share everyday words", async () => {
    const h = await run([
      ev("a", "2025-12-31T23:30:00+08:00", { type: "facilities", description: "Lobby lift making a loud grinding noise since the evening, someone should look before breakfast service." }),
      ev("b", "2026-01-02T01:00:00+08:00", { type: "facilities", description: "Kitchen fridge alarm went off since the evening, someone reset it before breakfast prep started.", status: "resolved" }),
    ]);
    expect(h.items.map((i) => i.refs)).toEqual(expect.arrayContaining([["a"], ["b"]]));
  });
});
