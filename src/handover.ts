import { applyWording, reworded, type Word } from "./compose.ts";
import { eventToEntry, type Entry } from "./entries.ts";
import { verifyNotes, type ProseNote } from "./prose.ts";
import type { HandoverRequest, HandoverResponse, HotelEvent } from "./schema.ts";
import { dayLabel, shiftWindow } from "./shift.ts";
import { buildThreads } from "./threads.ts";

export type Log = (level: "info" | "warn", event: string, fields: object) => void;

export type Deps = {
  /** Reads the free-text log. Throws when it cannot. */
  extract: (prose: string, events: HotelEvent[]) => Promise<ProseNote[]>;
  /** Words the threads. When it fails, the logged text is used instead. */
  word: Word;
  log: Log;
};

/** Drops exact repeats and renames a reused id, so no entry silently replaces another. */
function uniqueEvents(events: HotelEvent[], warnings: string[]): HotelEvent[] {
  const seen = new Map<string, string>();
  return events.flatMap((e) => {
    const body = JSON.stringify(e);
    if (seen.get(e.id) === body) return [];
    if (!seen.has(e.id)) return seen.set(e.id, body), [e];
    warnings.push(`Event id ${e.id} is used more than once with different content; every version is kept.`);
    let n = 2;
    while (seen.has(`${e.id}#${n}`)) n++;
    seen.set(`${e.id}#${n}`, body);
    return [{ ...e, id: `${e.id}#${n}` }];
  });
}

export async function buildHandover(input: HandoverRequest, deps?: Partial<Deps>): Promise<HandoverResponse> {
  const { hotel, morningDate } = input;
  const tz = hotel.timezone;
  const log: Log = deps?.log ?? (() => {});
  const base = { morningDate, hotel: { id: hotel.id, name: hotel.name } };
  const warnings: string[] = [];
  let unusedLogText: string[] = [];
  const prose = input.proseText.trim();
  if (input.events.length === 0 && prose === "") {
    return { ...base, items: [], sources: {}, unusedLogText: [], warnings: ["No input received; verify the feed."] };
  }

  const window = shiftWindow(morningDate, tz);
  const events = uniqueEvents(input.events, warnings);
  const entries: Entry[] = events.map((e) => eventToEntry(e, tz));

  if (prose) {
    if (!deps?.extract) throw new Error("no prose extractor configured");
    const notes = await deps.extract(input.proseText, events);
    const verified = verifyNotes(notes, input.proseText, tz, morningDate);
    entries.push(...verified.entries);
    unusedLogText = verified.leftovers.filter((l) => !l.morning || l.morning <= morningDate).map((l) => l.text);
    log(verified.rejected.length || verified.uncoveredRooms.length ? "warn" : "info", "prose.verified", {
      notes: notes.length,
      accepted: verified.entries.length,
      rejected: verified.rejected,
      undated: verified.entries.filter((e) => e.undated).length,
      uncoveredRooms: verified.uncoveredRooms,
      leftovers: verified.leftovers.length,
    });
    if (verified.rejected.length) warnings.push(`${verified.rejected.length} note(s) read from the written log could not be matched to its text and were left out; check the log.`);
    if (verified.uncoveredRooms.length) warnings.push(`The written log mentions ${verified.uncoveredRooms.join(", ")} in text that did not become an item; check the log.`);
    if (!verified.entries.length) warnings.push("Nothing could be read from the written log; check the log.");
  }

  const known = entries.filter((e) => e.at <= window.end);
  if (!known.some((e) => e.at > window.prevEnd)) warnings.push(`No entries recorded for the shift ending ${dayLabel(morningDate)} 07:00; verify the feed.`);

  const threads = buildThreads(known, morningDate, window, tz);
  let worded = applyWording(threads, []);
  if (deps?.word && reworded(threads).length) {
    try {
      worded = applyWording(threads, await deps.word(reworded(threads)));
      const fallbacks = worded.filter((w) => w.fallback).map((w) => ({ item: w.id, reason: w.fallback }));
      log(fallbacks.length ? "warn" : "info", "wording.checked", { items: threads.length, fallbacks });
    } catch (err) {
      log("warn", "wording.failed", { code: (err as { code?: string }).code ?? "unknown" });
      warnings.push("Items show the logged text because rewording failed; the facts and priorities are complete.");
    }
  }

  const items = threads.map((t, i) => ({
    id: t.id,
    where: t.where,
    text: worded[i]!.text,
    priority: t.priority,
    state: t.state,
    refs: [...t.entries.map((e) => e.id), ...t.support],
    rooms: t.rooms,
    flags: worded[i]!.flags,
    lastUpdate: t.lastUpdate,
  }));
  const used = new Set(items.flatMap((i) => i.refs));
  const sources = Object.fromEntries(known.filter((e) => used.has(e.id)).map((e) => [e.id, { text: e.text, kind: e.kind, when: e.when, status: e.rawStatus }]));
  const count = (p: string) => items.filter((i) => i.priority === p).length;
  log("info", "handover.generated", {
    eventsReceived: input.events.length,
    entriesAfterCutoff: entries.length - known.length,
    act: count("act"),
    pending: count("pending"),
    fyi: count("fyi"),
    openItems: items.filter((i) => i.state === "still_open").length,
    warnings: warnings.length,
  });
  return { ...base, items, sources, warnings, unusedLogText };
}
