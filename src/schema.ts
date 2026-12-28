import { z } from "zod";

export const HotelEvent = z.object({
  id: z.string().min(1),
  timestamp: z.iso.datetime({ offset: true }),
  type: z.string().min(1),
  room: z.string().nullish(),
  guest: z.string().nullish(),
  description: z.string(),
  status: z.string(),
});

export const HandoverRequest = z.object({
  hotel: z.object({
    id: z.string().min(1),
    name: z.string(),
    timezone: z.string().regex(/^[+-](0\d|1[0-4]):[0-5]\d$/, "must be an offset such as +08:00"),
  }),
  events: z.array(HotelEvent).max(5000),
  proseText: z.string(),
  morningDate: z.iso.date(),
});

export type HotelEvent = z.infer<typeof HotelEvent>;
export type HandoverRequest = z.infer<typeof HandoverRequest>;

export type Priority = "act" | "pending" | "fyi";
export type State = "still_open" | "newly_resolved" | "new_tonight" | "resolved_earlier";

export type Flag = {
  kind:
    | "missing_details"
    | "ambiguous_date"
    | "contradiction"
    | "unverified"
    | "deadline"
    | "instructions_in_log"
    | "undated";
  detail: string;
};

export type HandoverItem = {
  id: string;
  /** Location that `text` starts with, such as "Room 309"; empty when none was logged. */
  where: string;
  text: string;
  priority: Priority;
  state: State;
  refs: string[];
  rooms: string[];
  flags: Flag[];
  /** When the newest entry behind this item was logged. */
  lastUpdate: string;
};

export type Source = { text: string; kind: "event" | "prose"; when: string; status: string };

export type HandoverResponse = {
  morningDate: string;
  hotel: { id: string; name: string };
  items: HandoverItem[];
  sources: Record<string, Source>;
  warnings: string[];
  /** Parts of the written log that did not become an item, word for word, so nothing in it is lost. */
  unusedLogText: string[];
};
