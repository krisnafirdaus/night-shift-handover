import type { HandoverRequest, HandoverResponse } from "./schema.ts";

export async function buildHandover(input: HandoverRequest): Promise<HandoverResponse> {
  const base = {
    morningDate: input.morningDate,
    hotel: { id: input.hotel.id, name: input.hotel.name },
    items: [],
    sources: {},
  };
  if (input.events.length === 0 && input.proseText.trim() === "") {
    return { ...base, warnings: ["No input received; verify the feed."] };
  }
  throw new Error("not implemented");
}
