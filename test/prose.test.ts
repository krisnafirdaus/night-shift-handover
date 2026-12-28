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

  it("gives a note the night of the heading it stands under when the model gets its date wrong", () => {
    const notes = sampleNotes.map((n) => (n.rooms.includes("208") ? { ...n, morning: "2026-05-29", heading: null } : n));
    expect(verifyNotes(notes, sampleProse, "+08:00", "2026-05-30").entries.find((e) => e.rooms.includes("208"))).toMatchObject({ undated: false, morning: "2026-05-28" });
  });

  it("does not carry a night across the next heading", () => {
    const prose = "## Night of 9 to 10 Jun\n\n- Room 101 tap drips.\n\n## Another night\n\n- Room 102 tap drips.";
    const base = { ...sampleNotes[1]!, summary: "Tap drips.", heading: "## Night of 9 to 10 Jun", morning: "2026-06-10" };
    const v = verifyNotes([{ ...base, quote: "Room 101 tap drips.", rooms: ["101"] }, { ...base, quote: "Room 102 tap drips.", rooms: ["102"], heading: null, morning: null }], prose, "+08:00", "2026-06-12");
    expect(v.entries.map((e) => e.undated)).toEqual([false, true]);
  });

  it("accepts the same amount written with another thousands separator", () => {
    const v = verifyNotes([{ ...sampleNotes[1]!, quote: "bayar deposit Rp 300.000 tunai", rooms: [], summary: "Deposit of Rp 300,000 paid in cash." }], "bayar deposit Rp 300.000 tunai", "+07:00", "2026-06-10");
    expect(v.entries[0]!.summary).toContain("300,000");
    const wrong = verifyNotes([{ ...sampleNotes[1]!, quote: "bayar deposit Rp 300.000 tunai", rooms: [], summary: "Deposit of Rp 3,000,000 paid." }], "bayar deposit Rp 300.000 tunai", "+07:00", "2026-06-10");
    expect(wrong.entries[0]!.summary).toBeNull();
  });
});
