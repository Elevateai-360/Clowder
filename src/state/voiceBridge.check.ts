// Run: npx esbuild src/state/voiceBridge.check.ts --bundle --platform=node --define:import.meta.env={} --outfile=node_modules/.cache/voiceBridge.cjs && node node_modules/.cache/voiceBridge.cjs
// The real bridge, store and actions, with a fake engine, a fake voice and a fake run host.
import assert from "node:assert/strict";
import type { PillView } from "../lib/voicePill";
import { PillState } from "../host/voicePill";

type Cb = (x?: never) => void;
const engine: Record<string, Cb> = {};
const pills: (PillView | null)[] = [];
const runs: { runId: string; threadId: string; botId: string; messageId: string; voice?: string }[] = [];
const cancelled: string[] = [];
const audits: string[] = [];
let followUps = 0;
let hostEvent: (e: object) => void = () => undefined;
let repeatBack = "relaxed";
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
      cancel: (id: string) => (cancelled.push(id), Promise.resolve()),
      approve: () => Promise.resolve(),
      ack: () => Promise.resolve(),
      attach: () => Promise.resolve([]),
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
      get: () => gate.then(() => ({ settings: { strictness: "normal", repeatBack }, status: { voiceprint: false } })),
      onStatus: on("status"),
      onWake: on("wake"),
      onHeard: on("heard"),
      onMissed: on("missed"),
      onStop: on("stop"),
      speaking: (on: boolean) => void speakingFlags.push(on),
      followUp: () => {
        followUps++;
        // what openVoiceFollowUp does when the engine is off
        if (muted) setTimeout(() => emit("missed", { followUp: true, at: Date.now() }), 1);
      },
      timing: () => undefined,
      pill: (v: PillView | null) => void (pills.push(v), host.page(v)),
    },
  },
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** long enough for the bridge's own short timers */
const settle = () => wait(260);
const emit = (name: string, x?: unknown) => engine[name]!(x as never);
const hear = (text: string, followUp = false) => emit("heard", { text, seconds: 2, followUp, at: Date.now(), voice: "unknown", score: null, endedMs: 900, wakeConfirmed: true });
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
  // Strict: a stop in the repeat-back, then "yes" starts nothing
  gate = Promise.resolve();
  repeatBack = "strict";
  emit("wake");
  hear("book a table");
  await settle();
  assert.equal(kind(), "speaking");
  assert.equal(spoken.at(-1), "Shall I do that?");
  finish();
  await settle();
  emit("stop");
  await settle();
  hear("yes", true);
  await settle();
  // "yes" on its own is now a new request to repeat back; what must not happen is the booking
  assert.equal(runs.length, n, "the cancelled request must not start");
  finish();
  emit("stop");

  // Strict: stopped while the repeat-back is still being written
  await wait(1100);
  writing = new Promise((r) => (open = r));
  const lines = spoken.length;
  emit("wake");
  hear("cancel my dentist");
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

  // the page goes away: so does the pill
  off();
  assert.equal(last(), null);
  console.log("voiceBridge checks passed");
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
