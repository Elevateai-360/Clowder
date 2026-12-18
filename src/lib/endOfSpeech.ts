/** Does this text sound like the end of a request? Used to stop waiting sooner; when in doubt, no. */

/** Whole answers that need no full stop. */
const ANSWERS = new Set(["yes", "no", "stop", "cancel", "okay", "ok", "sure"]);

/** A sentence that stops on one of these has more coming, whatever punctuation the speech model added. */
const EXPECTS_MORE = new Set(
  "and or but so because to the a an my your for with of in on at from about that is um uh er".split(" "),
);

const UH = "(?:um+|uh+|er+|so|and|please|chief)";
/** "can you", "could you tell me", "I want you to show me", with nothing after it. */
const OPENING = new RegExp(`^(?:${UH} )*(?:(?:can|could|would|will) you|i (?:want|need) you to|i'd like you to)(?: ${UH})*(?: (?:tell|show|give|help|find|get|send|read|write) me)?(?: ${UH})*$`);

/** Only the opening of a request: the speech model ends it with "?", but what is wanted is still to come. */
export function justAnOpening(text: string): boolean {
  return OPENING.test((text.toLowerCase().match(/[a-z0-9']+/g) ?? []).join(" "));
}

export function looksFinished(text: string): boolean {
  const t = text.trim();
  if (justAnOpening(t)) return false;
  const words = t.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const last = words.at(-1);
  if (!last) return false;
  if (words.length === 1 && ANSWERS.has(last)) return true;
  return /[.?!]["')]*$/.test(t) && !/\.\.\.$|…$/.test(t) && !EXPECTS_MORE.has(last);
}
