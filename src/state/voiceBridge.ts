/**
 * The page's side of "Hey Chief". The main process hears the user (src/host/voiceListen.ts); this
 * bridge sends what was said to the Chief of Staff's voice thread, reads the Chief's replies aloud
 * and opens the 8 s follow-up window after each one. What happens next is decided by the pure rules
 * in src/lib/voiceConversation.ts; this file only carries out their actions.
 */
import {
  INITIAL,
  SAY,
  classifyAnswer,
  isStopCommand,
  nextStep,
  opensFollowUp,
  replyText,
  runReplyFor,
  type ConvAction,
  type ConvEvent,
  type ConvState,
} from "../lib/voiceConversation";
import { speak, stopSpeaking } from "../lib/voice";
import type { Bot, Thread } from "../types";
import {
  clearVoiceQueue,
  isApprovalLive,
  isRunning,
  newThread,
  resolveApproval,
  restateVoiceRequest,
  sendVoiceMessage,
  stopThread,
  voiceApprovalQuestion,
} from "./actions";
import type { ConfirmCategory } from "../lib/voiceRisk";
import { answerNoteFor, missAudited, refusalLine, voiceGate, type Strictness, type VoiceResult } from "../lib/voiceCheck";
import type { VoiceHeard } from "../lib/voiceListen";
import { getState, subscribe, type AppState } from "./store";

type VoiceApi = NonNullable<NonNullable<Window["desktop"]>["voiceListen"]>;

/** An error is read out only if it is still the last word this long after it appeared (a backup model may retry first). */
const ERROR_SETTLE_MS = 1500;
/** A conversation state other than "none" this old is treated as over (the host's "missed" never came), so cards still get asked. */
const CONV_STALE_MS = 12_000;

/** Dev-only trace; lands in startup.log through the renderer console, so objects are written as JSON. */
function trace(...parts: unknown[]): void {
  if (import.meta.env.DEV) console.info("[voice]", ...parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))));
}

function chiefOf(s: AppState): Bot | undefined {
  return s.bots.find((b) => b.chief && !b.hidden);
}

function voiceThreadOf(s: AppState, chiefId: string): Thread | undefined {
  let best: Thread | undefined;
  for (const t of Object.values(s.threads)) if (t.botId === chiefId && t.voice && (!best || t.at > best.at)) best = t;
  return best;
}

/** Titles of the Chief's other threads that are working right now. */
function busyWith(s: AppState, chiefId: string, voiceThreadId: string): string[] {
  return Object.values(s.threads)
    .filter((t) => t.botId === chiefId && t.id !== voiceThreadId && (isRunning(s, t.id) || !!t.messages.at(-1)?.streaming))
    .map((t) => t.title);
}

