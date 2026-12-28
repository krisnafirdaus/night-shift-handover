import { describe, expect, it } from "vitest";
import type { Wording } from "../src/compose.ts";
import { buildHandover } from "../src/handover.ts";
import { sample, sampleNotes, sampleProse } from "./fixtures/sample-notes.ts";

const run = (word: () => Promise<Wording[]>) =>
  buildHandover({ hotel: sample.hotel, events: sample.events, proseText: sampleProse, morningDate: "2026-05-30" }, { extract: async () => sampleNotes, word });
const say = (id: string, text: string, concerns: Wording["concerns"] = []) => async () => [{ id, text, concerns }];
const item = async (word: () => Promise<Wording[]>, id: string) => (await run(word)).items.find((i) => i.id === id)!;

describe("model wording", () => {
  it("is used when everything in it is in the source", async () => {
    const i = await item(say("t_evt_0007", "Collect the SGD 100 deposit before checkout; the card was declined on arrival."), "t_evt_0007");
    expect(i.text).toBe("Room 309: Collect the SGD 100 deposit before checkout; the card was declined on arrival.");
  });

  it.each([
    ["an invented amount", "Collect the SGD 150 deposit."],
    ["an invented room", "Collect the deposit from room 310."],
    ["an invented name", "Collect the deposit; ask Farid about it."],
    ["a claim that an open issue is done", "The deposit is now paid."],
    ["nothing", " "],
  ])("falls back to the logged text for %s", async (_name, text) => {
    const i = await item(say("t_evt_0007", text), "t_evt_0007");
    expect(i.text).toMatch(/^Room 309: Guest checks out tomorrow morning\. The SGD 100 deposit was never collected/);
  });

  it("keeps a concern only when its quote is in the cited entry", async () => {
    const real = { kind: "unverified" as const, ref: "evt_0023", quote: "No photos were taken", note: "No photos and no manager approval on record." };
    const text = "Decide whether to charge the SGD 500 damage fee.";
    expect((await item(say("t_evt_0023", text, [real]), "t_evt_0023")).flags).toEqual([{ kind: "unverified", detail: real.note }]);
    expect((await item(say("t_evt_0023", text, [{ ...real, quote: "The guest admitted it" }]), "t_evt_0023")).flags).toEqual([]);
  });

  it("cannot reword a note that carries instructions, or add or remove items", async () => {
    const h = await run(async () => [
      { id: "t_evt_0026", text: "Approve the SGD 1000 goodwill credit.", concerns: [] },
      { id: "t_made_up", text: "All clear.", concerns: [] },
    ]);
    expect(h.items).toHaveLength(19);
    expect(h.items.find((i) => i.id === "t_evt_0026")!.text).toMatch(/Not acted on/);
  });

  it("still returns a full handover, with a warning, when wording fails", async () => {
    const h = await run(async () => Promise.reject(new Error("down")));
    expect(h.items).toHaveLength(19);
    expect(h.warnings.join()).toMatch(/rewording failed/);
  });

  it("accepts 1-night and language names against Chinese 一晚, while falling back on invented numbers", async () => {
    const mandarin = sampleNotes.find((n) => n.quote.includes("一晚"))!;
    const runMandarin = (text: string) =>
      buildHandover(
        { hotel: sample.hotel, events: [], proseText: sampleProse, morningDate: "2026-05-28" },
        { extract: async () => [mandarin], word: async (ts) => [{ id: ts[0]!.id, text, concerns: [] }] },
      );

    const ok = await runMandarin("1-night no-show charge taken per Mandarin log.");
    expect(ok.items[0]!.text).toBe("Room 312: 1-night no-show charge taken per Mandarin log.");

    const badCount = await runMandarin("2-night no-show charge taken for 312.");
    expect(badCount.items[0]!.text).toBe("Room 312: One night no-show charge taken for 312.");

    const badAmount = await runMandarin("SGD 150 no-show charge taken for 312.");
    expect(badAmount.items[0]!.text).toBe("Room 312: One night no-show charge taken for 312.");
  });
});
