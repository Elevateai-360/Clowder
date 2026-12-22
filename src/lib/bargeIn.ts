/**
 * Talking over the Chief: is what the mic heard while Clowder was speaking the user cutting in,
 * Clowder's own voice coming back through the speakers, or just a noise?
 * Pure logic; the voice engine (src/host/voice/pipeline.ts) and the page share it.
 */
import { isStopCommand } from "./voiceConversation";

export type BargeVerdict = "barge" | "echo" | "ignore";

/** Shortest speech worth transcribing while the Chief talks: a cough or a click is shorter. */
export const BARGE_MIN_SECONDS = 0.35;
/** Share of the heard words that are also in what the Chief just said, from which it's its own voice. */
export const ECHO_SHARE = 0.6;
/** How much of what the Chief said (characters) is remembered for the echo check. */
export const SPOKEN_KEEP = 1200;

const words = (s: string) => s.toLowerCase().match(/[a-z0-9']+/g) ?? [];

/** Short cut-ins that mean "listen to me now" even as one word. */
const CUT_IN = /^(?:wait|stop|hold on|hang on|no|nope|actually|cancel|never ?mind|hey|sorry|excuse me|one sec(?:ond)?|pause|enough|ok(?:ay)? stop)\b/;

/**
 * What a stretch of speech heard while the Chief was talking is.
 * `spoken`: what the Chief has been saying lately (the echo would repeat it).
 */
export function bargeVerdict(heard: string, spoken: string): BargeVerdict {
  const w = words(heard);
  if (!w.length) return "ignore";
  const said = new Set(words(spoken));
  const shared = w.filter((x) => said.has(x)).length;
  if (shared / w.length >= ECHO_SHARE) return "echo";
  const text = w.join(" ");
  if (isStopCommand(heard) || CUT_IN.test(text)) return "barge";
  // one stray word ("uh", "yeah") isn't worth cutting the Chief off for
  return w.length >= 2 ? "barge" : "ignore";
}

/** Steering words at the start of a request: it changes the task under way rather than adding one. */
const STEER = /^(?:wait|stop|hold on|hang on|no|nope|actually|instead|rather|change of plan|scratch that|forget (?:that|it)|don'?t|do not|never ?mind|not that|cancel that|sorry|oh)\b/;

/** Does this request, said while the Chief is busy, change what it is doing (rather than queue up next)? */
export function steersTask(text: string): boolean {
  return STEER.test(words(text).join(" "));
}

/** Keep the tail of what the Chief has said, for the echo check. */
export function rememberSpoken(before: string, line: string): string {
  const all = before ? `${before} ${line}` : line;
  return all.length > SPOKEN_KEEP ? all.slice(all.length - SPOKEN_KEEP) : all;
}
