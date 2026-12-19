/**
 * The "Hey Chief" voice check: what a voice score means, and what a heard request or a spoken answer
 * may do under the chosen strictness. Shared by the voice worker and the page: no node or electron imports.
 *
 * It's a filter, not a lock: a recording or a convincing voice clone can fool it, which is why risky
 * actions keep their confirmation whatever this says.
 */

export type VoiceResult = "match" | "no-match" | "unknown";
export type Strictness = "relaxed" | "normal" | "strict";
export const STRICTNESS: Strictness[] = ["relaxed", "normal", "strict"];

/** Owner requests scored 0.77–0.87 in the spike, a synthetic guest 0.15–0.19. Plan 6 tunes it from a real guest. */
export const VOICE_MATCH = 0.5;
/** Shorter speech (a bare "yes", just "Hey Chief") can't be judged: it scored 0.14–0.45 for the owner. */
export const MIN_CHECK_SECONDS = 1.5;
export const ENROLL_SECONDS = 40;
export const ENROLL_MIN_SECONDS = 12;
export const ENROLL_SENTENCES: readonly string[] = [
  "Hey Chief, please check my inbox and tell me what's new today.",
  "The quick brown fox jumps over the lazy dog near the river bank.",
  "Draft an email to the team about Friday's meeting and read it back to me.",
  "Remind me to call the bank tomorrow morning at half past nine.",
  "My favourite places are quiet, with good coffee and plenty of light.",
  "Hey Chief, open my calendar and move the review to Thursday afternoon.",
];

/** With "Only me" (stored as strict), a spoken "yes" isn't enough for these: the user taps Allow. */
const TAP_CATEGORIES = new Set(["pay", "delete", "send"]);

export const NEEDS_TAP = "This one needs a tap: please press Allow on the screen or your phone.";

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function voiceResult(score: number | null, seconds: number): VoiceResult {
  if (score === null || seconds < MIN_CHECK_SECONDS) return "unknown";
  return score >= VOICE_MATCH ? "match" : "no-match";
}

/** Under this many seconds even the owner's "yes" can score just below a match. */
const SHORT_YES_SECONDS = 3;
/** Well above another voice (0.15–0.19 in the spike): below this, a short yes is still someone else's. */
const NEAR_MATCH = 0.35;

/** The voice result once the words are known: a short "yes" that nearly matches can't be told, rather than not the owner's. */
export function judgedVoice(o: { said: "stop" | "yes" | "no" | "other"; voice: VoiceResult; score: number | null; seconds: number; replyWindow?: boolean }): VoiceResult {
  // a reply window with no card: a one-word answer only goes to the Chief, and anything risky it leads to gets a
  // card with its own check, so a score from so little speech isn't trusted either way
  if (o.replyWindow && o.voice === "no-match" && (o.said === "yes" || o.said === "no") && o.seconds < SHORT_YES_SECONDS) return "unknown";
  const near = o.voice === "no-match" && o.score !== null && o.score >= NEAR_MATCH;
  return near && o.said === "yes" && o.seconds < SHORT_YES_SECONDS ? "unknown" : o.voice;
}

/** A heard request: "Mostly me" (normal) and "Only me" (strict) ignore a voice that clearly isn't the owner's. */
export function requestVerdict(o: { voice: VoiceResult; hasPrint: boolean; strictness: Strictness }): "accept" | "ignore" {
  return o.hasPrint && o.strictness !== "relaxed" && o.voice === "no-match" ? "ignore" : "accept";
}

/**
 * A spoken answer to an approval. "No" always counts. A "yes" counts when it is the owner's: a short
 * answer that can't be judged follows the request that started the conversation, and a long one that
 * clearly isn't the owner's is asked again. With "Only me", pay, delete and send also need a tap.
 */
export function answerVerdict(o: {
  answer: "yes" | "no";
  voice: VoiceResult;
  requestVoice: VoiceResult;
  hasPrint: boolean;
  strictness: Strictness;
  category?: string;
}): "approve" | "deny" | "ask-again" | "needs-tap" {
  if (o.answer === "no") return "deny";
  if (o.hasPrint && o.strictness !== "relaxed") {
    const who = o.voice === "unknown" ? o.requestVoice : o.voice;
    if (who !== "match") return "ask-again";
  }
  if (o.hasPrint && o.strictness === "strict" && o.category && TAP_CATEGORIES.has(o.category)) return "needs-tap";
  return "approve";
}

