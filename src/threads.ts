import { nameParts, type Entry } from "./entries.ts";
import type { Flag, Priority, State } from "./schema.ts";
import { addDays, dayLabel, localDate, localHour, nightLabel, timeLabel, weekday } from "./shift.ts";

/** Everything logged about one issue, oldest first. */
export type Thread = {
  id: string;
  entries: Entry[];
  /** Rooms still open, or all rooms once the issue is closed. */
  rooms: string[];
  where: string;
  state: State;
  priority: Priority;
  flags: Flag[];
  /** Entries that are not part of the issue but support one of its flags. */
  support: string[];
  lastUpdate: string;
  updatedTonight: boolean;
};

const GENERIC = new Set(
  "room rooms guest guests night tonight morning staff team need needs needed repair repaired vendor maintenance follow followup fixed broken working still again today tomorrow yesterday this that with from they their there have been were when into then than will would could said says asked told call called front desk hotel floor place placed left some nobody before after until about near please chase issue problem open closed done resolved unresolved pending logged marked system overnight more came come went over only also just back".split(" "),
);
const stem = (w: string) => w.replace(/(ing|ed|es|s|e)$/, "");
/** The words that say what a text is about. */
export const subjectWords = (text: string) => new Set(text.toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !GENERIC.has(w)).map(stem));

