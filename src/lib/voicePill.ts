/** What the voice pill says. One view from everything going on, so it can't be left up with nothing behind it. */

export type PillView =
  | { kind: "listening" | "yourTurn" | "missed" | "stopped" }
  | { kind: "thinking" | "speaking" | "asking"; text: string }
  | { kind: "working"; text: string; compact: boolean };

export interface PillInput {
  /** a short notice; the caller clears it after its time */
  flash: "missed" | "stopped" | null;
  /** the question waiting for a yes or no */
  asking: string | null;
  /** what the Chief is saying aloud */
  speaking: string | null;
  /** a request is being heard */
  collecting: boolean;
  /** the reply window is open */
  replyWindow: boolean;
  /** the last request, as it was heard */
  heard: string;
  /** the current step, from stepLabel */
  step: string | null;
  /** the request, its queue or a teammate is still running */
  working: boolean;
  /** how long nothing has been said or heard */
  quietMs: number;
}

const MAX_TEXT = 120;
/** A long task steps back after this much quiet. */
const COMPACT_AFTER_MS = 10_000;

function line(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1).trimEnd()}…` : t;
}

/** Null = no pill. */
export function pillView(i: PillInput): PillView | null {
  if (i.flash) return { kind: i.flash };
  if (i.asking) return { kind: "asking", text: line(i.asking) };
  if (i.speaking) return { kind: "speaking", text: line(i.speaking) };
  if (i.collecting) return { kind: "listening" };
  if (i.replyWindow) return { kind: "yourTurn" };
  if (!i.working) return null;
  const compact = i.quietMs >= COMPACT_AFTER_MS;
  if (!i.step && i.heard && !compact) return { kind: "thinking", text: line(i.heard) };
  return { kind: "working", text: i.step ?? "Working…", compact };
}
