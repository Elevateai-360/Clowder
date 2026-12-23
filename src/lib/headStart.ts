// Voice head start rules: when a partial transcript may start a held run, and whether a held run's words still match.
// Pure, so it can be checked without the host. Partial texts arrive already wake-stripped.
import { justAnOpening, looksFinished } from "./endOfSpeech";
import { steersTask } from "./bargeIn";
import { isStopCommand } from "./voiceConversation";

export const HELD_MAX_STARTS = 2;
export const HELD_MIN_WORDS = 3;
export const PAUSE_MS = 400;
export const MIN_NEW_SPEECH_MS = 500;

/** Tool keys a held run may use before the words are final: reads that need no card. Anything else waits. */
export const HELD_READ_KEYS: ReadonlySet<string> = new Set([
  "files.list",
  "files.read",
  "computer.read",
  "browser.read",
  "data.query",
  "memory.read",
  "web.fetch",
  "cloud.read",
]);

const FILLER = ["um", "uh", "er", "ah", "hmm", "please", "thanks", "thank you", "okay", "ok"];

/** Lowercase, punctuation stripped, spaces collapsed, trailing filler and politeness dropped. */
export function normalizeWords(text: string): string {
  let w = (text.toLowerCase().replace(/\u2019/g, "'").match(/[\p{L}\p{N}']+/gu) ?? []).join(" ");
  for (let again = true; again; ) {
    again = false;
    for (const f of FILLER) {
      if (w === f) continue; // keep a lone word: nothing else would be left
      if (w.endsWith(` ${f}`)) {
        w = w.slice(0, -f.length - 1);
        again = true;
      }
    }
  }
  return w;
}

export function sameWords(held: string, final: string): boolean {
  return normalizeWords(held) === normalizeWords(final);
}

export interface HeldStartInput {
  text: string;
  enabled: boolean;
  engineChief: boolean;
  busy: boolean;
  queued: boolean;
  awaitingAnswer: boolean;
  starts: number;
  liveWords: string | null;
  /** cloud recognition is on: the final words come from another recognizer, so a partial's words prove nothing */
  cloud?: boolean;
}

export function heldStartDecision(i: HeldStartInput): "start" | "keep" | "drop-and-start" | "drop" | "none" {
  const live = i.liveWords !== null;
  if (live && sameWords(i.liveWords as string, i.text)) return "keep";
  const ready =
    i.enabled &&
    !i.cloud &&
    !i.engineChief &&
    !i.busy &&
    !i.queued &&
    !i.awaitingAnswer &&
    normalizeWords(i.text).split(" ").filter(Boolean).length >= HELD_MIN_WORDS &&
    !justAnOpening(i.text) &&
    looksFinished(i.text) &&
    !isStopCommand(i.text) &&
    !steersTask(i.text);
  if (!live) return ready && i.starts < HELD_MAX_STARTS ? "start" : "none";
  return ready && i.starts < HELD_MAX_STARTS ? "drop-and-start" : "drop";
}