type Subject = { brief: Set<string>; full: Set<string> };
const subjects = new WeakMap<Entry, Subject>();
function subjectOf(e: Entry): Subject {
  let s = subjects.get(e);
  if (!s) subjects.set(e, (s = { brief: subjectWords(e.summary ?? e.text), full: subjectWords(`${e.text} ${e.summary ?? ""}`) }));
  return s;
}
function shared(a: Set<string>, b: Set<string>) {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

/** One name must contain all of the other, so "Mr Chen" is Daniel Chen but Daniel Foo is not. An unnamed guest could be anyone. */
function sameGuest(a: Entry, b: Entry) {
  if (!a.guest || !b.guest) return true;
  const [short, long] = [nameParts(a.guest), nameParts(b.guest)].sort((x, y) => x.length - y.length) as [string[], string[]];
  return short.every((w) => long.includes(w));
}

/** Whether a later entry continues the same issue. A missed join shows two items; a wrong join can hide one, so this is strict. */
function continues(later: Entry, earlier: Entry): boolean {
  if (later.family !== earlier.family) return false;
  const aboutTheRoom = later.family === "room_condition" || later.family === "compliance";
  if (!aboutTheRoom && !sameGuest(later, earlier)) return false;
  if ((later.family === "guest_care" || later.family === "other") && earlier.status === "resolved") return false;

  if (!later.rooms.length && !earlier.rooms.length) {
    const [a, b] = [subjectOf(later).brief, subjectOf(earlier).brief];
    const overlap = shared(a, b);
    return overlap >= 2 && overlap * 2 >= Math.min(a.size, b.size);
  }
  if (!later.rooms.some((r) => earlier.rooms.includes(r))) return false;
  // Two faults or two complaints in one room are common, so there the subject has to match as well.
  const typeIsEnough = later.family !== "room_condition" && later.family !== "guest_care";
  return (typeIsEnough && later.type === earlier.type) || shared(subjectOf(later).full, subjectOf(earlier).full) >= 1;
}

function link(entries: Entry[]): Entry[][] {
  let threads: Entry[][] = [];
  for (const entry of entries) {
    const mine = threads.filter((t) => t.some((e) => continues(entry, e)));
    threads = [...threads.filter((t) => !mine.includes(t)), [...mine.flat(), entry]];
  }
  return threads.map((t) => t.sort((a, b) => a.at - b.at));
}

/** Rooms (or "*" when no room is known) whose latest entry is not resolved. */
function openRooms(entries: Entry[]): string[] {
  const open = new Map<string, boolean>();
  for (const e of entries) {
    if (e.rooms.length) open.delete("*");
    const keys = e.rooms.length ? e.rooms : open.size ? [...open.keys()] : ["*"];
    for (const k of keys) open.set(k, e.status !== "resolved");
  }
  return [...open].filter(([, isOpen]) => isOpen).map(([k]) => k);
}

const LEAVING = /\bcheck(?:s|ing)?[ -]?out\b|\bleaving\b|\bdepart(?:s|ing|ure)?\b|\bflight\b/i;
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** True when the entry names the given morning, by weekday (counted from the entry's own date) or by date. */
function namesMorning(e: Entry, morning: string, tz: string) {
  const text = `${e.text} ${e.summary ?? ""}`.toLowerCase();
  const from = localDate(e.at, tz);
  const byWeekday = DAY_NAMES.some((name, d) => text.includes(name) && addDays(from, (d - weekday(from) + 7) % 7) === morning);
  return byWeekday || new RegExp(`\\b${dayLabel(morning).toLowerCase()}`).test(text);
}

function priorityOf(entries: Entry[], isOpen: boolean, morning: string, tz: string): Priority {
  if (!isOpen) return "fyi";
  const last = entries.at(-1)!;
  if (entries.every((e) => e.urgency === "awareness" || e.status === "uncertain")) return "fyi";
  if (last.family === "compliance" || last.family === "occupancy") return "act";
  if (entries.some((e) => e.urgency === "urgent")) return "act";
  if (last.family === "billing" && LEAVING.test(last.text)) return "act";
  if (namesMorning(last, morning, tz)) return "act";
  return "pending";
}

/** "Night of 27 to 28 May" as it reads inside a sentence. */
export const inSentence = (when: string) => when.replace(/^Night/, "the night");

const TOMORROW = /\btomorrow\b|明天|明早|明日|\bbesok\b|\besok\b|\bmañana\b|\bdemain\b|\bmorgen\b|내일|พรุ่งนี้/i;
/** The writer admits that something is missing or unchecked. Tested one sentence at a time, so it stays fast on long text. */
const GAP = /\b(?:no (?:photos?|manager approval|approval|evidence|proof|receipt|record)|(?:could not|couldn't|unable to) (?:verify|confirm|check)|not (?:yet )?(?:verified|confirmed|approved))\b/i;
const STILL_HELD = /\b(holding|still (?:here|held|waiting|with us)|to be (?:collected|picked up)|awaiting)\b/i;

function flagsFor(entries: Entry[], open: string[], all: Entry[], tz: string): { flags: Flag[]; support: string[] } {
  const flags: Flag[] = [];
  const support: string[] = [];
  const last = entries.at(-1)!;

  for (const e of entries) {
    if (e.instructions) flags.push({ kind: "instructions_in_log", detail: "This note contains instructions aimed at this tool. They were not followed." });
    if (e.undated) flags.push({ kind: "undated", detail: "The log does not say which night this belongs to." });
    if (e.kind === "event" && !["resolved", "unresolved", "pending"].includes(e.rawStatus.toLowerCase()))
      flags.push({ kind: "unverified", detail: `Unknown status "${e.rawStatus}" treated as open.` });
  }
  if (!open.length) {
    if (last.status === "resolved" && STILL_HELD.test(last.text)) flags.push({ kind: "contradiction", detail: "Marked resolved, but the entry says something is still being held." });
    return { flags, support };
  }

  entries.forEach((e, i) => {
    const reopened = e.status === "resolved" && entries.slice(i + 1).find((x) => x.status !== "resolved" && (!e.rooms.length || !x.rooms.length || x.rooms.some((r) => e.rooms.includes(r))));
    if (reopened) flags.push({ kind: "contradiction", detail: `Records disagree: the entry from ${inSentence(e.when)} is marked resolved, but a later one, from ${inSentence(reopened.when)}, is not.` });
  });
  const gap = last.text.match(/[^.!?]+[.!?]?/g)?.find((sentence) => GAP.test(sentence))?.trim();
  if (gap) flags.push({ kind: "unverified", detail: `The log says: "${gap}"` });
  if (last.status === "uncertain") flags.push({ kind: "unverified", detail: "The log does not confirm this was fixed." });
  if (entries.every((e) => !e.rooms.length && !e.guest) && (last.family === "guest_care" || last.status === "uncertain"))
    flags.push({ kind: "missing_details", detail: "The entry does not identify the room or the guest." });

  for (const e of entries) {
    const word = e.text.match(TOMORROW)?.[0];
    if (!word || !(LEAVING.test(e.text) || e.kind === "prose") || (e.kind === "event" && localHour(e.at, tz) >= 7)) continue;
    const day = e.morning ?? localDate(e.at, tz);
    const stay = all.flatMap((x) => {
      const nights = x.text.match(/\bstaying (\d+) nights?\b/i)?.[1];
      if (!nights || !sameGuest(x, e) || !x.rooms.some((r) => e.rooms.includes(r))) return [];
      const arrival = localHour(x.at, tz) < 7 ? addDays(localDate(x.at, tz), -1) : localDate(x.at, tz);
      support.push(x.id);
      return [` The stay length (${nights} nights, logged ${inSentence(x.when)}) points to ${dayLabel(addDays(arrival, Number(nights)))}.`];
    });
    const written = e.morning ? `during ${inSentence(nightLabel(e.morning))}` : `at ${timeLabel(e.at, tz)}`;
    flags.push({ kind: "ambiguous_date", detail: `"${word}" was written ${written}, so it could mean ${dayLabel(day)} or ${dayLabel(addDays(day, 1))}.${stay.join("")}` });
  }

  const rule = entries.map((e) => e.text.match(/(\d+) hours (?:from|of|after) check-?in/i)).find(Boolean);
  if (rule) {
    const unknown: string[] = [];
    for (const room of open) {
      const firstLogged = entries.find((e) => e.rooms.includes(room))!;
      const checkIns = all.filter((e) => e.family === "occupancy" && e.rooms.includes(room) && (e.type === "check_in" || e.status === "resolved"));
      const before = checkIns.filter((c) => c.at <= firstLogged.at && sameGuest(c, firstLogged)).at(-1);
      const later = checkIns.find((c) => c.at > firstLogged.at);
      if (before) {
        support.push(before.id);
        flags.push({ kind: "deadline", detail: `Room ${room}: checked in ${timeLabel(before.at, tz)}, so the ${rule[1]} hour deadline was ${timeLabel(before.at + Number(rule[1]) * 3_600_000, tz)}.` });
      } else unknown.push(room);
      if (later) {
        support.push(later.id);
        flags.push({ kind: "missing_details", detail: `Room ${room} has a later check-in (${inSentence(later.when)}), so confirm whose passport is outstanding.` });
      }
    }
    if (unknown.length) flags.push({ kind: "deadline", detail: `No check-in time on record for ${unknown.join(", ")}, so the ${rule[1]} hour deadline cannot be confirmed.` });
  }
  return { flags, support };
}

const RANK: Record<Priority, number> = { act: 0, pending: 1, fyi: 2 };

/** Builds the threads worth reporting on a morning from entries already cut off at `end`. */
export function buildThreads(entries: Entry[], morning: string, window: { prevEnd: number; end: number }, tz: string): Thread[] {
  const sorted = entries.filter((e) => e.at <= window.end).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, "en", { numeric: true }));

  const threads = link(sorted).flatMap((list): Thread[] => {
    const open = openRooms(list);
    const earlier = list.filter((e) => e.at <= window.prevEnd);
    const wasOpen = openRooms(earlier).length > 0;
    const activeTonight = list.length > earlier.length;
    const last = list.at(-1)!;

    let state: State;
    if (wasOpen) state = open.length ? "still_open" : "newly_resolved";
    else if (activeTonight) state = "new_tonight";
    else {
      // Closed before this shift: worth one mention the morning after it closed, and only if it had been carried over.
      const closedLastShift = last.at > window.prevEnd - (window.end - window.prevEnd);
      const wasCarried = openRooms(list.filter((e) => e.at <= window.prevEnd - (window.end - window.prevEnd))).length > 0;
      if (!closedLastShift || !wasCarried) return [];
      state = "resolved_earlier";
    }

    const rooms = [...new Set(list.flatMap((e) => e.rooms))].filter((r) => !open.length || open.includes(r));
    const place = list.map((e) => e.place).find(Boolean)?.replace(/^./, (c) => c.toUpperCase());
    const { flags, support } = flagsFor(list, open, sorted, tz);
    return [{
      id: `t_${list[0]!.id}`,
      entries: list,
      rooms,
      where: place ?? (rooms.length ? `Room${rooms.length > 1 ? "s" : ""} ${rooms.join(", ")}` : ""),
      state,
      priority: priorityOf(list, open.length > 0, morning, tz),
      flags,
      support: [...new Set(support)].filter((id) => !list.some((e) => e.id === id)),
      lastUpdate: last.when,
      updatedTonight: activeTonight,
    }];
  });

  const urgent = (t: Thread) => (t.entries.some((e) => e.urgency === "urgent") ? 0 : 1);
  return threads.sort((a, b) => RANK[a.priority] - RANK[b.priority] || urgent(a) - urgent(b) || a.entries[0]!.at - b.entries[0]!.at || a.id.localeCompare(b.id, "en", { numeric: true }));
}
