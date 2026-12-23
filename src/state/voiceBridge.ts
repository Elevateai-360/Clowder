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
import { prepareSpeech, speak, stopSpeaking } from "../lib/voice";
import { endsSentence, nextToSay, readySentences } from "../lib/speakEarly";
import type { Bot, Thread, VoiceTurn } from "../types";
import { heldStartDecision, sameWords } from "../lib/headStart";
import {
  cancelVoiceWork,
  commitHeldVoice,
  dropHeldVoice,
  heldStartedAt,
  heldWordsOf,
  isApprovalLive,
  isRunning,
  newThread,
  resolveApproval,
  restateVoiceRequest,
  sendVoiceMessage,
  startHeldVoice,
  voiceApprovalQuestion,
} from "./actions";
import type { ConfirmCategory } from "../lib/voiceRisk";
import { answerNoteFor, judgedVoice, missAudited, missLine, refusalLine, voiceGate, type Strictness, type VoiceResult } from "../lib/voiceCheck";
import type { RepeatBack, VoiceHeard } from "../lib/voiceListen";
import { isVoiceCard, voiceWork } from "../lib/voiceWork";
import { pillView } from "../lib/voicePill";
import { currentStepOf } from "../lib/stepLabels";
import { TAP_LINE, nextProgress, progressWords } from "../lib/voiceProgress";
import { TimingRun } from "../lib/voiceTiming";
import { resolveModel } from "../lib/providers";
import { haltVoiceTasks } from "./tasks";
import { getState, subscribe, type AppState } from "./store";

type VoiceApi = NonNullable<NonNullable<Window["desktop"]>["voiceListen"]>;

/** An error is read out only if it is still the last word this long after it appeared (a backup model may retry first). */
const ERROR_SETTLE_MS = 1500;
/** A conversation state other than "none" this old is treated as over (the host's "missed" never came), so cards still get asked. */
const CONV_STALE_MS = 12_000;

/** The longest a sentence of a reply waits for the user to finish talking or answer a card; then the rest is dropped. */
const EARLY_WAIT_MS = 60_000;

/** How long the pill's short notices stay. */
const FLASH_MS = { missed: 2000, stopped: 1000 };
/** The store changes with every word that streams in; the pill looks at it this often at most. */
const PILL_EVERY_MS = 150;

/** Dev-only trace; lands in startup.log through the renderer console, so objects are written as JSON. */
function trace(...parts: unknown[]): void {
  if (import.meta.env.DEV) console.info("[voice]", ...parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))));
}

