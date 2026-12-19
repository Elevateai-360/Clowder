// "Hey Chief" conversation rules: what happens after each thing the user says or the Chief replies.
// Pure, so it can be checked without the store; src/state/voiceBridge.ts carries out the actions.
import { CONFIRM_VERB, type ConfirmCategory } from "./voiceRisk";
import { NEEDS_TAP } from "./voiceCheck";
import type { RepeatBack } from "./voiceListen";

export type Answer = "yes" | "no" | "other";
/** restate: the repeat-back (a plain completion, never an agent run); act: do it; report: pass on a result that arrived */
export type VoiceStage = "restate" | "act" | "report";
export type ConvState =
  | { awaiting: "none" | "followup" }
  /** repeated back. doubt: it may not have been meant for the Chief at all, so only a clear "yes" goes on */
  | { awaiting: "confirm"; doubt?: true }
  /** asked to say it again in full ("Only me"); confirmed: the wake phrase was heard the first time */
  | { awaiting: "again"; confirmed: boolean }
  /** an approval card was read out; asked = how many times */
  | { awaiting: "approval"; messageId: string; asked: 1 | 2 };
export type ConvEvent =
  | { kind: "heard"; text: string; followUp: boolean; mode: RepeatBack; wakeConfirmed: boolean }
  | { kind: "sayAgain"; confirmed: boolean } // the voice check: "Only me", and too short to judge
  | { kind: "missed"; followUp: boolean }
  | { kind: "reply"; stage: VoiceStage } // a voice-thread reply finished and was spoken to the end
  | { kind: "interrupted" } // Esc during speech
  | { kind: "approvalAsked"; messageId: string } // an approval question was spoken to the end
  | { kind: "approvalClosed"; messageId: string } // answered by click or phone, or the run stopped
  | { kind: "notOwner"; line: string } // the voice check: not the owner's voice (line = the spoken refusal)
  | { kind: "needsTap" }; // the voice check: "Only me", and this approval must be tapped
export type ConvAction =
  /** fresh: a request starting without a repeat-back, so this is where it goes in the audit log */
  | { kind: "send"; text: string; stage: VoiceStage; fresh?: true }
  | { kind: "say"; text: string } // a fixed line, no follow-up window after it
  | { kind: "stop" } // stop speech and any voice-thread run
  | { kind: "followUp" } // open the 8 s window
  | { kind: "approve"; messageId: string; ok: boolean }
  | { kind: "askAgain"; messageId: string }; // read the same approval question again

export const INITIAL: ConvState = { awaiting: "none" };

export const SAY = {
  missed: "Sorry, I didn't catch that.",
  wont: "Okay, I won't.",
  failed: "Sorry, something went wrong. The details are in the voice thread.",
  noChief: "I can't find your Chief of Staff. Pick one in Settings, You & your agents.",
  goingAhead: "Okay, going ahead.",
  onScreen: "I'll leave it on the screen for you.",
  again: "Say that again in a full sentence?",
} as const;