export function refusalLine(displayName: string): string {
  const name = displayName.trim();
  return `Sorry, I only take requests from ${name && name !== "You" ? name : "the person who set me up"}.`;
}

/** The audit log's note on a voice request. */
export function voiceSummary(voice: VoiceResult, score: number | null, hasPrint: boolean, ignored: boolean): string {
  if (!hasPrint) return "(no voiceprint)";
  const s = score === null ? "" : ` ${score.toFixed(2)}`;
  return `(voice: ${voice}${voice === "unknown" ? "" : s}${ignored ? ", ignored" : ""})`;
}

/**
 * The voice check applied to one thing heard. `said` is the answer class ("stop" for a stop command).
 * `answering`: a reply in the window after an approval question. `newRequest`: it starts a request
 * (not a yes/no to the repeat-back). `requestVoice` is carried from one call to the next: once a voice
 * that clearly isn't the owner's has spoken (a refused request, or a "yes" asked again), it becomes
 * "no-match", so a short answer that can't be judged doesn't ride on the owner's earlier request.
 * With "Only me" (strict) a `woken` request too short to judge is asked for once more ("sayAgain"), and
 * refused if what is said `again` can't be judged either.
 */
export function voiceGate(o: {
  said: "stop" | "yes" | "no" | "other";
  answering: boolean;
  newRequest: boolean;
  voice: VoiceResult;
  score: number | null;
  requestVoice: VoiceResult;
  hasPrint: boolean;
  strictness: Strictness;
  category?: string;
  woken: boolean;
  again: boolean;
}): { kind: "pass" | "sayAgain" | "refuse" | "notOwner" | "needsTap"; requestVoice: VoiceResult; note?: string } {
  const other = o.voice === "no-match" && o.hasPrint && o.strictness !== "relaxed";
  // stopping is the safe direction: never filtered
  if (o.said === "stop") return { kind: "pass", requestVoice: o.requestVoice };
  if (o.answering) {
    const requestVoice = other ? "no-match" : o.requestVoice;
    if (o.said !== "yes") return { kind: "pass", requestVoice };
    const v = answerVerdict({ answer: "yes", voice: o.voice, requestVoice: o.requestVoice, hasPrint: o.hasPrint, strictness: o.strictness, category: o.category });
    if (v === "ask-again") return { kind: "notOwner", requestVoice };
    return { kind: v === "needs-tap" ? "needsTap" : "pass", requestVoice };
  }
  const unjudged = o.hasPrint && o.strictness === "strict" && o.voice === "unknown";
  if (unjudged && o.woken) return { kind: "sayAgain", requestVoice: "unknown" };
  const ignored = (unjudged && o.again) || requestVerdict({ voice: o.voice, hasPrint: o.hasPrint, strictness: o.strictness }) === "ignore";
  const note = voiceSummary(o.voice, o.score, o.hasPrint, ignored);
  if (ignored) return { kind: "refuse", requestVoice: "no-match", note };
  if (o.newRequest) return { kind: "pass", requestVoice: o.voice, note };
  return { kind: "pass", requestVoice: o.requestVoice };
}

/** The score after a Heard line on the card ("match 0.82"); "" when the speech wasn't scored. */
export function heardScoreLabel(voice: VoiceResult, score: number | null): string {
  return score === null ? "" : `${voice} ${score.toFixed(2)}`;
}

/** A wake that heard nothing goes in the audit log (false wakes can be counted); a follow-up window passing doesn't. */
export function missAudited(followUp: boolean): boolean {
  return !followUp;
}

/** Its line in the log. The wake phrase written out means somebody said it; no words at all points to a false wake. */
export function missLine(heard: string | undefined): string {
  return heard ? `Voice wake: nothing heard after "${heard}"` : "Voice wake: nothing heard, no words at all";
}

/**
 * The audit note for a spoken approval: the voice of what was just heard while a card was awaited (a "yes",
 * a "no", or a fresh "Hey Chief, stop"); "" when no card was awaited, so an older answer's note never carries over.
 */
export function answerNoteFor(awaitingApproval: boolean, voice: VoiceResult, score: number | null, hasPrint: boolean): string {
  return awaitingApproval ? voiceSummary(voice, score, hasPrint, false) : "";
}
