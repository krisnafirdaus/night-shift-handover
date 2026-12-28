import { describe, expect, it } from "vitest";
import { locate, verifyNotes, type ProseNote } from "../src/prose.ts";
import { sampleNotes, sampleProse } from "./fixtures/sample-notes.ts";

const verify = (over: Partial<ProseNote>, prose = sampleProse) => verifyNotes([{ ...sampleNotes[1]!, ...over }], prose, "+08:00", "2026-05-30");

describe("verifyNotes", () => {
  it("accepts every note of the sample and leaves no room number unexplained", () => {
    const v = verifyNotes(sampleNotes, sampleProse, "+08:00", "2026-05-30");
    expect(v.rejected).toEqual([]);
    expect(v.entries).toHaveLength(sampleNotes.length);
    expect(v.uncoveredRooms).toEqual([]);
  });

  it("rejects a quote that is not in the log", () => {
    expect(verify({ quote: "Room 112 aircon — the manager approved a full refund." })).toMatchObject({ entries: [], rejected: ["quote_not_in_log"] });
  });

  it("drops rooms, guests and summaries the quote does not support", () => {
    const [entry] = verify({ rooms: ["112", "999"], guest: "Mr Smith", summary: "Repair costs SGD 400." }).entries;
    expect(entry).toMatchObject({ rooms: ["112"], guest: null, summary: null });
  });

  it("does not trust a night the heading does not name", () => {
    expect(verify({ morning: "2026-05-30" }).entries[0]).toMatchObject({ undated: true });
    expect(verify({ morning: "2026-02-30" }).entries[0]).toMatchObject({ undated: true });
    expect(verify({ morning: "2026-05-28" }).entries[0]).toMatchObject({ undated: false });
  });

  it("names a room the notes skipped", () => {
    expect(verifyNotes(sampleNotes.filter((n) => !n.rooms.includes("208")), sampleProse, "+08:00", "2026-05-30").uncoveredRooms).toEqual(["208"]);
  });

  it("returns the original characters when quote marks or spacing differ", () => {
    expect(locate(`it's "fine" - really`, "So  it’s “fine” –\n really.")?.text).toBe("it’s “fine” –\n really");
  });

  it("recovers room numbers from place when rooms is empty and quote supports them", () => {
    const corridor = sampleNotes.find((n) => n.place?.includes("215"))!;
    const [entry] = verifyNotes([{ ...corridor, rooms: [] }], sampleProse, "+08:00", "2026-05-30").entries;
    expect(entry).toMatchObject({ rooms: ["215"], place: "2nd floor corridor near 215" });
  });

  it("accepts 1-night in summary for Mandarin 一晚, while rejecting invented numbers", () => {
    const mandarin = sampleNotes.find((n) => n.quote.includes("一晚"))!;
    const [ok] = verifyNotes([{ ...mandarin, summary: "1-night no-show charge taken for 312." }], sampleProse, "+08:00", "2026-05-30").entries;
    expect(ok!.summary).toBe("1-night no-show charge taken for 312.");

    const [badAmount] = verifyNotes([{ ...mandarin, summary: "SGD 400 no-show charge taken for 312." }], sampleProse, "+08:00", "2026-05-30").entries;
    expect(badAmount!.summary).toBeNull();

    const [badCount] = verifyNotes([{ ...mandarin, summary: "2 nights no-show charge taken for 312." }], sampleProse, "+08:00", "2026-05-30").entries;
    expect(badCount!.summary).toBeNull();
  });

  it("keeps the parts of the log that no note quotes", () => {
    const left = (notes: ProseNote[]) => verifyNotes(notes, sampleProse, "+08:00", "2026-05-30").leftovers.map((l) => l.text).join(" | ");
    expect(left(sampleNotes)).not.toMatch(/Coffee machine|Room 112/);
    expect(left(sampleNotes)).not.toMatch(/Some nights the front-desk|Few things/);
    expect(left(sampleNotes.filter((n) => n.place !== "back office"))).toContain("Coffee machine in the back is acting up too");
  });
});
