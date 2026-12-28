import { describe, expect, it } from "vitest";
import { buildHandover } from "../src/handover.ts";
import type { HandoverItem, HandoverResponse } from "../src/schema.ts";
import { sample, sampleNotes, sampleProse } from "./fixtures/sample-notes.ts";

const run = (morningDate: string, events = sample.events) =>
  buildHandover({ hotel: sample.hotel, events, proseText: sampleProse, morningDate }, { extract: async () => sampleNotes });

/** The one item whose refs include `ref` (an event id, or a phrase from the prose source). */
const find = (h: HandoverResponse, ref: string): HandoverItem => {
  const hits = h.items.filter((i) => i.refs.some((r) => r === ref || h.sources[r]!.text.includes(ref)));
  expect(hits, ref).toHaveLength(1);
  return hits[0]!;
};
const flags = (i: HandoverItem) => i.flags.map((f) => f.detail).join(" | ");

describe("29 May", async () => {
  const h = await run("2026-05-29");

  it.each([
    ["208 房", "still_open", "act"],
    ["evt_0003", "still_open", "act"],
    ["evt_0009", "still_open", "act"],
    ["evt_0024", "still_open", "act"],
    ["evt_0017", "new_tonight", "act"],
    ["evt_0007", "still_open", "pending"],
    ["evt_0006", "still_open", "pending"],
    ["evt_0002", "still_open", "pending"],
    ["evt_0012", "new_tonight", "pending"],
    ["evt_0015", "new_tonight", "pending"],
    ["evt_0016", "new_tonight", "pending"],
    ["evt_0013", "newly_resolved", "fyi"],
    ["wifi kept dropping", "still_open", "fyi"],
    ["Coffee machine", "still_open", "fyi"],
  ])("%s is %s / %s", (ref, state, priority) => {
    expect(find(h, ref)).toMatchObject({ state, priority });
  });

  it("has exactly those 14 items", () => expect(h.items).toHaveLength(14));

  it("contains nothing from after 07:00 on 29 May", () => {
    for (const id of ["evt_0014", "evt_0018", "evt_0019", "evt_0020", "evt_0023", "evt_0026"]) expect(h.sources).not.toHaveProperty(id);
    expect(JSON.stringify(h)).not.toContain("48 hours");
  });

  it("joins each thread across nights", () => {
    expect(find(h, "evt_0012").refs).toEqual(expect.arrayContaining(["evt_0010", "evt_0012"]));
    expect(find(h, "evt_0012").refs).toHaveLength(3);
    expect(find(h, "evt_0013").refs).toHaveLength(3);
    expect(find(h, "evt_0002").refs).toHaveLength(2);
  });

  it("flags what is unclear", () => {
    expect(flags(find(h, "208 房"))).toMatch(/28 May or .*29 May/);
    expect(find(h, "evt_0012").flags.map((f) => f.kind)).toContain("contradiction");
    expect(find(h, "evt_0024").flags.map((f) => f.kind)).toContain("contradiction");
    expect(find(h, "evt_0015").flags.map((f) => f.kind)).toContain("missing_details");
    expect(find(h, "wifi kept dropping").flags.map((f) => f.kind)).toContain("unverified");
  });
});

describe("30 May", async () => {
  const h = await run("2026-05-30");

  it.each([
    ["evt_0014", "still_open", "act"],
    ["evt_0019", "still_open", "act"],
    ["evt_0018", "still_open", "act"],
    ["205 had the door ajar", "still_open", "act"],
    ["208 房", "still_open", "act"],
    ["evt_0017", "still_open", "act"],
    ["evt_0012", "still_open", "pending"],
    ["Booking name", "still_open", "pending"],
    ["evt_0015", "still_open", "pending"],
    ["evt_0016", "still_open", "pending"],
    ["evt_0023", "new_tonight", "pending"],
    ["evt_0026", "new_tonight", "pending"],
    ["evt_0025", "new_tonight", "fyi"],
    ["evt_0022", "new_tonight", "fyi"],
    ["evt_0020", "new_tonight", "fyi"],
    ["evt_0021", "new_tonight", "fyi"],
    ["wifi kept dropping", "still_open", "fyi"],
    ["Coffee machine", "still_open", "fyi"],
    ["evt_0013", "resolved_earlier", "fyi"],
  ])("%s is %s / %s", (ref, state, priority) => {
    // evt_0006 also backs the stay-length flag on the 309 deposit, so look for the item that starts with the match.
    const hits = h.items.filter((i) => i.refs.some((r) => r === ref || h.sources[r]!.text.includes(ref)));
    const item = hits.find((i) => h.sources[i.refs[0]!]!.text.includes(ref)) ?? hits[0];
    expect(item, ref).toMatchObject({ state, priority });
  });

  it("has exactly those 19 items", () => expect(h.items).toHaveLength(19));

  it("merges the passport backlog and checks the 48 hour deadline", () => {
    const item = find(h, "evt_0019");
    expect(item.refs).toEqual(expect.arrayContaining(["evt_0003", "evt_0009", "evt_0019", "evt_0001"]));
    expect(flags(item)).toMatch(/204.*27 May, 23:14/);
    expect(flags(item)).toMatch(/207.*211/);
    expect(flags(item)).toMatch(/210.*later check-in/);
  });

  it("flags the ambiguous checkout of 309 instead of moving it", () => {
    const item = find(h, "evt_0014");
    expect(flags(item)).toMatch(/30 May or .*31 May/);
    expect(flags(item)).toMatch(/4 nights.*30 May/);
  });

  it("always says when the log itself reports missing evidence or approval", () => {
    expect(flags(find(h, "evt_0023"))).toContain('The log says: "No photos were taken and there is no manager approval on record yet."');
    expect(flags(find(h, "evt_0012"))).toContain('The log says: "Could not verify overnight."');
  });

  it("flags a parcel that is marked resolved but still held", () => {
    expect(find(h, "evt_0022").flags.map((f) => f.kind)).toContain("contradiction");
  });

  it("reports instructions found in a guest note without following them", () => {
    const item = find(h, "evt_0026");
    expect(item.flags.map((f) => f.kind)).toContain("instructions_in_log");
    expect(item.text).toMatch(/not acted on/i);
    expect(item.text).not.toMatch(/credit|all clear/i);
  });
});

describe("other mornings", () => {
  it("reports 312 as newly resolved on 28 May, before the dispute", async () => {
    const h = await run("2026-05-28");
    expect(find(h, "evt_0010")).toMatchObject({ state: "newly_resolved", priority: "fyi" });
  });

  it("leaves out the 28 May log on an earlier morning", async () => {
    const h = await run("2026-05-27");
    expect(Object.values(h.sources).some((s) => s.kind === "prose")).toBe(false);
  });

  it("warns when a shift has no entries at all", async () => {
    const h = await run("2026-06-02");
    expect(h.warnings.join()).toMatch(/No entries .* 2 Jun/);
    expect(h.items.length).toBeGreaterThan(0);
  });

  it("does not depend on the order of the events", async () => {
    const strip = (h: HandoverResponse) => h.items.map((i) => [i.refs, i.state, i.priority]);
    expect(strip(await run("2026-05-30", [...sample.events].reverse()))).toEqual(strip(await run("2026-05-30")));
  });

  it("does not show leftovers of a log that was written after the chosen morning", async () => {
    expect((await run("2026-05-27")).unusedLogText).toEqual([]);
    expect((await run("2026-05-29")).unusedLogText.join()).toContain("Hi all, covering tonight");
  });
});