export function chiefOf(s: AppState): Bot | undefined {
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
  const cardInfo = new Map<string, { threadId: string; botId: string; summary: string; preview?: string; confirm?: ConfirmCategory; held?: string[] }>();
  const questions = new Map<string, string>();
  const seenCards = new Set<string>();
  let asking: string | null = null;
  /** action chains still being carried out */
  let running = 0;
  /** goes up with every stop: what was under way before one must not go on after it */
  let stops = 0;
  /** `stops` when the latest repeat-back was asked for */
  let restating = 0;
  /** the voice check's result for the latest request: a short spoken answer to its cards follows it */
  let requestVoice: VoiceResult = "unknown";
  /** Relaxed or Strict, as it was for the latest thing heard */
  let mode: RepeatBack = "strict";
  /** the audit note for the latest request */
  let requestNote = "";
  /** the audit note for the latest spoken answer to a card */
  let answerNote = "";

  /** requests sent: one sent after a reply started being spoken drops the rest of that reply */
  let sends = 0;
  /** the engine's latest phase: with push-to-talk only, no reply window can hear anything */
  let phaseNow = "listening";
  /** a card whose question a push-to-talk press cut short: asked again once the press is dealt with */
  let cutByPush: string | null = null;
  /** spoken progress for the latest request (src/lib/voiceProgress.ts); reset when a request is sent */
  let progress = { said: 0, lastAt: null as number | null, last: null as string | null, tapSaid: false };
  /** "Say what it's doing", as read with the other settings for the latest thing heard */
  let sayProgress = true;
  let progressTimer: ReturnType<typeof setInterval> | undefined;
  let progressPending = false;
  /** a push-to-talk press is being heard or decided: every line waits for it (the spec's "holds every sentence") */
  let pressHeld = false;
  /**
   * Replies spoken while they're still being written (src/lib/speakEarly.ts): what was said or queued, and the
   * chain of sentences (false once one was cut short or dropped).
   */
  const early = new Map<string, { spoken: string[]; chain: Promise<boolean>; stops: number; sends: number; final: boolean }>();

  /** how long the request being handled is taking (src/lib/voiceTiming.ts) */
  let timing: { run: TimingRun; done: boolean; spoken: boolean } | null = null;
  /** when the latest request's text arrived, and how long after the end of speech */
  let heardAt = { at: Date.now(), endedMs: 0 };

  /*
   * Voice head start (docs/superpowers/specs/2026-12-22-voice-head-start-design.md): a partial transcript at a pause
   * may start a held run; the final words commit it (same words) or drop it.
   */
  /** goes up with each wake, press, heard and miss: a partial being looked at for an older request does nothing */
  let request = 0;
  /** held starts made for this request, a live one included (two at most) */
  let heldStarts = 0;
  /** a held run of this request was dropped: its timing says so */
  let heldDropped = false;
  /** the thread the live held run started on: a drop goes there, even if the Chief has changed since */
  let heldThread: string | null = null;
  /** partials are dealt with one at a time, and a request's words wait for the last one */
  let partials: Promise<void> = Promise.resolve();

  /** The voice thread's live held run, if any, ends without a trace. */
  function dropHeld(): Promise<void> {
    const id = heldThread;
    heldThread = null;
    if (!id || heldWordsOf(id) === null) return Promise.resolve();
    heldDropped = true;
    trace("head start: drop");
    return dropHeldVoice(id);
  }

  /** A new request is starting (wake, press): anything held from an older one goes. */
  function newRequest(): void {
    request++;
    heldStarts = 0;
    heldDropped = false;
    void dropHeld();
    heldDropped = false;
  }

  /** The turn a request's words are sent with, as sendVoiceMessage would make it. */
  function actTurn(chief: Bot, threadId: string, how: RepeatBack = mode): VoiceTurn {
    const others = busyWith(getState(), chief.id, threadId);
    return { stage: "act", mode: how, ...(others.length ? { busyWith: others } : {}) };
  }

  /** A pause in what the user is saying: start, keep or drop a held run on the words so far. */
  async function headStart(text: string, req: number): Promise<void> {
    const settings = await voiceApi.get().then(
      (v) => ({ on: v.settings.headStart !== false, cloud: v.settings.recognition === "cloud", repeatBack: v.settings.repeatBack ?? ("strict" as RepeatBack) }),
      () => ({ on: false, cloud: false, repeatBack: mode }),
    );
    if (stopped || req !== request) return;
    const s = getState();
    const chief = chiefOf(s);
    if (!chief) {
      await dropHeld();
      return;
    }
    const thread = voiceThreadOf(s, chief.id);
    // the Chief changed since the held run started: it goes
    if (heldThread && heldThread !== thread?.id) await dropHeld();
    if (stopped || req !== request) return;
    const decision = heldStartDecision({
      text,
      enabled: settings.on,
      cloud: settings.cloud,
      engineChief: !!chief.engine,
      busy: isRunning(s, thread?.id),
      queued: !!thread?.queue?.length && !thread.queuePaused,
      awaitingAnswer: conv.awaiting !== "none",
      starts: heldStarts,
      liveWords: thread ? heldWordsOf(thread.id) : null,
    });
    trace("head start", decision, { starts: heldStarts });
    if (decision === "drop" || decision === "drop-and-start") await dropHeld();
    if (decision !== "start" && decision !== "drop-and-start") return;
    if (stopped || req !== request) return;
    const threadId = voiceThreadId(chief);
    heldStarts++;
    heldThread = threadId;
    const started = await startHeldVoice(threadId, text, actTurn(chief, threadId, settings.repeatBack));
    if (!started) {
      if (heldThread === threadId) heldThread = null;
      if (req === request) heldStarts--;
    }
  }

  function startTiming(chief: Bot, stage: "restate" | "act"): void {
    flushTiming();
    const model = chief.engine ? "cli" : resolveModel(chief.modelId, getState().connections).model.id;
    timing = { run: new TimingRun({ at: heardAt.at, textMs: heardAt.endedMs, mode, model, stage }, Date.now), done: false, spoken: false };
  }
  function flushTiming(): void {
    if (timing) voiceApi.timing(timing.run.result());
    timing = null;
  }
  function markTiming(stage: "firstText" | "firstWord" | "firstTool" | "done"): void {
    if (!timing) return;
    timing.run.mark(stage);
    if (stage === "done") timing.done = true;
    if (stage === "firstWord") timing.spoken = true;
    if (timing.done && timing.spoken) flushTiming();
  }

  /* what the pill shows (src/lib/voicePill.ts), from what is going on here and in the store */
  const pill = {
    flash: null as "missed" | "stopped" | null,
    collecting: false,
    replyWindow: false,
    heard: "",
    speaking: null as string | null,
    /** heard, and not yet decided what to do with it */
    deciding: false,
    /** requests sent whose runs haven't ended */
    sending: 0,
    quietSince: Date.now(),
    sent: "null",
  };
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  let pillTimer: ReturnType<typeof setTimeout> | undefined;

  /** `again`: answer the engine even if the view is the same, so the pill knows this page is alive. */
  /** The work behind the voice thread now, and whether it waits for a card to be clicked. */
  function workNow() {
    const s = getState();
    const chief = chiefOf(s);
    const voice = chief && voiceThreadOf(s, chief.id);
    const work = voice ? voiceWork(s.threads, (id) => isRunning(s, id), voice.id) : [];
    const waitsForTap = !asking && !cards.length && work.some((id) => s.threads[id]!.messages.some((m) => m.body.kind === "approval" && m.body.status === "pending" && isApprovalLive(m.id)));
    return { s, voice, work, waitsForTap };
  }

  /** The step the pill shows, as a spoken line (named when a teammate's thread is doing it). */
  function progressLine(): string | null {
    const { s, voice, work, waitsForTap } = workNow();
    if (!voice || !work.length) return null;
    if (waitsForTap) return TAP_LINE;
    const step = currentStepOf(work.map((id) => s.threads[id]!));
    if (!step) return null;
    const botId = step.threadId === voice.id ? undefined : s.threads[step.threadId]?.botId;
    return progressWords(step.label, botId ? s.bots.find((b) => b.id === botId)?.name : undefined);
  }

  /** Say the current step when nothing has been said for a while (and nobody is talking or being asked). */
  function checkProgress(): void {
    if (stopped || progressPending || !sayProgress || current || asking || cards.length || running) return;
    if (pill.collecting || pill.replyWindow || pill.deciding || !quiet()) return;
    const line = nextProgress({ now: Date.now(), quietSince: pill.quietSince, lastAt: progress.lastAt, said: progress.said, last: progress.last, line: progressLine(), tapSaid: progress.tapSaid });
    if (!line) return;
    progressPending = true;
    const chief = chiefOf(getState());
    prepareSpeech(line, chief?.voice || undefined); // a natural voice makes it meanwhile
    const t = setTimeout(() => {
      timers.delete(t);
      // "Say what it's doing" may have been turned off since the request was heard: read it fresh (rare: three a request)
      void voiceApi
        .get()
        .then(
          (s) => s.settings.sayProgress !== false,
          () => sayProgress,
        )
        .then((on) => {
          sayProgress = on;
          progressPending = false;
          // the step may have moved on, or something else started, while it was being made
          if (!on || stopped || current || asking || pill.collecting || pill.deciding || progressLine() !== line) return;
          progress = { said: progress.said + 1, lastAt: Date.now(), last: line, tapSaid: progress.tapSaid || line === TAP_LINE };
          void say(line).then(() => nextCard());
        });
    }, PILL_EVERY_MS);
    timers.add(t);
  }

  function showPill(again = false): void {
    clearTimeout(pillTimer);
    pillTimer = undefined;
    if (stopped) return;
    const { s, work, waitsForTap } = workNow();
    const quietMs = Date.now() - pill.quietSince;
    // looked at at least once a second while there is work
    if (work.length && !progressTimer) progressTimer = setInterval(checkProgress, 250);
    else if (!work.length && progressTimer) {
      clearInterval(progressTimer);
      progressTimer = undefined;
    }
    const view = pillView({
      flash: pill.flash,
      asking: asking ? (questions.get(asking) ?? null) : null,
      speaking: pill.speaking,
      collecting: pill.collecting,
      replyWindow: pill.replyWindow,
      heard: pill.heard,
      step: waitsForTap ? "Waiting for your OK in Clowder…" : (currentStepOf(work.map((id) => s.threads[id]!))?.label ?? null),
      working: work.length > 0 || pill.deciding || pill.sending > 0 || running > 0,
      quietMs,
    });
    const key = JSON.stringify(view);
    if (again || key !== pill.sent) voiceApi.pill(view);
    pill.sent = key;
    // nothing happens when a long task has been quiet for a while, so look again then
    if (view && (view.kind === "thinking" || (view.kind === "working" && !view.compact))) pillTimer = setTimeout(showPill, Math.max(PILL_EVERY_MS, 10_000 - quietMs));
  }
  let soon: ReturnType<typeof setTimeout> | undefined;
  function showPillSoon(): void {
    soon ??= setTimeout(() => {
      soon = undefined;
      showPill();
    }, PILL_EVERY_MS);
  }
  function flash(kind: "missed" | "stopped"): void {
    clearTimeout(flashTimer);
    pill.flash = kind;
    flashTimer = setTimeout(() => {
      pill.flash = null;
      showPill();
    }, FLASH_MS[kind]);
  }
  /** Something was heard or said: a long task's pill opens up again. */
  function pillBusy(): void {
    pill.quietSince = Date.now();
  }
  /** The engine stopped hearing (it heard something, or nothing, or was muted). */
  function pillHeard(): void {
    pill.collecting = false;
    pill.replyWindow = false;
    pillBusy();
  }

  // a page reload mid-sentence must not leave the wake word ignored
  voiceApi.speaking(false);

  /** Speak one line with the wake word ignored meanwhile. Resolves true if it played to the end. */
  async function say(text: string): Promise<boolean> {
    if (pressHeld) {
      // a press is being heard: wait for it; a new request it made, or a stop, drops this line
      const before = { sends, stops };
      for (let waited = 0; pressHeld && waited < EARLY_WAIT_MS; waited += PILL_EVERY_MS) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            timers.delete(t);
            resolve();
          }, PILL_EVERY_MS);
          timers.add(t);
        });
      }
      if (stopped || sends !== before.sends || stops !== before.stops) return false;
    }
    const token = ++seq;
    current = token;
    const t0 = Date.now();
    trace("say start", token, text.slice(0, 70));
    voiceApi.speaking(true, text);
    pill.speaking = text;
    pill.replyWindow = pill.collecting = false; // the engine drops what it was hearing when speech starts
    pillBusy();
    showPill();
    try {
      const chief = chiefOf(getState());
      await speak(text, chief?.voice || undefined, () => markTiming("firstWord"), chief?.voiceBefore || undefined);
    } finally {
      // a newer utterance owns the "speaking" flag now; only the latest one clears it
      if (current === token) {
        current = 0;
        voiceApi.speaking(false);
        pill.speaking = null;
        pillBusy();
        showPillSoon(); // what follows (a reply window, the next line) usually comes at once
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
    pill.speaking = null;
    showPillSoon();
  }

  /** Returns the actions it starts. */
  function feed(ev: ConvEvent): ConvAction[] {
    const r = nextStep(conv, ev);
    trace("feed", conv.awaiting, ev, "→", r.state.awaiting, r.actions);
    if (conv.awaiting === "approval" && r.state.awaiting !== "approval") asking = null;
    if (r.state.awaiting !== conv.awaiting) convAt = Date.now();
    conv = r.state;
    if (!r.actions.length) {
      nextCard();
      return r.actions;
    }
    // in order ("approve" then "Okay, going ahead."), and no new card until they're done
    running++;
    const before = stops;
    void (async () => {
      try {
        for (const a of r.actions) {
          if (stops !== before) break;
          await run(a);
        }
      } finally {
        running--;
        nextCard();
        showPillSoon();
      }
    })();
    return r.actions;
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
        sends++;
        progress = { said: 0, lastAt: null, last: null, tapSaid: false };
        interrupt("send");
        stopSpeaking(); // also between sentences: what was made ahead for the last reply isn't wanted
        startTiming(chief, a.stage === "restate" ? "restate" : "act");
        // a held start still being made settles first; then the held run is committed (same words) or dropped
        const stopsBefore = stops;
        await partials;
        if (stopped || stops !== stopsBefore) return;
        const heldWords = heldWordsOf(threadId);
        if (heldWords !== null && a.stage === "act" && sameWords(heldWords, a.text)) {
          const startedAt = heldStartedAt(threadId) ?? heardAt.at;
          timing?.run.head("commit", Math.max(0, heardAt.at - startedAt));
          if (commitHeldVoice(threadId, a.text, actTurn(chief, threadId), { fresh: a.fresh, note: requestNote })) {
            heldDropped = false;
            heldThread = null;
            // what the held run did before the words were ready counts from now
            const reply = getState().threads[threadId]?.messages.at(-1);
            if (reply?.author === "bot" && reply.body.kind === "text" && reply.body.text) markTiming("firstText");
            if (reply?.author === "bot" && reply.tools?.length) markTiming("firstTool");
            return;
          }
        }
        await dropHeld(); // also a held run left on another thread by a Chief that has changed
        if (stopped || stops !== stopsBefore) return;
        if (heldDropped) timing?.run.head("drop");
        heldDropped = false;
        if (a.stage === "restate") {
          restating = stops;
          await restateVoiceRequest(threadId, a.text, requestNote);
          markTiming("firstText");
          markTiming("done");
        }
        // not awaited: the run lasts until it's done, and its approval cards must be asked meanwhile
        // (an awaited run keeps this chain "running", which holds back every card: deadlock)
        else {
          pill.sending++;
          void sendVoiceMessage(threadId, a.text, { busyWith: busyWith(getState(), chief.id, threadId), mode, fresh: a.fresh, note: requestNote })
            .catch(() => undefined)
            .finally(() => {
              pill.sending--;
              showPillSoon();
            });
        }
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
        stopAll("stop");
        return;
      }
      case "followUp":
        if (phaseNow === "push-only") {
          awaitPress();
          return;
        }
        voiceApi.followUp();
        pill.replyWindow = true;
        pillBusy();
        showPill();
        return;
    }
  }

  /**
   * Push-to-talk only: the mic is closed, so no reply window; a press answers what was asked. Unused, it passes
   * like a reply window would.
   */
  function awaitPress(): void {
    const asked = conv;
    const t = setTimeout(() => {
      timers.delete(t);
      if (stopped || conv !== asked || pill.collecting || pill.deciding) return;
      feed({ kind: "missed", followUp: true });
    }, CONV_STALE_MS);
    timers.add(t);
  }

  /** End the speech, the questions and everything the requests started. Nothing is said about it. */
  function stopAll(why: string): void {
    stops++;
    interrupt(why);
    stopSpeaking(); // also between sentences: what was made ahead isn't wanted
    const s = getState();
    const chief = chiefOf(s);
    const thread = chief && voiceThreadOf(s, chief.id);
    void dropHeld();
    // its cards close with it: that isn't the user clicking Deny, so nothing is said about them
    cards.length = 0;
    cardInfo.clear();
    asking = null;
    if (thread) {
      // a reply cut short, or one that had just finished, stays in the thread unread
      for (const m of thread.messages) if (m.author === "bot" && m.at >= startedAt) handled.add(m.id);
      haltVoiceTasks(thread.id);
      cancelVoiceWork(thread.id);
    }
    pill.heard = "";
    flash("stopped");
    showPill();
  }

  /** Read an approval card's question; when it plays to the end, the 8 s window takes the answer. */
  async function askCard(id: string, again = false): Promise<void> {
    const info = cardInfo.get(id);
    if (!info) return;
    asking = id;
    trace("ask card", id, { again });
    let question = questions.get(id);
    if (!question) {
      question = await voiceApprovalQuestion(info.botId, info.summary, info.preview, info.confirm, info.held);
      questions.set(id, question);
    }
    if (asking !== id || stopped) return; // answered on screen while the question was being written
    if (!again && (current || running || !quiet() || pressHeld || pill.collecting || pill.deciding)) {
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
    else {
      asking = null; // cut short (Esc, or something newer was said): the card stays on screen
      if (cutByPush === id) {
        // cut by a press: never dropped; asked again once the press is dealt with
        cutByPush = null;
        cards.unshift(id);
      }
    }
  }

  /** No repeat-back, follow-up window or other question is waiting on the user. */
  function quiet(): boolean {
    return conv.awaiting === "none" || Date.now() - convAt > CONV_STALE_MS;
  }

  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Ask the oldest waiting card, once nothing else is being asked or said and no answer is awaited. */
  function nextCard(): void {
    // not over the user talking (heard or missed calls this again)
    if (asking || current || running || stopped || !cards.length || pill.collecting || pill.deciding) return;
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

  /** Approval cards raised by the voice thread and by everyone its request was handed on to (spec §5). */
  function watchApprovals(): void {
    const s = getState();
    const chief = chiefOf(s);
    const voice = chief && voiceThreadOf(s, chief.id);
    if (!voice) return;
    for (const t of Object.values(s.threads)) {
      if ((t.messages.at(-1)?.at ?? 0) < startedAt) continue; // runs on every store change: skip the old threads
      for (const m of t.messages) {
        if (m.body.kind !== "approval" || m.body.access || m.at < startedAt || !isVoiceCard(t, m, voice.id)) continue;
        const live = m.body.status === "pending" && isApprovalLive(m.id);
        if (live && !seenCards.has(m.id)) {
          seenCards.add(m.id);
          cardInfo.set(m.id, { threadId: t.id, botId: m.body.botId, summary: m.body.summary, preview: m.body.preview, confirm: m.body.confirm, ...(m.body.held ? { held: m.body.held.reasons } : {}) });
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
      // a sentence of the reply spoken early finishes first
      if (current) return settleError(threadId, messageId);
      void say(SAY.failed);
    }, ERROR_SETTLE_MS);
    timers.add(timer);
  }

  /**
   * The next sentence's turn: listening beats speaking, and a card being asked comes first. False: drop the rest
   * (stopped, a new request, Esc, the reply handled on screen, or it waited too long).
   */
  async function turnToSpeak(id: string, e: NonNullable<ReturnType<typeof early.get>>): Promise<boolean> {
    const dropped = () => stopped || stops !== e.stops || sends !== e.sends || (!e.final && handled.has(id));
    for (let waited = 0; waited < EARLY_WAIT_MS; waited += PILL_EVERY_MS) {
      if (dropped()) return false;
      if (!(current || pill.collecting || pill.deciding || asking || cards.length || conv.awaiting === "approval")) return true;
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          timers.delete(t);
          resolve();
        }, PILL_EVERY_MS);
        timers.add(t);
      });
    }
    return false;
  }

  /** Queue these sentences of a reply after the ones before them; resolves true if the last played to the end. */
  function queueSay(id: string, e: NonNullable<ReturnType<typeof early.get>>, text: string): Promise<boolean> {
    // a natural voice starts making it now, so it's ready when its turn comes; not while the user is talking
    const prepare = () => prepareSpeech(text, chiefOf(getState())?.voice || undefined);
    if (!pill.collecting && !pill.deciding) prepare();
    e.chain = e.chain.then(async (ok) => {
      if (!ok || !(await turnToSpeak(id, e))) return false;
      prepare(); // no-op when it was made ahead
      const ended = await say(text);
      nextCard(); // a card raised meanwhile is asked between sentences
      return ended;
    });
    return e.chain;
  }

  /** Speak the ready sentences of a Chief reply still being written in the voice thread. */
  function speakEarly(thread: Thread): void {
    for (const m of thread.messages) {
      if (m.author !== "bot" || !m.streaming || m.at < startedAt || handled.has(m.id) || m.body.kind !== "text" || m.voiceTurn?.stage === "restate") continue;
      let e = early.get(m.id);
      if (!e) early.set(m.id, (e = { spoken: [], chain: Promise.resolve(true), stops, sends, final: false }));
      const text = m.body.text ?? "";
      // after a tool, what the model wrote before it is finished: so is a sentence that ends the text so far
      const settled = !!m.tools?.length && endsSentence(text);
      for (const s of nextToSay(text, settled, e.spoken, { short: true })) {
        e.spoken.push(s);
        trace("say early", m.id, s.slice(0, 70));
        void queueSay(m.id, e, s);
      }
    }
  }

  /** Read each finished Chief reply in the voice thread once (also hand-off results that land later). */
  function watchReplies(): void {
    const s = getState();
    const chief = chiefOf(s);
    const thread = chief && voiceThreadOf(s, chief.id);
    if (!thread) return;
    if (timing && !timing.done) {
      const reply = thread.messages.at(-1);
      if (reply?.author === "bot" && reply.streaming) {
        if (reply.body.kind === "text" && reply.body.text) markTiming("firstText");
        if (reply.tools?.length) markTiming("firstTool");
      }
    }
    speakEarly(thread);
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
      if (m.voiceTurn?.stage === "restate" && restating !== stops) continue; // stopped while it was being written
      markTiming("done");
      const threadId = thread.id;
      const stage = m.voiceTurn?.stage === "restate" ? "restate" : "act";
      // what was already spoken while it was written isn't said again; the reply window waits for the last sentence
      const e = early.get(m.id);
      early.delete(m.id);
      let spoken: Promise<boolean>;
      if (!e?.spoken.length) {
        // read in its spoken form: a list stops after three items, asides aren't read
        const short = readySentences(text, true, { short: true }).join(" ");
        spoken = short ? say(short) : Promise.resolve(true);
      }
      else {
        e.final = true;
        const rest = nextToSay(m.body.kind === "text" ? (m.body.text ?? "") : "", true, e.spoken, { short: true });
        spoken = rest.length ? queueSay(m.id, e, rest.join(" ")) : e.chain;
      }
      void spoken.then((ended) => {
        const t = getState().threads[threadId];
        const opens = !!t && opensFollowUp(t.messages, t.queue?.length ?? 0, m.id);
        trace("reply spoken", { ended, opens, stage });
        if (ended && opens) feed({ kind: "reply", stage });
        nextCard();
      });
    }
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") void dropHeld();
    if (e.key !== "Escape" || !current) return;
    interrupt("esc");
    feed({ kind: "interrupted" });
  };
  window.addEventListener("keydown", onKey);

  /** Apply the voice check (src/lib/voiceCheck.ts) to what was heard, then carry on as usual. */
  function heard(h: VoiceHeard, check: { hasPrint: boolean; strictness: Strictness; repeatBack: RepeatBack }): void {
    if (stopped) return;
    mode = check.repeatBack;
    const said = isStopCommand(h.text) ? "stop" : classifyAnswer(h.text);
    // a press while an answer is awaited is that answer, like a reply said in the window
    const followUp = h.followUp || ((h.pushed === true || h.barged === true) && !quiet());
    // a short yes/no in a reply window with no card follows the request's voice
    const voice = judgedVoice({ said, voice: h.voice, score: h.score, seconds: h.seconds, replyWindow: followUp && conv.awaiting !== "approval" });
    const answering = conv.awaiting === "approval" && followUp;
    const g = voiceGate({
      said,
      answering,
      // a yes/no to the repeat-back is an answer, not a new request
      newRequest: conv.awaiting === "none" || conv.awaiting === "again" || !followUp || said === "other",
      voice,
      score: h.score,
      requestVoice,
      hasPrint: check.hasPrint,
      strictness: check.strictness,
      category: conv.awaiting === "approval" ? cardInfo.get(conv.messageId)?.confirm : undefined,
      woken: !followUp,
      again: followUp && conv.awaiting === "again",
    });
    trace("voice check", { voice, score: h.score, said, answering, requestVoice, gate: g.kind });
    requestVoice = g.requestVoice;
    answerNote = answerNoteFor(conv.awaiting === "approval", voice, h.score, check.hasPrint);
    if (g.note !== undefined && g.kind === "pass") requestNote = g.note;
    // the request ends without its words being sent: a held run on them goes
    if (g.kind !== "pass") void dropHeld();
    if (g.kind === "sayAgain") return void feed({ kind: "sayAgain", confirmed: h.wakeConfirmed });
    if (g.kind === "notOwner") return void feed({ kind: "notOwner", line: "" }); // a card: asked once more, then left on screen
    if (g.kind === "needsTap") {
      asking = null;
      return void feed({ kind: "needsTap" }); // the card stays on screen for a tap
    }
    if (g.kind === "refuse") {
      const s = getState();
      const chief = chiefOf(s);
      const threadId = (chief && voiceThreadOf(s, chief.id)?.id) ?? "voice";
      void window.desktop?.audit?.voice({ threadId, summary: "Voice request: " + h.text + " " + g.note, outcome: "denied" }).catch(() => undefined);
      return void feed({ kind: "notOwner", line: refusalLine(s.prefs.displayName) });
    }
    const acts = feed({ kind: "heard", text: h.text, followUp, mode, wakeConfirmed: h.wakeConfirmed });
    if (!acts.some((x) => x.kind === "send")) void dropHeld(); // a stop, an answer, or words that aren't a request
  }

  const offWake = api.onWake(() => {
    newRequest();
    clearTimeout(flashTimer);
    pill.flash = null;
    pill.collecting = !current; // a wake just as a reply starts: the engine drops it
    pill.replyWindow = false;
    pillBusy();
    showPill(true);
  });
  // push-to-talk: like a wake, but told before any audio is collected. A reply being spoken stops and the rest
  // of it is dropped; anything else waits until the press is heard (or nothing was said). Work carries on.
  // Talking over Chief is the same: the engine heard the user cut in and is collecting the rest of it.
  const cutIn = (why: string) => {
    newRequest();
    clearTimeout(flashTimer);
    pill.flash = null;
    if (current) {
      sends++;
      if (asking) cutByPush = asking;
      interrupt(why);
    }
    pressHeld = true;
    pill.collecting = true;
    pill.replyWindow = false;
    pillBusy();
    showPill(true);
  };
  const offPush = api.onPush(() => cutIn("push-to-talk"));
  const offBarge = api.onBarge?.(() => cutIn("talk-over")) ?? (() => undefined);
  // muted, locked or restarting: nothing is being heard any more, and no heard or missed will come
  let statusSeen = false;
  const offStatus = api.onStatus((s) => {
    statusSeen = true;
    const was = phaseNow;
    phaseNow = s.phase;
    if (s.phase === "listening") return;
    // on a change of phase only: with push-to-talk only (or muted) a press is heard without "listening"
    if (s.phase !== was) {
      // nothing more of this request is coming
      request++;
      void dropHeld();
      pressHeld = false;
      const waiting = pill.replyWindow;
      if (pill.collecting || waiting) pillHeard();
      if (waiting) feed({ kind: "missed", followUp: true });
    }
    // always answered: the host takes the pill (and Esc twice) away when the engine stops, unless this page
    // says there is still work behind it
    showPill(true);
  });
  // a page loaded after the phase last changed hears no status (push-only would open reply windows that hear
  // nothing): read it once
  void voiceApi.get().then(
    (s) => {
      if (!statusSeen && s.status?.phase) phaseNow = s.status.phase;
      sayProgress = s.settings?.sayProgress !== false;
    },
    () => undefined,
  );
  const offHeard = api.onHeard((h) => {
    // the final words: partials still on their way are too late
    request++;
    heldStarts = 0;
    pillHeard();
    pill.heard = h.text;
    pill.deciding = true;
    showPill(true);
    heardAt = { at: Date.now(), endedMs: h.endedMs };
    if (!chiefOf(getState())) {
      pill.deciding = false;
      void dropHeld();
      void say(SAY.noChief);
      return;
    }
    // read fresh each time: the card changes the strictness and the voiceprint without telling this bridge
    const before = stops;
    void voiceApi
      .get()
      .then(
        (s) => {
          sayProgress = s.settings.sayProgress !== false;
          return { hasPrint: s.status.voiceprint === true, strictness: s.settings.strictness ?? "normal", repeatBack: s.settings.repeatBack ?? "strict" };
        },
        () => ({ hasPrint: false, strictness: "normal" as Strictness, repeatBack: "strict" as RepeatBack }),
      )
      .then((check) => {
        if (stops === before) heard(h, check);
      })
      .finally(() => {
        pill.deciding = false;
        if (h.pushed || h.barged) pressHeld = false; // decided: a new request has been sent by now (lines before it are dropped)
        nextCard(); // a card held while this was being heard
        showPillSoon();
      });
  });
  const offMissed = api.onMissed((m) => {
    request++;
    void dropHeld();
    if (m.pushed || m.barged) pressHeld = false;
    pillHeard();
    if (!m.followUp) flash("missed"); // a reply window that passes unused is not a miss
    if (!m.pushed && !m.barged && missAudited(m.followUp)) {
      // counted by scripts/voice-report.mjs as a possible false wake
      const s = getState();
      const chief = chiefOf(s);
      const threadId = (chief && voiceThreadOf(s, chief.id)?.id) ?? "voice";
      void window.desktop?.audit?.voice({ threadId, summary: missLine(m.heard), outcome: "ok" }).catch(() => undefined);
    }
    feed({ kind: "missed", followUp: m.followUp });
    showPill(true);
  });
  const offPartial =
    api.onPartial?.((p) => {
      if (stopped) return;
      pill.heard = p.text;
      showPill(true);
      const req = request;
      partials = partials.then(() => headStart(p.text, req)).catch(() => undefined);
    }) ?? (() => undefined);
  const offStop = api.onStop(() => {
    pressHeld = false;
    pillHeard();
    pill.deciding = false;
    conv = INITIAL;
    convAt = Date.now();
    stopAll("esc twice or the pill");
  });
  const offStore = subscribe(() => {
    watchReplies();
    watchApprovals();
    showPillSoon();
  });
  // after a page reload: what is still running, or nothing
  showPill(true);

  return () => {
    void dropHeld();
    stopped = true;
    clearTimeout(flashTimer);
    clearTimeout(pillTimer);
    clearTimeout(soon);
    voiceApi.pill(null);
    offWake();
    offPush();
    offBarge();
    offStatus();
    offStop();
    window.removeEventListener("keydown", onKey);
    offHeard();
    offMissed();
    offPartial();
    offStore();
    for (const t of timers) clearTimeout(t);
    clearInterval(progressTimer);
    if (current) {
      current = 0;
      stopSpeaking();
      voiceApi.speaking(false);
    }
  };
}
