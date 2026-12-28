import { sourceText } from "./compose.ts";
import { eventToEntry, type Entry } from "./entries.ts";
import { verifyNotes, type ProseNote } from "./prose.ts";
import type { HandoverRequest, HandoverResponse, HotelEvent } from "./schema.ts";
import { dayLabel, shiftWindow } from "./shift.ts";
import { buildThreads } from "./threads.ts";

export type Deps = {
  /** Reads the free-text log. Throws when it cannot. */
  extract: (prose: string, events: HotelEvent[]) => Promise<ProseNote[]>;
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
  const base = { morningDate, hotel: { id: hotel.id, name: hotel.name } };
  const warnings: string[] = [];
  const prose = input.proseText.trim();
  if (input.events.length === 0 && prose === "") {
    return { ...base, items: [], sources: {}, warnings: ["No input received; verify the feed."] };
  }

  const window = shiftWindow(morningDate, tz);
  const events = uniqueEvents(input.events, warnings);
  const entries: Entry[] = events.map((e) => eventToEntry(e, tz));

  if (prose) {
    if (!deps?.extract) throw new Error("no prose extractor configured");
    const notes = await deps.extract(input.proseText, events);
    const verified = verifyNotes(notes, input.proseText, tz, entries, morningDate);
    entries.push(...verified.entries);
    if (verified.rejected.length) warnings.push(`${verified.rejected.length} note(s) read from the written log could not be matched to its text and were left out; check the log.`);
    if (verified.uncoveredRooms.length) warnings.push(`The written log mentions ${verified.uncoveredRooms.join(", ")} in text that did not become an item; check the log.`);
    if (!verified.entries.length) warnings.push("Nothing could be read from the written log; check the log.");
  }

  const known = entries.filter((e) => e.at <= window.end);
  if (!known.some((e) => e.at > window.prevEnd)) warnings.push(`No entries recorded for the shift ending ${dayLabel(morningDate)} 07:00; verify the feed.`);

  const threads = buildThreads(known, morningDate, window, tz);
  const items = threads.map((t) => ({
    id: t.id,
    text: sourceText(t),
    priority: t.priority,
    state: t.state,
    refs: [...t.entries.map((e) => e.id), ...t.support],
    rooms: t.rooms,
    flags: t.flags,
    lastUpdate: t.lastUpdate,
  }));
  const used = new Set(items.flatMap((i) => i.refs));
  const sources = Object.fromEntries(known.filter((e) => used.has(e.id)).map((e) => [e.id, { text: e.text, kind: e.kind, when: e.when, status: e.rawStatus }]));
  return { ...base, items, sources, warnings };
}
