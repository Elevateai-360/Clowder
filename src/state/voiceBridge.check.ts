// Run: npx esbuild src/state/voiceBridge.check.ts --bundle --platform=node --define:import.meta.env={} --outfile=node_modules/.cache/voiceBridge.cjs && node node_modules/.cache/voiceBridge.cjs
// The real bridge, store and actions, with a fake engine, a fake voice and a fake run host.
import assert from "node:assert/strict";
import type { PillView } from "../lib/voicePill";
import { PillState } from "../host/voicePill";

type Cb = (x?: never) => void;
const engine: Record<string, Cb> = {};
const pills: (PillView | null)[] = [];
const runs: { runId: string; threadId: string; botId: string; messageId: string; voice?: string; held?: true; turns?: unknown[] }[] = [];
const cancelled: string[] = [];
/** head start: runs the page let go of, runs it acked, timings sent, and what a reload finds in the host */
const released: string[] = [];
const acks: string[] = [];
const timings: Record<string, unknown>[] = [];
let attachSnaps: unknown[] = [];
let abortSeq = 1_000_000;
/** how long the host takes to end a cancelled held run */
let abortDelay = 5;
const audits: string[] = [];
let followUps = 0;
let hostEvent: (e: object) => void = () => undefined;
let repeatBack = "relaxed";
let recognition = "local";
let sayProgress = true;
let hasPrint = false;
let statusPhase = "listening";
/** holds back voiceListen.get, so a stop can arrive while a request is being looked at */
let gate: Promise<void> = Promise.resolve();
/** holds back the model that writes the repeat-back and the card questions */
let writing: Promise<void> = Promise.resolve();
const on = (name: string) => (cb: Cb) => ((engine[name] = cb), () => undefined);