const YES = ["yes", "yeah", "yep", "sure", "ok", "okay", "go ahead", "do it", "please do"];
const NO = new Set(["no", "nope", "stop", "cancel", "wait", "don't", "dont"]);
const STOP = new Set(["stop", "stop talking", "be quiet", "cancel", "never mind", "nevermind"]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Words the recogniser often puts before an answer ("And no.", "Um, yes"). */
const LEAD_FILLERS = new Set(["and", "um", "uh", "er", "ah", "oh", "so", "well", "hm", "hmm", "mm", "mmm", "mhm"]);

export function classifyAnswer(text: string): Answer {
  const all = words(text);
  let start = 0;
  while (start < all.length - 1 && LEAD_FILLERS.has(all[start]!)) start++;
  const w = all.slice(start);
  if (!w.length) return "other";
  if (NO.has(w[0])) return "no";
  const startsYes = YES.some((p) => {
    const pw = p.split(" ");
    return pw.every((x, i) => w[i] === x);
  });
  if (startsYes && !w.some((x) => NO.has(x))) return "yes";
  return "other";
}

export function isStopCommand(text: string): boolean {
  return STOP.has(words(text).join(" "));
}

/** The reply as it should be read aloud: hand-off lines are for teammates, not the user. */
export function spokenText(reply: string): string {
  return reply
    .split("\n")
    .filter((line) => !/^\s*@(ask|tell)\(/i.test(line))
    .join("\n")
    .trim();
}

export function voicePromptSection(stage: VoiceStage, busyWith: string[], mode: RepeatBack): string {
  const lines = [
    "## Voice conversation",
    mode === "relaxed"
      ? "The user is talking to you out loud and your replies are spoken aloud. Keep each reply to one or two sentences and never read out long lists unless asked. When the user asks for a list, put the most important items first: only the first three are read aloud."
      : "The user is talking to you out loud and your replies are spoken aloud. Keep each reply to one or two sentences, never read out long lists unless asked, and always confirm before sending, deleting, paying, posting or sharing anything. When the user asks for a list, put the most important items first: only the first three are read aloud.",
  ];
  if (stage === "restate") {
    lines.push(
      "This turn, only restate what the user wants in one plain sentence and end with a question such as 'Shall I …?'. Say what will happen, not how: no keys, tools or steps. Don't use tools or hand off yet. If the words look misheard, restate your best guess.",
    );
  } else if (stage === "report") {
    lines.push("A result or a teammate's reply just arrived. Tell the user the outcome in one or two sentences.");
  } else if (busyWith.length) {
    lines.push(
      `You're busy with: ${busyWith.join(", ")}. Don't do this yourself. Say so in one sentence, then on its own line hand it off with @ask(Name): to the free teammate whose role fits best. If no teammate fits, say you'll do it when you're free.`,
    );
  } else if (mode === "relaxed") {
    lines.push(
      "Start at once, then reply in one or two sentences. Don't ask permission in words: the app itself asks the user before anything is sent, deleted, paid for, posted or shared. Ask one short question only when something essential is missing, such as which Sam.",
    );
  } else {
    lines.push("The user said yes or asked a follow-up. Do it now, then reply in one or two sentences.");
  }
  return lines.join("\n");
}

/** The spoken approval question when no completion is available. */
export function fallbackApprovalQuestion(category: ConfirmCategory | undefined, summary: string): string {
  return category
    ? `This would ${CONFIRM_VERB[category]} something: ${summary}. Should I go ahead?`
    : `This needs your OK: ${summary}. Should I go ahead?`;
}

/** The prompt that turns an approval card into one spoken yes/no question. */
export function approvalQuestionPrompt(summary: string, preview?: string): string {
  return (
    "An action is waiting for the user's approval. Turn it into exactly one short yes/no question to read aloud, " +
    "naming the recipient or target if the details show one. Don't read out long content such as a whole email body. " +
    "Reply with the question only.\n\n" +
    `Action: ${summary}` +
    (preview ? `\nDetails:\n${preview.slice(0, 1500)}` : "")
  );
}

/** The repeat-back when no completion is available (a CLI-agent Chief, the demo, an error). */
export function fallbackRestatement(said: string): string {
  return `You said: "${said}". Shall I go ahead?`;
}

/** The prompt for the repeat-back completion: the last few lines of the voice thread, then the request. */
export function restatePrompt(recent: { author: "user" | "bot"; text: string }[], said: string): string {
  const context = recent.map((m) => `${m.author === "user" ? "User" : "You"}: ${m.text}`).join("\n");
  return (context ? `The conversation so far:\n${context}\n\n` : "") + `The user just said: "${said}"`;
}

type ReplyLike = {
  author: "bot" | "user" | "system";
  runDone?: boolean;
  streaming?: boolean;
  completion?: "finished" | "stopped" | "declined";
  body: { kind: string; text?: string };
};

/** What to read aloud for a finished reply, or null. A busy Chief's hand-off reply has no completion and is read too. */
export function replyText(m: ReplyLike): string | null {
  if (m.author !== "bot" || !m.runDone || m.streaming || m.body.kind !== "text") return null;
  if (m.completion === "stopped" || m.completion === "declined") return null;
  const text = spokenText(m.body.text ?? "");
  return text || null;
}

/** The reply still being written by the run that raised this approval card (the latest unfinished bot reply before it). */
export function runReplyFor(messages: (ReplyLike & { id: string })[], cardId: string): string | undefined {
  const at = messages.findIndex((m) => m.id === cardId);
  for (let i = at - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author === "bot" && m.body.kind !== "approval") return m.streaming ? m.id : undefined;
  }
  return undefined;
}

/** A follow-up window only for a reply that is still the latest thing in the thread, with nothing queued behind it. */
export function opensFollowUp(messages: { id: string }[], queued: number, replyId: string): boolean {
  return queued === 0 && messages.at(-1)?.id === replyId;
}

type Step = { state: ConvState; actions: ConvAction[] };

/** A request: Relaxed starts it, unless it may not have been meant for the Chief; Strict repeats it back. */
function begin(ev: Extract<ConvEvent, { kind: "heard" }>, wakeConfirmed: boolean): Step {
  if (ev.mode === "relaxed" && wakeConfirmed) return { state: { awaiting: "none" }, actions: [{ kind: "send", text: ev.text, stage: "act", fresh: true }] };
  return {
    state: { awaiting: "confirm", ...(ev.mode === "relaxed" ? { doubt: true as const } : {}) },
    actions: [{ kind: "send", text: ev.text, stage: "restate" }],
  };
}

export function nextStep(state: ConvState, ev: ConvEvent): Step {
  switch (ev.kind) {
    case "heard": {
      if (isStopCommand(ev.text)) {
        // "stop" while a card is being asked also says no to it, so a teammate's card can't stay open
        const deny: ConvAction[] = state.awaiting === "approval" ? [{ kind: "approve", messageId: state.messageId, ok: false }] : [];
        return { state: { awaiting: "none" }, actions: [...deny, { kind: "stop" }] };
      }
      if (!ev.followUp) return begin(ev, ev.wakeConfirmed);
      if (state.awaiting === "approval") {
        const a = classifyAnswer(ev.text);
        if (a === "yes")
          return { state: { awaiting: "none" }, actions: [{ kind: "approve", messageId: state.messageId, ok: true }, { kind: "say", text: SAY.goingAhead }] };
        if (a === "no")
          return { state: { awaiting: "none" }, actions: [{ kind: "approve", messageId: state.messageId, ok: false }, { kind: "say", text: SAY.wont }] };
        if (state.asked === 1) return { state, actions: [{ kind: "askAgain", messageId: state.messageId }] };
        return { state: { awaiting: "none" }, actions: [{ kind: "say", text: SAY.onScreen }] };
      }
      if (state.awaiting === "confirm") {
        const a = classifyAnswer(ev.text);
        if (a === "yes") return { state: { awaiting: "none" }, actions: [{ kind: "send", text: ev.text, stage: "act" }] };
        if (a === "no") return { state: { awaiting: "none" }, actions: [{ kind: "say", text: SAY.wont }] };
        // a TV carries on talking: what follows a doubtful wake isn't a request either
        if (state.doubt) return { state: { awaiting: "none" }, actions: [] };
        return begin(ev, ev.wakeConfirmed);
      }
      if (state.awaiting === "again") return begin(ev, state.confirmed && ev.wakeConfirmed);
      if (state.awaiting === "followup" && ev.mode === "strict") return { state: { awaiting: "none" }, actions: [{ kind: "send", text: ev.text, stage: "act" }] };
      return begin(ev, ev.wakeConfirmed);
    }
    case "missed":
      if (!ev.followUp) return { state, actions: [{ kind: "say", text: SAY.missed }] };
      if (state.awaiting === "approval") return { state: { awaiting: "none" }, actions: [{ kind: "say", text: SAY.onScreen }] };
      return { state: { awaiting: "none" }, actions: [] };
    case "approvalAsked": {
      const again = state.awaiting === "approval" && state.messageId === ev.messageId;
      return { state: { awaiting: "approval", messageId: ev.messageId, asked: again ? 2 : 1 }, actions: [{ kind: "followUp" }] };
    }
    case "approvalClosed":
      return state.awaiting === "approval" && state.messageId === ev.messageId ? { state: { awaiting: "none" }, actions: [] } : { state, actions: [] };
    case "reply":
      if (ev.stage !== "restate") return { state: { awaiting: "followup" }, actions: [{ kind: "followUp" }] };
      return { state: { awaiting: "confirm", ...(state.awaiting === "confirm" && state.doubt ? { doubt: true as const } : {}) }, actions: [{ kind: "followUp" }] };
    case "sayAgain":
      return { state: { awaiting: "again", confirmed: ev.confirmed }, actions: [{ kind: "say", text: SAY.again }, { kind: "followUp" }] };
    case "interrupted":
      return { state: { awaiting: "none" }, actions: [] };
    case "notOwner":
      // a "yes" to a card in someone else's voice counts as unclear: asked once more, then left on screen
      if (state.awaiting === "approval") {
        if (state.asked === 1) return { state, actions: [{ kind: "askAgain", messageId: state.messageId }] };
        return { state: { awaiting: "none" }, actions: [{ kind: "say", text: SAY.onScreen }] };
      }
      return { state: { awaiting: "none" }, actions: [{ kind: "say", text: ev.line }] };
    case "needsTap":
      return { state: { awaiting: "none" }, actions: [{ kind: "say", text: NEEDS_TAP }] };
  }
}
