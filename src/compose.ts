import type { Thread } from "./threads.ts";

/** Wording that needs no model: where it is, then the latest entry as logged. */
export function sourceText(t: Thread): string {
  const last = t.entries.at(-1)!;
  if (t.entries.some((e) => e.instructions))
    return `${t.where || "Guest note"}: a logged note contains instructions aimed at this tool. Not acted on; read the original and decide.`;
  const body = last.summary ?? last.text;
  return t.where ? `${t.where}: ${body}` : body;
}
