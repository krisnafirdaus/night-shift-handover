import { readFileSync } from "node:fs";
import type { ProseNote } from "../../src/prose.ts";

export const sample = JSON.parse(readFileSync("data/events.json", "utf8"));
export const sampleProse = readFileSync("data/night-logs.md", "utf8");

/** The paragraph of the sample log that contains `needle`, exactly as written. */
const para = (needle: string) => {
  const hit = sampleProse.split("\n\n").find((p) => p.includes(needle));
  if (!hit) throw new Error(`no paragraph with ${needle}`);
  return hit.replace(/^- /, "");
};

const note = (needle: string, rest: Partial<ProseNote>): ProseNote => ({
  heading: "## Night of Wed 27 May → morning Thu 28 May (relief cover — system was down)",
  morning: "2026-05-28",
  quote: para(needle),
  rooms: [],
  place: null,
  guest: null,
  family: "room_condition",
  status: "open",
  urgency: "follow_up",
  summary: "",
  relatesTo: [],
  instructions: false,
  ...rest,
});

/** Hand-written stand-in for the model's reading of data/night-logs.md. */
export const sampleNotes: ProseNote[] = [
  note("gentleman in 210", { rooms: ["210"], family: "occupancy", status: "resolved", urgency: "awareness", summary: "Late check-in to 210 around 1am, deposit taken." }),
  note("Room 112 aircon", { rooms: ["112"], summary: "Aircon compressor has failed; the part must be ordered. 112 stays out of order." }),
  note("The leak in the 2nd floor", { rooms: ["215"], place: "2nd floor corridor near 215", urgency: "urgent", summary: "Corridor leak near 215 got worse; building management did not come." }),
  note("312 那个", { rooms: ["312"], family: "billing", status: "resolved", summary: "One night no-show charge taken for 312." }),
  note("wifi kept dropping", { place: "upper floor room", status: "uncertain", urgency: "awareness", summary: "Wifi kept dropping in an unidentified upper floor room; assumed sorted." }),
  note("309 — the guy", { rooms: ["309"], family: "billing", summary: "Deposit for 309 still not collected." }),
  note("noticed 205", { rooms: ["205"], guest: "Mr Chen", family: "occupancy", summary: "205 looks unoccupied but the system still shows Mr Chen in-house." }),
  note("208 房", { rooms: ["208"], urgency: "urgent", summary: "Safe in 208 will not open; the guest's passport and cash are inside and they have a flight." }),
  note("Coffee machine", { place: "back office", urgency: "awareness", quote: "Coffee machine in the back is acting up too but that's a daytime problem.", summary: "Coffee machine in the back is acting up." }),
];
