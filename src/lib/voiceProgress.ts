/**
 * Spoken progress (reach design §3): while agents work on a voice request and nothing has been said for a while,
 * the Chief says the current step, from the same label the pill shows. Pure: the bridge decides when it may speak.
 */

/** First line after 4 s of quiet; then at most one every 12 s; no more than three per request. */
export const PROGRESS = { firstMs: 4000, everyMs: 12000, max: 3 };

const TAP_STEP = "Waiting for your OK in Clowder…";
/** Said for a card that has to be clicked: once per request, never with a name. */
export const TAP_LINE = "I need your OK in Clowder.";

/** The pill's step label as a spoken line; with the teammate's name when the work is theirs. */
export function progressWords(label: string, botName?: string): string {
  if (label === TAP_STEP) return TAP_LINE;
  const base = label.replace(/…$/, "").trim();
  if (base === "Working") return botName ? `${botName} is still working on it.` : "Still working on it.";
  if (!botName) return `${base}.`;
  return `${botName} is ${base.charAt(0).toLowerCase()}${base.slice(1)}.`;
}

/** The line to say now, or null. */
export function nextProgress(o: { now: number; quietSince: number; lastAt: number | null; said: number; last: string | null; line: string | null; tapSaid: boolean }): string | null {
  if (!o.line || o.said >= PROGRESS.max) return null;
  if (o.now - o.quietSince < PROGRESS.firstMs) return null;
  if (o.lastAt !== null && o.now - o.lastAt < PROGRESS.everyMs) return null;
  if (o.line === o.last) return null;
  if (o.line === TAP_LINE && o.tapSaid) return null;
  return o.line;
}