export function answerVoice(): () => void {
  const api: VoiceApi | undefined = window.desktop?.voiceListen;
  if (!api || window.desktop?.worker) return () => undefined;
  const voiceApi = api;
  const startedAt = Date.now();
  /** replies and errors already read out (or waiting to be) */
  const handled = new Set<string>();
  const interrupted = new Set<number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let conv: ConvState = INITIAL;
  /** when conv last changed */
  let convAt = Date.now();
  /** the utterance playing now (0 = none); a newer one, Esc or "stop" cuts an older one short */
  let current = 0;
  let seq = 0;
  let stopped = false;
  /** approval cards waiting to be read out, oldest first, and the one being asked now */
  const cards: string[] = [];
  const cardInfo = new Map<string, { threadId: string; botId: string; summary: string; preview?: string; confirm?: ConfirmCategory }>();
  const questions = new Map<string, string>();
  const seenCards = new Set<string>();
  let asking: string | null = null;
  /** action chains still being carried out */
  let running = 0;
  /** the voice check's result for the latest request: a short spoken answer to its cards follows it */
  let requestVoice: VoiceResult = "unknown";
  /** the audit note for the request being repeated back */
  let requestNote = "";
  /** the audit note for the latest spoken answer to a card */
  let answerNote = "";

  // a page reload mid-sentence must not leave the wake word ignored
  voiceApi.speaking(false);

  /** Speak one line with the wake word ignored meanwhile. Resolves true if it played to the end. */
  async function say(text: string): Promise<boolean> {
    const token = ++seq;
    current = token;
    const t0 = Date.now();
    trace("say start", token, text.slice(0, 70));
    voiceApi.speaking(true);
    try {
      await speak(text, chiefOf(getState())?.voice || undefined);
    } finally {
      // a newer utterance owns the "speaking" flag now; only the latest one clears it
      if (current === token) {
        current = 0;
        voiceApi.speaking(false);
      }
    }
    const ended = !stopped && seq === token && !interrupted.has(token);
    trace("say end", token, { ended, ms: Date.now() - t0, newer: seq !== token, interrupted: interrupted.has(token) });
    return ended;
  }

  /** Cut the current utterance short; "speaking" is cleared now, not when the browser gets round to it. */
  function interrupt(why: string): void {
    trace("interrupt", why, { current });
    if (!current) return;
    interrupted.add(current);
    current = 0;
    voiceApi.speaking(false);
    stopSpeaking();
  }

  function feed(ev: ConvEvent): void {
    const r = nextStep(conv, ev);
    trace("feed", conv.awaiting, ev, "→", r.state.awaiting, r.actions);
    if (conv.awaiting === "approval" && r.state.awaiting !== "approval") asking = null;
    if (r.state.awaiting !== conv.awaiting) convAt = Date.now();
    conv = r.state;
    if (!r.actions.length) {
      nextCard();
      return;
    }
    // in order ("approve" then "Okay, going ahead."), and no new card until they're done
    running++;
    void (async () => {
      try {
        for (const a of r.actions) await run(a);
      } finally {
        running--;
        nextCard();
      }
    })();
  }

  function voiceThreadId(chief: Bot): string {
    return voiceThreadOf(getState(), chief.id)?.id ?? newThread(chief.id, { title: "Voice", open: false, voice: true });
  }

  async function run(a: ConvAction): Promise<void> {
    switch (a.kind) {
      case "send": {
        const chief = chiefOf(getState());
        if (!chief) {
          await say(SAY.noChief);
          return;
        }
        const threadId = voiceThreadId(chief);
        interrupt("send");
        if (a.stage === "restate") await restateVoiceRequest(threadId, a.text, requestNote);
        // not awaited: the run lasts until it's done, and its approval cards must be asked meanwhile
        // (an awaited run keeps this chain "running", which holds back every card: deadlock)
        else void sendVoiceMessage(threadId, a.text, busyWith(getState(), chief.id, threadId)).catch(() => undefined);
        return;
      }
      case "say":
        await say(a.text);
        return;
      case "approve": {
        const info = cardInfo.get(a.messageId);
        asking = null;
        if (!info || !isApprovalLive(a.messageId)) return;
        // answered by voice: not a click (watchApprovals treats a closed card it still knows as clicked)
        cardInfo.delete(a.messageId);
        resolveApproval(a.messageId, a.ok);
        void window.desktop?.audit
          ?.voice({ threadId: info.threadId, summary: (a.ok ? "Spoken approval: approved " : "Spoken approval: denied ") + info.summary + (answerNote ? " " + answerNote : ""), outcome: a.ok ? "ok" : "denied" })
          .catch(() => undefined);
        answerNote = "";
        return;
      }
      case "askAgain":
        await askCard(a.messageId, true);
        return;
      case "stop": {
        interrupt("stop");
        const s = getState();
        const chief = chiefOf(s);
        const thread = chief && voiceThreadOf(s, chief.id);
        if (!thread) return;
        if (isRunning(s, thread.id)) stopThread(thread.id);
        clearVoiceQueue(thread.id);
        // and the teammates it asked, so nothing keeps acting on a cancelled request
        for (const t of Object.values(s.threads)) if (t.origin?.threadId === thread.id && isRunning(s, t.id)) stopThread(t.id);
        return;
      }
      case "followUp":
        voiceApi.followUp();
        return;
    }
  }

  /** Read an approval card's question; when it plays to the end, the 8 s window takes the answer. */
  async function askCard(id: string, again = false): Promise<void> {
    const info = cardInfo.get(id);
    if (!info) return;
    asking = id;
    trace("ask card", id, { again });
    let question = questions.get(id);
    if (!question) {
      question = await voiceApprovalQuestion(info.botId, info.summary, info.preview, info.confirm);
      questions.set(id, question);
    }
    if (asking !== id || stopped) return; // answered on screen while the question was being written
    if (!again && (current || running || !quiet())) {
      // something started talking or a new request came in while the question was being written: wait
      trace("ask card: wait", id, { current, running, conv: conv.awaiting });
      asking = null;
      cards.unshift(id);
      return;
    }
    const ended = await say(question);
    trace("ask card: spoken", id, { ended, asking, live: isApprovalLive(id) });
    if (asking !== id) return;
    if (!isApprovalLive(id)) {
      asking = null;
      feed({ kind: "approvalClosed", messageId: id });
      nextCard();
    } else if (ended) feed({ kind: "approvalAsked", messageId: id });
    else asking = null; // cut short (Esc, or something newer was said): the card stays on screen
  }

  /** No repeat-back, follow-up window or other question is waiting on the user. */
  function quiet(): boolean {
    return conv.awaiting === "none" || Date.now() - convAt > CONV_STALE_MS;
  }

  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Ask the oldest waiting card, once nothing else is being asked or said and no answer is awaited. */
  function nextCard(): void {
    if (asking || current || running || stopped || !cards.length) return;
    if (!quiet()) {
      // look again once the state would count as stale, in case no event arrives before then
      if (!retry) {
        retry = setTimeout(() => {
          timers.delete(retry!);
          retry = undefined;
          nextCard();
        }, CONV_STALE_MS - (Date.now() - convAt) + 50);
        timers.add(retry);
      }
      return;
    }
    const id = cards.shift();
    if (id) void askCard(id);
  }

  /** Approval cards in the voice thread and in the teammate threads it opened (spec §5). */
  function watchApprovals(): void {
    const s = getState();
    const chief = chiefOf(s);
    const voice = chief && voiceThreadOf(s, chief.id);
    if (!voice) return;
    for (const t of Object.values(s.threads)) {
      if (t.id !== voice.id && t.origin?.threadId !== voice.id) continue;
      for (const m of t.messages) {
        if (m.body.kind !== "approval" || m.body.access || m.at < startedAt) continue;
        const live = m.body.status === "pending" && isApprovalLive(m.id);
        if (live && !seenCards.has(m.id)) {
          seenCards.add(m.id);
          cardInfo.set(m.id, { threadId: t.id, botId: m.body.botId, summary: m.body.summary, preview: m.body.preview, confirm: m.body.confirm });
          cards.push(m.id);
          trace("card queued", m.id, m.body.summary.slice(0, 60));
        } else if (!live && seenCards.has(m.id) && cardInfo.has(m.id)) {
          // answered by click or phone, or the run stopped
          trace("card closed", m.id, { status: m.body.status, asking });
          cardInfo.delete(m.id);
          const queued = cards.indexOf(m.id);
          if (queued >= 0) cards.splice(queued, 1);
          if (asking === m.id) {
            asking = null;
            interrupt("card closed");
            feed({ kind: "approvalClosed", messageId: m.id });
          }
          if (m.body.status === "approved" || m.body.status === "denied") {
            // clicked (or answered on the phone): the user is at the screen. A short line, and the run's
            // longer reply about it stays on screen instead of being read out
            const reply = runReplyFor(t.messages, m.id);
            if (reply) handled.add(reply);
            void say(m.body.status === "approved" ? SAY.goingAhead : SAY.wont);
          }
        }
      }
    }
    nextCard();
  }

  /** The error is read out once the thread has settled on it (no retry replaced it, nothing running). */
  function settleError(threadId: string, messageId: string): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      const s = getState();
      const thread = s.threads[threadId];
      if (stopped || !thread || isRunning(s, threadId) || thread.messages.at(-1)?.id !== messageId) return;
      void say(SAY.failed);
    }, ERROR_SETTLE_MS);
    timers.add(timer);
  }

  /** Read each finished Chief reply in the voice thread once (also hand-off results that land later). */
  function watchReplies(): void {
    const s = getState();
    const chief = chiefOf(s);
    const thread = chief && voiceThreadOf(s, chief.id);
    if (!thread) return;
    for (const m of thread.messages) {
      if (m.author !== "bot" || m.at < startedAt || handled.has(m.id) || m.streaming) continue;
      if (m.body.kind === "error") {
        handled.add(m.id);
        settleError(thread.id, m.id);
        continue;
      }
      const text = replyText(m);
      if (!text) continue;
      handled.add(m.id);
      const threadId = thread.id;
      const stage = m.voiceTurn?.stage === "restate" ? "restate" : "act";
      void say(text).then((ended) => {
        const t = getState().threads[threadId];
        const opens = !!t && opensFollowUp(t.messages, t.queue?.length ?? 0, m.id);
        trace("reply spoken", { ended, opens, stage });
        if (ended && opens) feed({ kind: "reply", stage });
        nextCard();
      });
    }
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !current) return;
    interrupt("esc");
    feed({ kind: "interrupted" });
  };
  window.addEventListener("keydown", onKey);

  /** Apply the voice check (src/lib/voiceCheck.ts) to what was heard, then carry on as usual. */
  function heard(h: VoiceHeard, check: { hasPrint: boolean; strictness: Strictness }): void {
    if (stopped) return;
    const said = isStopCommand(h.text) ? "stop" : classifyAnswer(h.text);
    const answering = conv.awaiting === "approval" && h.followUp;
    const g = voiceGate({
      said,
      answering,
      // a yes/no to the repeat-back is an answer, not a new request
      newRequest: conv.awaiting === "none" || !h.followUp || said === "other",
      voice: h.voice,
      score: h.score,
      requestVoice,
      hasPrint: check.hasPrint,
      strictness: check.strictness,
      category: conv.awaiting === "approval" ? cardInfo.get(conv.messageId)?.confirm : undefined,
    });
    trace("voice check", { voice: h.voice, score: h.score, said, answering, requestVoice, gate: g.kind });
    requestVoice = g.requestVoice;
    answerNote = answerNoteFor(conv.awaiting === "approval", h.voice, h.score, check.hasPrint);
    if (g.note !== undefined && g.kind === "pass") requestNote = g.note;
    if (g.kind === "notOwner") return feed({ kind: "notOwner", line: "" }); // a card: asked once more, then left on screen
    if (g.kind === "needsTap") {
      asking = null;
      return feed({ kind: "needsTap" }); // the card stays on screen for a tap
    }
    if (g.kind === "refuse") {
      const s = getState();
      const chief = chiefOf(s);
      const threadId = (chief && voiceThreadOf(s, chief.id)?.id) ?? "voice";
      void window.desktop?.audit?.voice({ threadId, summary: "Voice request: " + h.text + " " + g.note, outcome: "denied" }).catch(() => undefined);
      return feed({ kind: "notOwner", line: refusalLine(s.prefs.displayName) });
    }
    feed({ kind: "heard", text: h.text, followUp: h.followUp });
  }

  const offHeard = api.onHeard((h) => {
    if (!chiefOf(getState())) {
      void say(SAY.noChief);
      return;
    }
    // read fresh each time: the card changes the strictness and the voiceprint without telling this bridge
    void voiceApi
      .get()
      .then(
        (s) => ({ hasPrint: s.status.voiceprint === true, strictness: s.settings.strictness ?? "normal" }),
        () => ({ hasPrint: false, strictness: "normal" as Strictness }),
      )
      .then((check) => heard(h, check));
  });
  const offMissed = api.onMissed((m) => {
    if (missAudited(m.followUp)) {
      // counted by scripts/voice-report.mjs as a possible false wake
      const s = getState();
      const chief = chiefOf(s);
      const threadId = (chief && voiceThreadOf(s, chief.id)?.id) ?? "voice";
      void window.desktop?.audit?.voice({ threadId, summary: "Voice wake: nothing heard", outcome: "ok" }).catch(() => undefined);
    }
    feed({ kind: "missed", followUp: m.followUp });
  });
  const offStore = subscribe(() => {
    watchReplies();
    watchApprovals();
  });

  return () => {
    stopped = true;
    window.removeEventListener("keydown", onKey);
    offHeard();
    offMissed();
    offStore();
    for (const t of timers) clearTimeout(t);
    if (current) {
      current = 0;
      stopSpeaking();
      voiceApi.speaking(false);
    }
  };
}