/** the line being "spoken"; finish() plays it to the end */
let playing = null as { text: string; voice?: { name: string }; onstart?: () => void; onend?: () => void; onerror?: () => void } | null;
/** natural voice: pieces asked of the speech worker, sounds playing, and the "speaking" flag as sent */
const says: { text: string; sid: number; resolve: (a: { samples: Float32Array; sampleRate: number }) => void; reject: (e: Error) => void }[] = [];
const sources: { end: () => void }[] = [];
const speakingFlags: boolean[] = [];
/** what the page said it was speaking, for the engine's echo check */
const speakingTexts: string[] = [];
let naturalStops = 0;
const spoken: string[] = [];
/** the host's side of the pill, as voiceListen.ts drives it */
const host = new PillState({
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
  onShow: () => undefined,
});
let muted = false;
const mute = (on: boolean) => {
  muted = on;
  if (on) host.ended();
  emit("status", { phase: on ? "muted" : "listening" });
};
const g = globalThis as Record<string, unknown>;
g.SpeechSynthesisUtterance = class {
  constructor(public text: string) {}
};
g.AudioContext = class {
  state = "running";
  destination = {};
  createBuffer() {
    return { copyToChannel: () => undefined };
  }
  createBufferSource() {
    const src: { onended?: () => void; connect: () => void; start: () => void; stop: () => void } = {
      connect: () => undefined,
      start: () => void sources.push({ end: () => src.onended?.() }),
      stop: () => undefined,
    };
    return src;
  }
  resume() {}
};
g.speechSynthesis = {
  getVoices: () => [{ name: "Microsoft Zira" }],
  speak: (u: NonNullable<typeof playing>) => {
    playing = u;
    spoken.push(u.text);
    u.onstart?.();
  },
  cancel: () => {
    const u = playing;
    playing = null;
    u?.onend?.();
  },
};
const finish = () => {
  const u = playing;
  playing = null;
  u?.onend?.();
};
const anything: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === "then" ? undefined : anything), apply: () => Promise.resolve(undefined) });
const store = new Map<string, string>();
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.window = Object.assign(globalThis, {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  desktop: {
    platform: "win32",
    audit: { voice: (e: { summary: string }) => (audits.push(e.summary), Promise.resolve()) },
    host: {
      onEvent: (cb: typeof hostEvent) => ((hostEvent = cb), () => undefined),
      run: (r: (typeof runs)[number]) => (runs.push(r), Promise.resolve({ status: "accepted" })),
      cancel: (id: string) => {
        cancelled.push(id);
        // the host ends a held run it was told to cancel (the other cases send their own "Stopped")
        const r = runs.find((x) => x.runId === id);
        if (r?.held) setTimeout(() => hostEvent({ type: "error", aborted: true, message: "Stopped", runId: r.runId, threadId: r.threadId, botId: r.botId, messageId: r.messageId, seq: ++abortSeq }), abortDelay);
        return Promise.resolve();
      },
      release: (id: string) => (released.push(id), Promise.resolve(true)),
      approve: () => Promise.resolve(),
      ack: (id: string) => (acks.push(id), Promise.resolve()),
      attach: () => Promise.resolve(attachSnaps),
      complete: () => writing.then(() => ({ text: "Shall I do that?", input: 1, output: 1 })),
    },
    naturalVoice: {
      get: () => Promise.resolve({ state: "ready" }),
      onStatus: () => () => undefined,
      say: (text: string, sid: number) => new Promise((resolve, reject) => says.push({ text, sid, resolve, reject })),
      stop: () => void naturalStops++,
      drop: () => undefined,
      download: () => Promise.resolve(),
      cancel: () => Promise.resolve(),
      remove: () => Promise.resolve(),
    },
    voiceListen: {
      get: () => gate.then(() => ({ settings: { strictness: "normal", repeatBack, sayProgress, recognition }, status: { voiceprint: hasPrint, phase: statusPhase } })),
      onStatus: on("status"),
      onWake: on("wake"),
      onHeard: on("heard"),
      onMissed: on("missed"),
      onStop: on("stop"),
      onPush: on("push"),
      onBarge: on("barge"),
      onPartial: on("partial"),
      speaking: (on: boolean, text?: string) => void (speakingFlags.push(on), on && text !== undefined && speakingTexts.push(text)),
      followUp: () => {
        followUps++;
        // what openVoiceFollowUp does when the engine is off
        if (muted) setTimeout(() => emit("missed", { followUp: true, at: Date.now() }), 1);
      },
      timing: (t: Record<string, unknown>) => void timings.push(t),
      pill: (v: PillView | null) => void (pills.push(v), host.page(v)),
    },
  },
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** long enough for the bridge's own short timers */
const settle = () => wait(260);
const emit = (name: string, x?: unknown) => engine[name]!(x as never);
const hear = (text: string, followUp = false) => emit("heard", { text, seconds: 2, followUp, at: Date.now(), voice: "unknown", score: null, endedMs: 900, wakeConfirmed: true });
/** the wake phrase wasn't clearly heard: the request is repeated back (Relaxed and Strict alike) */
const hearDoubt = (text: string) => emit("heard", { text, seconds: 2, followUp: false, at: Date.now(), voice: "unknown", score: null, endedMs: 900, wakeConfirmed: false });
const last = () => pills.at(-1) ?? null;
const kind = () => last()?.kind ?? null;

async function main(): Promise<void> {
  const { getState, setState } = await import("./store");
  const { answerVoice } = await import("./voiceBridge");
  // a model that runs in the host, so nothing is called from here
  setState((s) => ({
    connections: [{ id: "c", name: "Test", kind: "openai", baseUrl: "http://127.0.0.1:1", hasKey: true, createdAt: 0, enabled: true, models: [{ id: "m", label: "M" }] } as never],
    bots: s.bots.map((b) => ({ ...b, modelId: "c::m", speakReplies: false })),
    prefs: { ...s.prefs, suggestReplies: false },
  }));
  const off = answerVoice();
  const run = () => runs.at(-1)!;
  let seq = 0;
  const event = (type: string, more: object = {}, r = run()) => hostEvent({ type, runId: r.runId, threadId: r.threadId, botId: r.botId, messageId: r.messageId, seq: ++seq, ...more });
  const done = (text: string, r = run()) => {
    event("text", { delta: text }, r);
    event("done", { result: { text, usage: { input: 1, output: 1 } } }, r);
  };

  // on mount the pill is told what is true now, so one left by a page that reloaded goes away
  assert.deepEqual([...pills], [null]);

  // a wake that hears nothing
  emit("wake");
  assert.deepEqual(last(), { kind: "listening" });
  emit("missed", { followUp: false, at: Date.now() });
  assert.deepEqual(last(), { kind: "missed" });
  await wait(2100);
  assert.equal(kind(), "speaking"); // "Sorry, I didn't catch that."
  finish();
  await settle();
  assert.equal(last(), null);

  // a request: heard, working, spoken, your turn, gone
  emit("wake");
  hear("what's on tomorrow?");
  assert.deepEqual(last(), { kind: "thinking", text: "what's on tomorrow?" });
  await settle();
  assert.equal(runs.length, 1);
  assert.deepEqual(last(), { kind: "thinking", text: "what's on tomorrow?" });
  event("tool", { activity: { id: "t", name: "web_fetch", detail: "secret.example", status: "running" } });
  await settle();
  assert.deepEqual(last(), { kind: "working", text: "Reading a page…", compact: false });
  done("Three meetings.");
  await settle();
  assert.deepEqual(last(), { kind: "speaking", text: "Three meetings." });
  finish();
  await settle();
  assert.deepEqual(last(), { kind: "yourTurn" });
  assert.equal(followUps, 1);
  const before = pills.length;
  emit("missed", { followUp: true, at: Date.now() });
  await settle();
  assert.equal(last(), null);
  assert.ok(!pills.slice(before).some((p) => p?.kind === "missed"), "an unused reply window is not a miss");

  // 18 Dec: "Let me open a fresh one." was written 9 s in and spoken at 22 s. Now each sentence is spoken once it's
  // finished, the text before a tool too, nothing twice, and the reply window waits for the last one.
  emit("wake");
  hear("open notepad and type hello");
  await settle();
  event("text", { delta: "Notepad isn't open. Let me open" });
  await settle();
  assert.equal(spoken.at(-1), "Notepad isn't open.");
  event("text", { delta: " a fresh one." });
  event("tool", { activity: { id: "t2", name: "computer_open", detail: "Notepad", status: "running" } });
  await settle();
  assert.equal(spoken.at(-1), "Notepad isn't open.", "the next waits for the one playing");
  finish();
  await settle();
  assert.equal(spoken.at(-1), "Let me open a fresh one.");
  const ups = followUps;
  const saidBefore = spoken.length;
  const full = "Notepad isn't open. Let me open a fresh one.\n\nDone, it's typed. ✅";
  event("text", { delta: "\n\nDone, it's typed. ✅" });
  event("done", { result: { text: full, usage: { input: 1, output: 1 } } });
  await settle();
  assert.equal(followUps, ups, "no reply window while it's still speaking");
  finish();
  await settle();
  assert.deepEqual(spoken.slice(saidBefore), ["Done, it's typed."], "only what wasn't said yet");
  assert.equal(followUps, ups);
  finish();
  await settle();
  assert.equal(followUps, ups + 1, "the reply window after the last sentence");
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // a long list is read as its first three items, then "The rest is in the chat.", and nothing more of it
  emit("wake");
  hear("top ten headlines");
  await settle();
  const listFrom = spoken.length;
  const items = Array.from({ length: 10 }, (_, i) => `${i + 1}. Story ${i + 1} happened.`).join("\n");
  const listReply = `Here are the top ten:\n${items}\nWant more on any of them?`;
  event("text", { delta: listReply.slice(0, 60) });
  await settle();
  event("text", { delta: listReply.slice(60) });
  event("done", { result: { text: listReply, usage: { input: 1, output: 1 } } });
  for (let i = 0; i < 8; i++) {
    finish();
    await settle();
  }
  assert.deepEqual(spoken.slice(listFrom), ["Here are the top ten:", "1. Story 1 happened.", "2. Story 2 happened.", "3. Story 3 happened.", "The rest is in the chat."]);
  emit("missed", { followUp: true, at: Date.now() });
  await settle();
  // a reply that arrives whole (nothing spoken while it was written) is cut the same way
  emit("wake");
  hear("what can you do");
  await settle();
  const wholeFrom = spoken.length;
  const whole = "I can:\n- Open apps.\n- Read pages.\n- Type.\n- Pause videos.\n> [!TIP]\n> Windows blocks some apps.";
  event("done", { result: { text: whole, usage: { input: 1, output: 1 } } });
  for (let i = 0; i < 4; i++) {
    finish();
    await settle();
  }
  assert.equal(spoken.slice(wholeFrom).join(" "), "I can: - Open apps. - Read pages. - Type. The rest is in the chat.");
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // listening beats speaking: the next sentence waits while the user talks, and a new request drops the rest
  emit("wake");
  hear("read my day");
  await settle();
  const old = run();
  event("text", { delta: "First a call. Then" });
  await settle();
  assert.equal(spoken.at(-1), "First a call.");
  finish();
  await settle();
  // a gap between sentences (the wake word is ignored while one plays): the user starts talking
  emit("wake");
  event("text", { delta: " lunch. Then" }, old);
  await settle();
  assert.equal(spoken.at(-1), "First a call.", "the user is talking: Then lunch waits");
  emit("missed", { followUp: true, at: Date.now() });
  await settle();
  assert.equal(spoken.at(-1), "Then lunch.", "nothing was heard: it carries on");
  emit("wake");
  hear("stop that and open notepad");
  await settle();
  event("text", { delta: " a review. And more." }, old);
  event("done", { result: { text: "First a call. Then lunch. Then a review. And more.", usage: { input: 1, output: 1 } } }, old);
  await settle();
  assert.ok(!spoken.some((t) => /review|And more/.test(t)), "the old reply's rest is dropped (it stays in the thread)");
  emit("stop");
  event("error", { aborted: true, message: "Stopped" });
  await wait(1100);
  cancelled.length = 0; // the cases below count their own

  // muted half-way through a request: nothing more is coming
  emit("wake");
  emit("status", { phase: "muted" });
  assert.equal(last(), null);

  // a line spoken while something is being heard: the engine drops that, so the pill must not go back to it
  emit("wake");
  hear("tell me a joke");
  await settle();
  emit("wake");
  done("Knock knock.");
  await settle();
  assert.equal(kind(), "speaking");
  finish();
  await settle();
  assert.notEqual(kind(), "listening");
  emit("missed", { followUp: true, at: Date.now() });

  // a card: asked on the pill, and when it has to be clicked the pill says so
  emit("wake");
  hear("send it to Sam");
  await settle();
  event("approval", { approvalId: "a1", tool: "mcp_mail", summary: "Send email to Sam", confirm: "send" });
  await settle();
  assert.equal(kind(), "asking");
  finish();
  await settle();
  assert.equal(kind(), "asking");
  // "Hey Chief, stop": the card closes as denied, nothing is said, and the pill says so for a second
  const said = spoken.length;
  hear("stop", true);
  await settle();
  assert.equal(kind(), "stopped");
  assert.deepEqual(cancelled, [run().runId]);
  event("error", { aborted: true, message: "Stopped" });
  await wait(1100);
  assert.equal(last(), null);
  assert.equal(spoken.length, said, "a stop says nothing");

  /* ---- Esc twice, or Stop on the pill ---- */
  // while working
  emit("wake");
  hear("plan my week");
  await settle();
  const working = run();
  emit("stop");
  assert.equal(kind(), "stopped");
  assert.ok(cancelled.includes(working.runId));
  // the reply had just finished anyway: it stays in the thread, unspoken
  done("Here is your week.", working);
  await wait(1200);
  assert.equal(last(), null);
  assert.equal(spoken.length, said);
  assert.ok(getState().threads[working.threadId]!.messages.some((m) => m.body.kind === "text" && m.body.text.startsWith("Here is your week.")));

  // while speaking: silent at once
  emit("wake");
  hear("what time is it?");
  await settle();
  done("It's noon.");
  await settle();
  assert.ok(playing);
  emit("stop");
  assert.equal(playing, null);
  const opened = followUps;
  await wait(1200);
  assert.equal(last(), null);
  assert.equal(followUps, opened, "no reply window after a stop");

  // while a request is still being looked at: it must not start
  let open = () => undefined as void;
  gate = new Promise((r) => (open = r));
  const n = runs.length;
  emit("wake");
  hear("delete everything");
  emit("stop");
  open();
  await settle();
  assert.equal(runs.length, n);
  // a stop in the repeat-back (a doubtful wake, in Strict): the request doesn't start
  // (a "yes" after the stop is a new request, as in Relaxed: spec 2026-12-19-voice-approval-modes)
  gate = Promise.resolve();
  repeatBack = "strict";
  emit("wake");
  hearDoubt("book a table");
  await settle();
  assert.equal(kind(), "speaking");
  assert.equal(spoken.at(-1), "Shall I do that?");
  finish();
  await settle();
  emit("stop");
  await settle();
  assert.equal(runs.length, n, "the cancelled request must not start");
  finish();
  emit("stop");

  // stopped while the repeat-back is still being written
  await wait(1100);
  writing = new Promise((r) => (open = r));
  const lines = spoken.length;
  emit("wake");
  hearDoubt("cancel my dentist");
  await settle();
  emit("stop");
  open();
  await settle();
  assert.equal(spoken.length, lines, "a repeat-back that comes after the stop isn't read out");
  await wait(1000);
  assert.equal(last(), null);

  /* ---- muted or locked while something is under way ---- */
  repeatBack = "relaxed";
  emit("wake");
  hear("plan my month");
  await settle();
  mute(true);
  await wait(3300);
  assert.equal(host.active, true, "the work goes on, so its pill and Esc twice stay");
  done("Planned.");
  await settle();
  assert.equal(kind(), "speaking");
  finish();
  await settle();
  assert.equal(last(), null, "no reply window while muted");
  mute(false);
  // muted while a card waits for its answer: the question ends, the card stays to be clicked
  emit("wake");
  hear("send it to Ana");
  await settle();
  event("approval", { approvalId: "a2", tool: "mcp_mail", summary: "Send email to Ana", confirm: "send" });
  await settle();
  finish();
  await settle();
  assert.equal(kind(), "asking");
  mute(true);
  for (let i = 0; i < 4; i++) {
    await settle();
    finish();
  }
  await settle();
  assert.deepEqual(last(), { kind: "working", text: "Waiting for your OK in Clowder…", compact: false });
  mute(false);
  emit("stop");
  event("error", { aborted: true, message: "Stopped" });
  await wait(1100);

  // an access card has to be clicked: that isn't work
  emit("wake");
  hear("check my mail");
  await settle();
  event("approval", { approvalId: "a3", tool: "mcp_mail", summary: "Use Gmail", access: true });
  await settle();
  assert.deepEqual(last(), { kind: "working", text: "Waiting for your OK in Clowder…", compact: false });
  emit("stop");
  event("error", { aborted: true, message: "Stopped" });
  await wait(1100);

  // a wake that lands just as a reply starts: the engine drops it
  emit("wake");
  hear("say hi");
  await settle();
  done("Hi.");
  await settle();
  emit("wake");
  assert.equal(kind(), "speaking");
  finish();
  await settle();
  assert.notEqual(kind(), "listening");
  emit("missed", { followUp: true, at: Date.now() });

  /* ---- the voice check in a reply window ---- */
  // 19 Dec: a one-word "yes" in the reply window scored 0.18 and was refused; with no card it follows the request
  hasPrint = true;
  emit("wake");
  emit("heard", { text: "list some birds", seconds: 3, followUp: false, at: Date.now(), voice: "match", score: 0.7, endedMs: 900, wakeConfirmed: true });
  await settle();
  done("Robins, owls and crows. Want more?");
  await settle();
  finish();
  await settle();
  const birdRuns = runs.length;
  const birdSaid = spoken.length;
  emit("heard", { text: "yes", seconds: 1, followUp: true, at: Date.now(), voice: "no-match", score: 0.18, endedMs: 400, wakeConfirmed: true });
  await settle();
  assert.ok(!spoken.slice(birdSaid).some((t) => t.startsWith("Sorry, I only take requests")), "not refused");
  assert.equal(runs.length, birdRuns + 1, "the yes goes to the Chief");
  // a new request in a clearly different voice is still refused
  done("Here are more.");
  await settle();
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();
  emit("wake");
  emit("heard", { text: "delete my files", seconds: 3, followUp: false, at: Date.now(), voice: "no-match", score: 0.1, endedMs: 400, wakeConfirmed: true });
  await settle();
  assert.match(spoken.at(-1) ?? "", /^Sorry, I only take requests/);
  finish();
  await settle();
  hasPrint = false;

  /* ---- push-to-talk ---- */
  const hearPushed = (text: string) => emit("heard", { text, seconds: 1, followUp: false, at: Date.now(), voice: "unknown", score: null, endedMs: 200, wakeConfirmed: true, pushed: true });
  // a press while a reply is being spoken: that sentence stops, the rest of the reply is never said, no reply
  // window opens for it, and the work isn't stopped
  emit("wake");
  hear("read me the news");
  await settle();
  const news = run();
  event("text", { delta: "One happened. Two happened. Three happened. And" }, news);
  await settle();
  assert.equal(spoken.at(-1), "One happened.");
  const newsSaid = spoken.length;
  const newsUps = followUps;
  const newsCancels = cancelled.length;
  emit("push");
  assert.equal(playing, null, "the sentence stops at once");
  assert.deepEqual(last(), { kind: "listening" });
  event("done", { result: { text: "One happened. Two happened. Three happened. And that's all.", usage: { input: 1, output: 1 } } }, news);
  await settle();
  assert.equal(spoken.length, newsSaid, "the rest of the cut reply is never said");
  assert.equal(cancelled.length, newsCancels, "the work isn't stopped");
  // pushed, with nothing awaited: a new request
  const beforePush = runs.length;
  hearPushed("what time is it");
  await settle();
  assert.equal(runs.length, beforePush + 1, "a new request");
  assert.equal(followUps, newsUps, "no reply window for the cut reply");
  // talking over Chief: the line stops at once like a press, and what was said is a new request
  const story = run();
  event("text", { delta: "First story. Second story. And" }, story);
  await settle();
  assert.equal(spoken.at(-1), "First story.");
  assert.equal(speakingTexts.at(-1), "First story.", "the engine is told what is being said");
  const storySaid = spoken.length;
  emit("barge");
  assert.equal(playing, null, "stopped at once");
  assert.equal(speakingFlags.at(-1), false);
  event("done", { result: { text: "First story. Second story. And the weather.", usage: { input: 1, output: 1 } } }, story);
  await settle();
  assert.equal(spoken.length, storySaid, "the rest of the cut reply is never said");
  const beforeBarge = runs.length;
  emit("heard", { text: "skip the sports", seconds: 1, followUp: false, at: Date.now(), voice: "unknown", score: null, endedMs: 200, wakeConfirmed: true, barged: true });
  await settle();
  assert.equal(runs.length, beforeBarge + 1, "a new request");
  finish();
  await settle();
  // a press while work goes on: a sentence that is ready meanwhile waits for the press; nothing heard lets it through
  const clock = run();
  const auditsBefore = audits.length;
  emit("push");
  event("text", { delta: "Twelve o'clock. And" }, clock);
  await settle();
  assert.ok(!spoken.includes("Twelve o'clock."), "held while the press is being heard");
  emit("missed", { followUp: false, at: Date.now(), pushed: true });
  assert.equal(audits.length, auditsBefore, "a press that heard nothing isn't a possible false wake");
  for (let i = 0; i < 6 && !spoken.includes("Twelve o'clock."); i++) {
    await wait(500);
    finish();
  }
  assert.ok(spoken.includes("Twelve o'clock."), "said once the press is over");
  event("done", { result: { text: "Twelve o'clock. And sunny.", usage: { input: 1, output: 1 } } }, clock);
  for (let i = 0; i < 3; i++) {
    await settle();
    finish();
  }
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // a reply that arrives whole during a press waits for it; nothing heard lets it through
  emit("wake");
  hear("book a table at seven");
  await settle();
  const booking = run();
  emit("push");
  done("Booked for seven.", booking);
  await settle();
  assert.ok(!spoken.includes("Booked for seven."), "held while the press is heard");
  emit("missed", { followUp: false, at: Date.now(), pushed: true });
  for (let i = 0; i < 8 && !spoken.includes("Booked for seven."); i++) {
    await wait(400);
    finish();
  }
  assert.ok(spoken.includes("Booked for seven."), "said once the press is over");
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();
  // ...and a new request made by the press drops it
  emit("wake");
  hear("book a table at six");
  await settle();
  const booking2 = run();
  emit("push");
  done("Booked for six.", booking2);
  await settle();
  hearPushed("actually make it eight");
  await settle();
  await wait(600);
  assert.ok(!spoken.includes("Booked for six."), "the old reply isn't read after the new request");
  done("Moved to eight.");
  await settle();
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // after a repeat-back's "Shall I…?" (a doubtful wake), a pushed "yes" confirms it, like a "yes" in the reply window
  repeatBack = "strict";
  emit("wake");
  hearDoubt("book a table for two");
  await settle();
  assert.equal(spoken.at(-1), "Shall I do that?");
  finish();
  await settle();
  const strictRuns = runs.length;
  emit("push");
  hearPushed("yes");
  await settle();
  assert.equal(runs.length, strictRuns + 1, "the press answered the repeat-back");
  repeatBack = "relaxed";
  done("Booked.");
  await settle();
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // push-to-talk only (the mic is closed), Strict: a press is never a doubtful wake, so the request starts at once
  emit("status", { phase: "push-only" });
  repeatBack = "strict";
  const onlyRuns = runs.length;
  emit("push");
  hearPushed("book the car wash");
  await settle();
  assert.notEqual(spoken.at(-1), "Shall I do that?", "Strict doesn't repeat a request back");
  assert.equal(runs.length, onlyRuns + 1, "started at once");
  const onlyUps = followUps;
  repeatBack = "relaxed";
  done("Booked the car wash.");
  await settle();
  finish();
  await settle();
  assert.equal(followUps, onlyUps);
  emit("status", { phase: "listening" });
  await settle();

  // a card's question has been asked: a pushed "yes" answers it
  emit("wake");
  hear("make the notes doc");
  await settle();
  event("approval", { approvalId: "p1", tool: "mcp_docs", summary: "Create the notes doc" });
  await settle();
  assert.equal(kind(), "asking");
  finish();
  await settle();
  emit("push");
  hearPushed("yes");
  await settle();
  assert.ok(audits.some((a) => a.startsWith("Spoken approval: approved Create the notes doc")), "approved by the press");
  finish();
  emit("stop");
  event("error", { aborted: true, message: "Stopped" });
  await wait(1100);

  // a card's question cut by a press: the card stays, and its question is asked again once the press is dealt with
  emit("wake");
  hear("tidy my files");
  await settle();
  event("approval", { approvalId: "p2", tool: "mcp_files", summary: "Move three files" });
  await settle();
  assert.equal(kind(), "asking");
  const question = spoken.at(-1)!;
  const askedFrom = spoken.length;
  emit("push");
  assert.equal(playing, null);
  await settle();
  assert.equal(spoken.length, askedFrom, "not asked again over the press");
  hearPushed("what's the weather");
  await settle();
  assert.equal(spoken.length, askedFrom + 1, "asked again");
  assert.equal(spoken.at(-1), question);
  assert.ok(playing, "being asked");
  finish();
  emit("stop");
  event("error", { aborted: true, message: "Stopped" });
  await wait(1100);

  /* ---- spoken progress ---- */
  const { PROGRESS } = await import("../lib/voiceProgress");
  const { runWorkspaceAction: startTask } = await import("./workspaceActions");
  const realProgress = { ...PROGRESS };
  Object.assign(PROGRESS, { firstMs: 400, everyMs: 700 });
  const tool = (id: string, name: string, r = run()) => event("tool", { activity: { id, name, detail: "x", status: "running" } }, r);
  // a request sits in a web search with nothing said: the step is said once, then each new step, three at most
  emit("wake");
  hear("find me a flight");
  await settle();
  const flight = run();
  tool("s1", "web_search", flight);
  const progFrom = spoken.length;
  await wait(800);
  assert.deepEqual(spoken.slice(progFrom), ["Searching the web."]);
  assert.equal((playing as { text: string } | null)?.text, "Searching the web.", "being said");
  emit("push"); // a press stops it like any speech
  assert.equal(playing, null);
  emit("missed", { followUp: false, at: Date.now(), pushed: true });
  await wait(2200);
  finish(); // "Sorry, I didn't catch that."
  await wait(1200);
  assert.deepEqual(spoken.slice(progFrom), ["Searching the web.", "Sorry, I didn't catch that."], "not the same step twice in a row");
  tool("s2", "web_fetch", flight);
  await wait(1200);
  assert.equal(spoken.at(-1), "Reading a page.");
  finish();
  tool("s3", "read_file", flight);
  await wait(1200);
  assert.equal(spoken.at(-1), "Reading a file.");
  finish();
  tool("s4", "web_search", flight);
  await wait(1200);
  assert.equal(spoken.at(-1), "Reading a file.", "three per request");
  emit("stop");
  event("error", { aborted: true, message: "Stopped" }, flight);
  await wait(1100);
  // the next request counts again; a teammate's step names the teammate
  emit("wake");
  hear("ask someone to read the report page");
  await settle();
  const boss = run();
  const helper = getState().bots.find((b) => !b.chief)!;
  await startTask("create_task", { title: "Read the report page", owner: helper.name }, boss.botId, boss.threadId);
  await settle();
  const helperRun = run();
  assert.equal(helperRun.botId, helper.id);
  const helperFrom = spoken.length;
  tool("m1", "web_fetch", helperRun);
  await wait(900);
  assert.deepEqual(spoken.slice(helperFrom), [`${helper.name} is reading a page.`]);
  finish();
  emit("stop");
  event("error", { aborted: true, message: "Stopped" }, helperRun);
  event("error", { aborted: true, message: "Stopped" }, boss);
  await wait(1100);
  // not while the user is talking
  emit("wake");
  hear("look up the weather");
  await settle();
  const weather = run();
  assert.notEqual(weather, helperRun, "a new run");
  tool("w1", "web_search", weather);
  emit("wake");
  const talkFrom = spoken.length;
  await wait(900);
  assert.equal(spoken.length, talkFrom, "not while something is being heard");
  emit("stop");
  event("error", { aborted: true, message: "Stopped" }, weather);
  await wait(1100);
  // "Say what it's doing" off
  sayProgress = false;
  emit("wake");
  hear("search the news");
  await settle();
  const news2 = run();
  tool("n1", "web_search", news2);
  const offFrom = spoken.length;
  await wait(900);
  assert.equal(spoken.length, offFrom, "off: nothing said");
  emit("stop");
  event("error", { aborted: true, message: "Stopped" }, news2);
  await wait(1100);
  sayProgress = true;
  // turned off while the work runs: no more lines (19 Dec: up to three more were said)
  emit("wake");
  hear("search the shops");
  await settle();
  const shops = run();
  sayProgress = false;
  tool("o1", "web_search", shops);
  const midFrom = spoken.length;
  await wait(900);
  assert.equal(spoken.length, midFrom, "turned off mid-task: nothing more said");
  emit("stop");
  event("error", { aborted: true, message: "Stopped" }, shops);
  await wait(1100);
  sayProgress = true;
  Object.assign(PROGRESS, realProgress);

  /* ---- a task the Chief makes for a voice request is voice work too ---- */
  const { runWorkspaceAction } = await import("./workspaceActions");
  const { retryLast } = await import("./actions");
  emit("wake");
  hear("have someone email Sam the report");
  await settle();
  const chiefRun = run();
  const mate = getState().bots.find((b) => !b.chief)!;
  await runWorkspaceAction("create_task", { title: "Email Sam the report", owner: mate.name }, chiefRun.botId, chiefRun.threadId);
  await settle();
  const taskRun = run();
  await runWorkspaceAction("create_task", { title: "Tidy the folder", owner: mate.name, start: false }, chiefRun.botId, chiefRun.threadId);
  assert.equal(taskRun.botId, mate.id);
  assert.equal(taskRun.voice, "teammate", "the voice approval rules apply to it");
  done("It's on its way.", chiefRun);
  await settle();
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();
  assert.notEqual(last(), null, "the task still runs");
  emit("stop");
  assert.ok(cancelled.includes(taskRun.runId));
  const count = runs.length;
  event("error", { aborted: true, message: "Stopped" }, taskRun);
  await wait(1200);
  assert.equal(getState().tasks.at(-2)!.status, "blocked");
  assert.match(getState().tasks.at(-2)!.blocker ?? "", /^Stopped by you/);
  assert.equal(getState().tasks.at(-1)!.status, "todo", "a task for later is left alone");
  assert.equal(runs.length, count, "a stopped task isn't picked up again");
  assert.equal(last(), null);

  // Retry on a reply that failed keeps the rules it ran under
  setState((s) => ({ threads: { ...s.threads, [taskRun.threadId]: { ...s.threads[taskRun.threadId]!, messages: [...s.threads[taskRun.threadId]!.messages, { id: "e1", author: "bot", at: Date.now(), runId: "old", voiceFrom: chiefRun.threadId, body: { kind: "error", text: "x" } } as never] } } }));
  retryLast(taskRun.threadId);
  await settle();
  assert.equal(run().threadId, taskRun.threadId);
  assert.equal(run().voice, "teammate");
  emit("stop");

  // natural voice: the next sentence is made while the first plays, "speaking" covers the making, and a
  // sentence that fails is said in the Chief's remembered voice
  setState((s) => ({ bots: s.bots.map((b) => (b.chief ? { ...b, voice: "natural:4", voiceBefore: "Microsoft Zira" } : b)) }));
  says.length = 0;
  speakingFlags.length = 0;
  const stopsBefore = naturalStops;
  emit("wake");
  hear("plan my morning");
  await settle();
  assert.ok(naturalStops > stopsBefore, "a new request drops sentences made ahead for the last reply, even between sentences");
  event("text", { delta: "First a call. Then lunch. Then" });
  await settle();
  assert.deepEqual(says.map((x) => x.text), ["First a call.", "Then lunch."], "the next sentence is made ahead");
  assert.equal(says[0].sid, 3, "Natural voice 4");
  assert.equal(speakingFlags.at(-1), true, "speaking while the first sentence is still being made");
  says[0].resolve({ samples: new Float32Array(10), sampleRate: 44100 });
  await settle();
  assert.equal(sources.length, 1, "the first sentence plays");
  assert.equal(speakingFlags.at(-1), true);
  says[1].reject(new Error("bad piece"));
  sources[0].end();
  await settle();
  assert.equal(spoken.at(-1), "Then lunch.", "the failed sentence is still said");
  const nowPlaying = (): typeof playing => playing;
  assert.equal(nowPlaying()?.voice?.name, "Microsoft Zira", "in the remembered voice");
  emit("stop");
  await settle();
  const idleStops = naturalStops;
  emit("stop");
  assert.ok(naturalStops > idleStops, "Stop between sentences drops what was made ahead too");
  setState((s) => ({ bots: s.bots.map((b) => (b.chief ? { ...b, voice: undefined, voiceBefore: undefined } : b)) }));

  // a page loaded after the engine went push-only (no status change comes): still no reply window
  off();
  statusPhase = "push-only";
  const off2 = answerVoice();
  await settle();
  repeatBack = "strict";
  emit("push");
  hearPushed("book the window seat");
  await settle();
  assert.notEqual(spoken.at(-1), "Shall I do that?", "Strict doesn't repeat a request back");
  const lateUps = followUps;
  finish();
  await settle();
  assert.equal(followUps, lateUps, "a reply window would hear nothing");
  emit("stop");
  await settle();
  repeatBack = "relaxed";
  statusPhase = "listening";

  /* ---- head start: a held run starts at a pause, out of sight; the same words commit it, anything else drops it ---- */
  const { reattachRuns } = await import("./actions");
  emit("status", { phase: "listening" });
  event("error", { aborted: true, message: "Stopped" }); // the request stopped just above
  await wait(1100);
  const voiceId = run().threadId;
  const chiefBot = run().botId;
  const vt = () => getState().threads[voiceId]!;
  assert.ok(!getState().running[voiceId], "nothing runs on the voice thread");
  let pseq = 0;
  const partial = (text: string) => emit("partial", { text, seq: ++pseq });
  const mark = () => ({ runs: runs.length, msgs: vt().messages.length, said: spoken.length, usage: getState().usage.length });
  const textOf = (m: { body: { kind: string; text?: string } }) => (m.body.kind === "text" ? (m.body.text ?? "") : "");

  // partial "open my calendar." → one held run, nothing in the thread, nothing said, not running
  let b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  assert.equal(runs.length, b.runs + 1, "one held run");
  const held1 = run();
  assert.equal(held1.held, true, "started held");
  assert.equal(held1.threadId, voiceId);
  assert.match(JSON.stringify(held1.turns?.at(-1)), /open my calendar/, "the held words are the request");
  assert.equal(vt().messages.length, b.msgs, "the voice thread is unchanged");
  assert.ok(!getState().running[voiceId], "a held run isn't shown as running");
  assert.equal(spoken.length, b.said, "nothing spoken");
  // heard "open my calendar, thanks" → released, both messages now in the thread, no second run
  hear("open my calendar, thanks");
  await settle();
  assert.deepEqual(released, [held1.runId], "the held run is let go");
  assert.equal(runs.length, b.runs + 1, "sendVoiceMessage not used: one run in all");
  const added = vt().messages.slice(b.msgs);
  assert.deepEqual(added.map((m) => m.author), ["user", "bot"]);
  assert.equal(textOf(added[0]!), "open my calendar, thanks", "the user's final words");
  assert.equal(added[0]!.voiceTurn?.stage, "act");
  assert.equal(added[1]!.id, held1.messageId);
  assert.ok(getState().running[voiceId], "running once committed");
  assert.ok(audits.some((a) => a.startsWith("Voice request: open my calendar, thanks")), "audited like any request");
  done("Your calendar is open.", held1);
  await settle();
  assert.deepEqual(spoken.slice(b.said), ["Your calendar is open."]);
  finish();
  await settle();
  const t1 = timings.at(-1)!;
  assert.equal(t1.headStart, "commit");
  assert.ok(typeof t1.headLeadMs === "number" && t1.headLeadMs >= 0, "how long before the text it started");
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // finished while held → nothing said before heard; the reply is said once after the commit
  b = mark();
  emit("wake");
  partial("what's on my calendar today?");
  await settle();
  const held2 = run();
  assert.equal(held2.held, true);
  done("Two meetings.", held2);
  await settle();
  assert.equal(spoken.length, b.said, "a held reply isn't said before the finish");
  assert.equal(vt().messages.length, b.msgs, "nor shown");
  assert.equal(getState().usage.length, b.usage, "nor counted yet");
  hear("what's on my calendar today");
  await settle();
  assert.deepEqual(spoken.slice(b.said), ["Two meetings."]);
  finish();
  await settle();
  assert.deepEqual(spoken.slice(b.said), ["Two meetings."], "said once");
  const reply2 = vt().messages.at(-1)!;
  assert.equal(reply2.id, held2.messageId);
  assert.equal(reply2.runDone, true);
  assert.equal(textOf(reply2), "Two meetings.");
  assert.equal(getState().usage.length, b.usage + 1, "counted once, on commit");
  assert.ok(!getState().running[voiceId]);
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // heard "open my calendar and move the 3pm" → the held run is cancelled without a trace, and a new run gets the full words
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held3 = run();
  assert.equal(held3.held, true);
  event("text", { delta: "Opening" }, held3);
  event("tool", { activity: { id: "h3", name: "computer_read", detail: "Calendar", status: "running" } }, held3);
  hear("open my calendar and move the 3pm");
  await settle();
  await settle();
  assert.ok(cancelled.includes(held3.runId), "the held run is cancelled");
  assert.equal(runs.length, b.runs + 2, "a new run");
  const fresh3 = run();
  assert.equal(fresh3.held, undefined, "a normal run");
  assert.match(JSON.stringify(fresh3.turns?.at(-1)), /move the 3pm/);
  const after3 = vt().messages.slice(b.msgs);
  assert.deepEqual(after3.map((m) => m.author), ["user", "bot"], "only the new request and its reply");
  assert.equal(textOf(after3[0]!), "open my calendar and move the 3pm");
  assert.ok(!vt().messages.some((m) => m.id === held3.messageId), "no trace of the held reply");
  assert.ok(!after3.some((m) => /Stopped/.test(textOf(m))), "no Stopped.");
  assert.equal(getState().usage.length, b.usage, "a dropped run isn't counted");
  assert.deepEqual(released, [held1.runId, held2.runId], "nothing released");
  done("Moved it to 4pm.", fresh3);
  await settle();
  finish();
  await settle();
  assert.equal(timings.at(-1)!.headStart, "drop");
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // the cloud's words differ from this PC's → dropped, and a normal run
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held4 = run();
  done("Here it is.", held4); // finished while held, then dropped: still nothing of it anywhere
  await settle();
  hear("Open my calendar now.");
  await settle();
  await settle();
  assert.ok(cancelled.includes(held4.runId));
  assert.equal(getState().usage.length, b.usage + 1, "a dropped run that had finished still used tokens: one record");
  assert.ok(!vt().messages.some((m) => m.id === held4.messageId || /Here it is/.test(textOf(m))), "nor shown");
  assert.ok(!spoken.slice(b.said).includes("Here it is."), "nor said");
  assert.equal(runs.length, b.runs + 2);
  assert.equal(run().held, undefined);
  assert.equal(textOf(vt().messages[b.msgs]!), "Open my calendar now.");
  done("Open.");
  await settle();
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // a host slow to end the dropped run: the new run goes after 5 s, and the old one's end changes nothing of it
  abortDelay = 7000;
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const slow = run();
  hear("open my mail instead");
  await wait(6000);
  assert.equal(runs.length, b.runs + 2, "the new run didn't wait for ever");
  const next = run();
  assert.equal(next.held, undefined);
  await wait(1300); // the old run's "Stopped" arrives
  assert.ok(getState().running[voiceId], "the new run is still running");
  assert.equal(vt().messages.at(-1)!.id, next.messageId, "and nothing of the old one shows");
  assert.ok(cancelled.includes(slow.runId));
  abortDelay = 5;
  done("Mail is open.", next);
  await settle();
  finish();
  await settle();
  emit("missed", { followUp: true, at: Date.now() });
  await settle();

  // missed after a held start → dropped, thread unchanged
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held5 = run();
  assert.equal(held5.held, true);
  emit("missed", { followUp: false, at: Date.now() });
  await settle();
  assert.ok(cancelled.includes(held5.runId), "dropped");
  await wait(2100);
  finish(); // "Sorry, I didn't catch that."
  await settle();
  assert.equal(vt().messages.length, b.msgs, "thread unchanged");
  assert.equal(runs.length, b.runs + 1);

  // not the owner's voice after a held start → dropped
  hasPrint = true;
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held6 = run();
  assert.equal(held6.held, true);
  emit("heard", { text: "open my calendar", seconds: 2, followUp: false, at: Date.now(), voice: "no-match", score: 0.1, endedMs: 400, wakeConfirmed: true });
  await settle();
  assert.ok(cancelled.includes(held6.runId), "dropped");
  assert.match(spoken.at(-1) ?? "", /^Sorry, I only take requests/);
  finish();
  await settle();
  assert.equal(vt().messages.length, b.msgs, "thread unchanged");
  assert.deepEqual(released, [held1.runId, held2.runId]);
  hasPrint = false;

  // "stop" (Esc twice) after a held start → dropped
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held7 = run();
  assert.equal(held7.held, true);
  emit("stop");
  await settle();
  assert.ok(cancelled.includes(held7.runId), "dropped by a stop");
  await wait(1100);

  // the Chief goes away mid-sentence → the held run is dropped (on its own thread), and the host is told
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held8 = run();
  assert.equal(held8.held, true);
  setState((s) => ({ bots: s.bots.map((b2) => (b2.id === chiefBot ? { ...b2, chief: false } : b2)) }));
  emit("heard", { text: "open my calendar", seconds: 2, followUp: false, at: Date.now(), voice: "match", score: 0.9, endedMs: 400, wakeConfirmed: true });
  await settle();
  assert.ok(cancelled.includes(held8.runId), "dropped though no Chief is left to find the thread by");
  setState((s) => ({ bots: s.bots.map((b2) => (b2.id === chiefBot ? { ...b2, chief: true } : b2)) }));
  finish();
  await settle();
  assert.equal(vt().messages.length, b.msgs, "thread unchanged");
  await wait(1100);

  // cloud recognition → a partial starts nothing
  recognition = "cloud";
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  assert.equal(runs.length, b.runs, "no held start with cloud recognition");
  emit("missed", { followUp: false, at: Date.now() });
  await wait(2100);
  finish();
  await settle();
  recognition = "local";

  // a dropped run's late text: no avatar change, no message anywhere
  abortDelay = 3000;
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const held9 = run();
  emit("missed", { followUp: false, at: Date.now() });
  await settle();
  assert.ok(cancelled.includes(held9.runId));
  const avatarBefore = getState().avatar[chiefBot];
  event("text", { delta: "Late words" }, held9);
  event("tool", { activity: { id: "h9", name: "computer_read", detail: "Calendar", status: "running" } }, held9);
  await wait(100);
  assert.equal(getState().avatar[chiefBot], avatarBefore, "the avatar doesn't go to working");
  assert.notEqual(getState().avatar[chiefBot], "working");
  assert.ok(!Object.values(getState().threads).some((t) => t.messages.some((m) => /Late words/.test(textOf(m)) || m.id === held9.messageId)), "no message anywhere");
  await wait(3300);
  abortDelay = 5;
  finish();
  await settle();
  assert.equal(vt().messages.length, b.msgs);

  // a busy Chief → a partial starts nothing
  emit("wake");
  hear("plan my day");
  await settle();
  const planning = run();
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  assert.equal(runs.length, b.runs, "nothing held while the Chief works");
  emit("stop");
  event("error", { aborted: true, message: "Stopped" }, planning);
  await wait(1100);

  // a third different partial → no third held start (two per request)
  b = mark();
  emit("wake");
  partial("open my calendar.");
  await settle();
  const first = run();
  partial("open my calendar and the mail.");
  await settle();
  assert.ok(cancelled.includes(first.runId), "the first is dropped");
  const second = run();
  assert.equal(runs.length, b.runs + 2, "a second start");
  assert.equal(second.held, true);
  partial("open my calendar and the mail and my notes.");
  await settle();
  assert.equal(runs.length, b.runs + 2, "no third start");
  assert.ok(cancelled.includes(second.runId), "the second is dropped too");
  emit("missed", { followUp: false, at: Date.now() });
  await wait(2100);
  finish();
  await settle();
  assert.equal(vt().messages.length, b.msgs);

  // after a reload, a held run the host still has is cancelled, never shown
  b = mark();
  attachSnaps = [{ runId: "held-snap", threadId: voiceId, botId: chiefBot, messageId: "m-held-snap", meta: { held: true, depth: 0, connectionId: "c", modelId: "m" }, status: "running", seq: 2, text: "Looking", tools: [], approvals: [], startedAt: Date.now() }];
  await reattachRuns();
  attachSnaps = [];
  assert.ok(cancelled.includes("held-snap"), "cancelled");
  assert.ok(acks.includes("held-snap"), "acked");
  assert.equal(vt().messages.length, b.msgs, "nothing appended");
  assert.ok(!getState().running[voiceId]);

  // the page goes away: so does the pill
  off2();
  assert.equal(last(), null);
  console.log("voiceBridge checks passed");
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
