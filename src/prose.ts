import { z } from "zod";
import { FAMILIES, looksLikeInstructions, type Entry } from "./entries.ts";
import { addDays, nightLabel, shiftEnd } from "./shift.ts";

/** What the model returns for each note it finds in the free-text log. Nothing here is trusted until verifyNotes. */
export const ProseNote = z.object({
  heading: z.string().nullable(),
  morning: z.string().nullable(),
  quote: z.string(),
  rooms: z.array(z.string()),
  place: z.string().nullable(),
  guest: z.string().nullable(),
  family: z.enum(FAMILIES),
  status: z.enum(["open", "resolved", "uncertain"]),
  urgency: z.enum(["urgent", "follow_up", "awareness"]),
  summary: z.string(),
  relatesTo: z.array(z.string()),
  instructions: z.boolean(),
});
export type ProseNote = z.infer<typeof ProseNote>;

const plain = (c: string) => (/[‘’]/.test(c) ? "'" : /[“”]/.test(c) ? '"' : /[–—]/.test(c) ? "-" : c);

/** Finds `quote` in `text`, ignoring only whitespace, quote-mark and dash style. Returns the original characters. */
export function locate(quote: string, text: string): { start: number; text: string } | null {
  const chars: string[] = [];
  const index: number[] = [];
  [...text.matchAll(/\s+|\S/gu)].forEach((m) => {
    chars.push(/^\s/.test(m[0]) ? " " : plain(m[0]));
    index.push(m.index);
  });
  const needle = [...quote.trim().replace(/\s+/g, " ")].map(plain);
  if (needle.length === 0) return null;
  for (let i = 0; i + needle.length <= chars.length; i++) {
    if (needle.every((c, k) => chars[i + k] === c)) {
      const start = index[i]!;
      const next = index[i + needle.length];
      return { start, text: text.slice(start, next).trimEnd() };
    }
  }
  return null;
}

export const numbersIn = (text: string) => text.match(/\d+(?:[.,:]\d+)*/g) ?? [];

function isDate(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && addDays(s, 0) === s;
}

/** The night is accepted only if the heading exists in the log and names that morning or the evening before it. */
function verifiedMorning(note: ProseNote, prose: string): string | null {
  if (!note.morning || !isDate(note.morning) || !note.heading || !locate(note.heading, prose)) return null;
  const days = numbersIn(note.heading).flatMap((n) => n.split(/[.,:]/)).map(Number);
  const named = [note.morning, addDays(note.morning, -1)].some((d) => days.includes(Number(d.slice(8))));
  const year = note.heading.match(/\b20\d\d\b/)?.[0];
  return named && (!year || year === note.morning.slice(0, 4)) ? note.morning : null;
}

export type Verified = { entries: Entry[]; rejected: string[]; uncoveredRooms: string[] };

/**
 * Turns model notes into entries, keeping only what the log itself supports.
 * `fallbackMorning` places notes whose night is unknown, so they are shown (flagged) rather than lost.
 */
export function verifyNotes(notes: ProseNote[], prose: string, tz: string, events: Entry[], fallbackMorning: string): Verified {
  const rejected: string[] = [];
  const found = notes.flatMap((note) => {
    const hit = locate(note.quote, prose);
    if (!hit) rejected.push("quote_not_in_log");
    return hit ? [{ note, hit }] : [];
  });
  found.sort((a, b) => a.hit.start - b.hit.start);

  const perNight = new Map<string, number>();
  const entries = found.map(({ note, hit }): Entry => {
    const morning = verifiedMorning(note, prose);
    const night = morning ?? fallbackMorning;
    const label = morning ?? "undated";
    const n = (perNight.get(label) ?? 0) + 1;
    perNight.set(label, n);

    const digits = new Set(numbersIn(hit.text));
    const rooms = note.rooms.filter((r) => digits.has(r));
    const guest = note.guest && note.guest.split(/\s+/).some((w) => w.length > 2 && hit.text.includes(w)) ? note.guest : null;
    const at = shiftEnd(night, tz);
    return {
      id: `log_${label}_${n}`,
      at,
      when: morning ? nightLabel(morning) : "Night not stated in the log",
      kind: "prose",
      type: note.family,
      family: note.family,
      rooms,
      place: note.place && numbersIn(note.place).every((d) => digits.has(d) || hit.text.includes(d)) ? note.place : null,
      guest,
      status: note.status,
      rawStatus: note.status,
      urgency: note.urgency,
      text: hit.text,
      summary: note.summary.trim() && numbersIn(note.summary).every((d) => hit.text.includes(d)) ? note.summary.trim() : null,
      relatesTo: note.relatesTo.filter((id) => {
        const e = events.find((x) => x.id === id);
        return e && e.at <= at && (!e.rooms.length || !rooms.length || e.rooms.some((r) => rooms.includes(r)));
      }),
      instructions: note.instructions || looksLikeInstructions(hit.text),
      undated: !morning,
      morning,
    };
  });

  // A room number in the log that no note quotes means the model skipped something.
  let rest = prose;
  for (const e of entries) rest = rest.replace(e.text, " ");
  const uncoveredRooms = [...new Set(rest.match(/\b(?!(?:19|20)\d\d\b)\d{3,4}\b/g) ?? [])];
  return { entries, rejected, uncoveredRooms };
}
