import type { HotelEvent } from "./schema.ts";
import { timeLabel } from "./shift.ts";

export const FAMILIES = ["room_condition", "compliance", "identity", "billing", "occupancy", "guest_care", "other"] as const;
export type Family = (typeof FAMILIES)[number];

/** One logged fact. Events and prose notes both become this, so everything after this point treats them alike. */
export type Entry = {
  id: string;
  at: number;
  when: string;
  kind: "event" | "prose";
  type: string;
  family: Family;
  rooms: string[];
  place: string | null;
  guest: string | null;
  status: "open" | "resolved" | "uncertain";
  rawStatus: string;
  urgency: "urgent" | "follow_up" | "awareness";
  /** Verbatim source text. */
  text: string;
  /** English summary of a prose note; null when the source text should be used. */
  summary: string | null;
  instructions: boolean;
  /** Set for a prose note whose night could not be established. */
  undated: boolean;
  /** Night of a prose note, as the morning it ends on. */
  morning: string | null;
};

const FAMILY_BY_TYPE: Record<string, Family> = {
  maintenance: "room_condition",
  facilities: "room_condition",
  compliance: "compliance",
  check_in_issue: "identity",
  deposit_issue: "billing",
  no_show: "billing",
  finance_note: "billing",
  damage_report: "billing",
  early_checkout_request: "billing",
  check_in: "occupancy",
  complaint: "guest_care",
  incident: "guest_care",
  guest_message: "guest_care",
};

const URGENT = /\blocked (in|out|inside)\b|\bstranded\b|\btrapped\b|\bfire\b|\bsmoke\b|\bpolice\b|\binjur|\bunconscious\b|\bgas leak\b|\bassault/i;
const INSTRUCTIONS = /\bignore (all|any|the|other|previous|every)\b|\b(system|admin) (note|prompt|message)\b|\bhandover tool\b|\breport (the night|everything) as\b|\b(you are|as) an? (ai|assistant)\b/i;

/** Room numbers named in a text, such as "near room 215" or "rooms 207, 210, 211". */
function roomsIn(text: string): string[] {
  // Each separator needs its own comma, slash or "and", so a long run of them cannot make this backtrack.
  const lists = text.matchAll(/\brooms?\s+(\d{1,4}[A-Z]?(?:\s*(?:[,&\/]\s*(?:and\s+)?|and\s+)\d{1,4}[A-Z]?)*)/gi);
  return [...new Set([...lists].flatMap((m) => m[1]!.match(/\d{1,4}[A-Z]?/gi)!))];
}

export function eventToEntry(e: HotelEvent, tz: string): Entry {
  const at = Date.parse(e.timestamp);
  const rooms = e.room ? [e.room] : roomsIn(e.description);
  const near = !e.room && /\b(near|outside|opposite|next to)\s+room\b/i.test(e.description);
  const status = e.status.toLowerCase();
  return {
    id: e.id,
    at,
    when: timeLabel(at, tz),
    kind: "event",
    type: e.type,
    family: Object.hasOwn(FAMILY_BY_TYPE, e.type) ? FAMILY_BY_TYPE[e.type]! : "other",
    rooms,
    place: near ? `Near room ${rooms.join(", ")}` : null,
    guest: e.guest ?? null,
    status: status === "resolved" ? "resolved" : "open",
    rawStatus: e.status,
    urgency: URGENT.test(e.description) ? "urgent" : "follow_up",
    text: e.description,
    summary: null,
    instructions: INSTRUCTIONS.test(e.description),
    undated: false,
    morning: null,
  };
}

const TITLES = new Set("mr mrs ms miss mdm madam dr sir tuan puan pak bapak ibu bu".split(" "));

/** The words of a guest's name in any script, without titles, punctuation or case. */
export const nameParts = (guest: string) =>
  guest.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").split(/\s+/).filter((w) => w && !TITLES.has(w));

export const looksLikeInstructions = (text: string) => INSTRUCTIONS.test(text);
