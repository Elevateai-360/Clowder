/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { DEFAULT_TIMES, FRAME, Pipeline, hasWake, stripWake, type PipelineEvent, type PipelineTimes } from "./pipeline";

/** Most checks are about the full wait, whatever the text sounds like. */
const FULL_WAIT: PipelineTimes = { ...DEFAULT_TIMES, earlyMs: null };

function make(say?: (a: Float32Array) => string, speaker?: { embed(a: Float32Array): Float32Array }, times: PipelineTimes = FULL_WAIT) {
  let clock = 1_000_000;
  const segs: Float32Array[] = [];
  let speaking = false;
  const spotter = { accept: (f: Float32Array) => f[0] === 9, reset: () => {} };
  const vad = {
    accept: () => {
      const s = segs.shift();
      return s ? [s] : [];
    },
    speaking: () => speaking,
    reset: () => {},
  };
  const transcriber = { transcribe: say ?? ((a: Float32Array) => "Hey Chief, " + a.length / FRAME) };
  const p = new Pipeline({ spotter, vad, transcriber, ...(speaker ? { speaker } : {}) }, () => clock, times);
  const events: PipelineEvent[] = [];
  const frame = (first = 0) => {
    const f = new Float32Array(FRAME);
    f[0] = first;
    return f;
  };
  /** advance the clock one frame (100 ms) and push it */
  const step = (opts: { wake?: boolean; seg?: number; speaking?: boolean } = {}) => {
    clock += 100;
    if (opts.seg) segs.push(new Float32Array(opts.seg * FRAME));
    if (opts.speaking !== undefined) speaking = opts.speaking;
    events.push(...p.push(frame(opts.wake ? 9 : 0)));
  };
  const quiet = (n: number) => {
    for (let i = 0; i < n; i++) step();
  };
  return { p, events, step, quiet, advance: (ms: number) => (clock += ms), frame, push: (f: Float32Array) => events.push(...p.push(f)) };
}

// a segment arrives 0.6 s after its speech ended, so 0.9 s more makes the 1.5 s
// wake, one 3 s segment, 1.5 s quiet -> wake then heard
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(8);
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.quiet(1);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "heard", text: "30", seconds: 3, followUp: false, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true }]);
}

// cloud recognition on: heard carries the request audio, exactly what was transcribed
{
  let transcribed: Float32Array | null = null;
  const t = make((a) => {
    transcribed = a;
    return "Hey Chief, open Notepad";
  });
  t.p.setSendAudio(true);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(8);
  t.step({ seg: 10 });
  t.quiet(9);
  const heard = t.events.find((e) => e.kind === "heard") as Extract<PipelineEvent, { kind: "heard" }>;
  assert.ok(heard.audio, "audio attached");
  assert.equal(heard.audio!.length, 30 * FRAME);
  assert.deepEqual(heard.audio, transcribed, "the same audio the PC transcribed");
  t.p.setSendAudio(false);
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(9);
  const second = t.events.filter((e) => e.kind === "heard")[1] as Extract<PipelineEvent, { kind: "heard" }>;
  assert.equal(second.audio, undefined, "off again: no audio");
}

// two segments 1 s apart -> one heard, both joined
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(8);
  t.step({ seg: 10 });
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.quiet(9);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "heard", text: "30", seconds: 3, followUp: false, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true }]);
}

// 1.4 s of quiet is not enough
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(8);
  assert.equal(t.events.filter((e) => e.kind === "heard").length, 0);
  t.quiet(1);
  assert.equal(t.events.filter((e) => e.kind === "heard").length, 1);
}

// continuous speech: heard at the 20 s cap even while speaking
{
  const t = make();
  t.step({ wake: true, speaking: true });
  for (let i = 0; i < 199; i++) t.step({ seg: 5 });
  assert.equal(t.events.filter((e) => e.kind === "heard").length, 0);
  t.step({ seg: 5 });
  const heard = t.events.filter((e) => e.kind === "heard");
  assert.equal(heard.length, 1);
  assert.equal((heard[0] as { followUp: boolean }).followUp, false);
}

// wake then 8 s without speech -> nothing
{
  const t = make();
  t.step({ wake: true });
  t.quiet(79);
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.quiet(1);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "nothing", followUp: false }]);
}

// echo guard: ignored while speaking and for 300 ms after
{
  const t = make();
  t.p.setSpeaking(true);
  t.step({ wake: true });
  assert.deepEqual(t.events, []);
  t.p.setSpeaking(false);
  t.quiet(2);
  t.step({ wake: true });
  assert.deepEqual(t.events, []);
  t.step({ wake: true });
  assert.deepEqual(t.events, [{ kind: "wake" }]);
}

// follow-up window: heard without a wake event
{
  const t = make();
  t.p.openFollowUp();
  t.step({ seg: 20 });
  t.quiet(9);
  assert.deepEqual(t.events, [{ kind: "heard", text: "20", seconds: 2, followUp: true, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true }]);
}

// follow-up window: nothing after 8 s
{
  const t = make();
  t.p.openFollowUp();
  t.quiet(79);
  assert.deepEqual(t.events, []);
  t.quiet(1);
  assert.deepEqual(t.events, [{ kind: "nothing", followUp: true }]);
}

// segments that ended before the wake are not part of the request
{
  const t = make();
  t.step({ seg: 50 });
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(9);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "heard", text: "20", seconds: 2, followUp: false, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true }]);
}

// state resets: two requests in a row
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(9);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(9);
  assert.deepEqual(t.events, [
    { kind: "wake" },
    { kind: "heard", text: "10", seconds: 1, followUp: false, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true },
    { kind: "wake" },
    { kind: "heard", text: "20", seconds: 2, followUp: false, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true },
  ]);
}

// state resets: nothing, then a working request
{
  const t = make();
  t.step({ wake: true });
  t.quiet(80);
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(9);
  assert.deepEqual(t.events, [
    { kind: "wake" },
    { kind: "nothing", followUp: false },
    { kind: "wake" },
    { kind: "heard", text: "10", seconds: 1, followUp: false, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true },
  ]);
}

// "Hey Chief." alone transcribes to nothing after the wake words -> nothing (after 8 s), not an empty heard
{
  const t = make(() => "Hey Chief.");
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(74);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "nothing", followUp: false, heard: "Hey Chief." }]);
}
{
  const t = make(() => "Hey Chief.");
  t.p.openFollowUp();
  t.step({ seg: 10 });
  t.quiet(74);
  assert.deepEqual(t.events, [{ kind: "nothing", followUp: true }]);
}

// review #1: Clowder starting to speak while a follow-up window is collecting drops that collection,
// so its own voice can never come back as the user's answer
{
  const t = make();
  t.p.openFollowUp();
  t.step({ seg: 10 }); // the window is collecting speech...
  t.p.setSpeaking(true); // ...when a hand-off result starts being read aloud
  t.step({ seg: 20 });
  t.quiet(20);
  t.p.setSpeaking(false);
  t.quiet(20);
  assert.deepEqual(t.events, []);
}

// voice check: a request is scored against the voiceprint; none, or deleted: unknown
{
  const owner = { embed: () => Float32Array.from([1, 0]) };
  const t = make(undefined, owner);
  t.p.setVoiceprint(Float32Array.from([1, 0]));
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(9);
  const heard = t.events.find((e) => e.kind === "heard");
  assert.ok(heard && heard.kind === "heard" && heard.voice === "match" && Math.abs((heard.score ?? 0) - 1) < 1e-6);
  t.events.length = 0;
  t.p.setVoiceprint(null);
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(9);
  const after = t.events.find((e) => e.kind === "heard");
  assert.ok(after && after.kind === "heard" && after.voice === "unknown" && after.score === null, "deleted: unknown at once");
}
// a guest's request scores low
{
  const t = make(undefined, { embed: () => Float32Array.from([0, 1]) });
  t.p.setVoiceprint(Float32Array.from([1, 0]));
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(9);
  const heard = t.events.find((e) => e.kind === "heard");
  assert.ok(heard && heard.kind === "heard" && heard.voice === "no-match");
}
// too short to judge: unknown even with a voiceprint
{
  const t = make(undefined, { embed: () => Float32Array.from([1, 0]) });
  t.p.setVoiceprint(Float32Array.from([1, 0]));
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(9);
  const heard = t.events.find((e) => e.kind === "heard");
  assert.ok(heard && heard.kind === "heard" && heard.voice === "unknown");
}
// enrolling: "Hey Chief" in the sentences never wakes it; 13 s of speech makes a voiceprint
{
  const t = make(undefined, { embed: () => Float32Array.from([0.6, 0.8]) });
  t.p.startEnroll();
  t.step({ wake: true, seg: 70 });
  t.step({ wake: true, seg: 60 });
  t.quiet(5);
  assert.deepEqual(t.events, [], "no wake while enrolling");
  const r = t.p.stopEnroll();
  assert.equal(r.kind, "enrolled");
  assert.ok(r.kind === "enrolled" && r.seconds === 13 && r.vector.length === 2);
  t.step({ wake: true });
  assert.deepEqual(t.events, [{ kind: "wake" }], "wakes again after enrolling");
}
// enrolling with too little speech fails with the message
{
  const t = make(undefined, { embed: () => Float32Array.from([1, 0]) });
  t.p.startEnroll();
  t.step({ seg: 50 });
  const r = t.p.stopEnroll();
  assert.deepEqual(r, { kind: "enroll-failed", message: "Only 5 s of speech heard. Move closer or speak up, and try again." });
}
// enrolling ends by itself after 40 s
{
  const t = make(undefined, { embed: () => Float32Array.from([1, 0]) });
  t.p.startEnroll();
  t.step({ seg: 150 });
  t.quiet(398);
  assert.equal(t.events.length, 0);
  t.quiet(1);
  assert.equal(t.events.length, 1);
  assert.equal(t.events[0]?.kind, "enrolled");
}

// enrolling while the Chief talks (a card read aloud): its voice never goes into the voiceprint (final review I3)
{
  const t = make(undefined, { embed: () => Float32Array.from([1, 0]) });
  t.p.startEnroll();
  t.p.setSpeaking(true);
  t.step({ seg: 130 });
  t.p.setSpeaking(false);
  t.step({ seg: 20 }); // inside the 300 ms echo tail
  t.quiet(5);
  t.step({ seg: 50 });
  const r = t.p.stopEnroll();
  assert.deepEqual(r, { kind: "enroll-failed", message: "Only 5 s of speech heard. Move closer or speak up, and try again." });
}

// stripWake
assert.equal(stripWake("Hey, Chief. Read it"), "Read it");
assert.equal(stripWake("Hey, chef, draft it"), "draft it");
assert.equal(stripWake("Hey Chief, draft an email"), "draft an email");
assert.equal(stripWake("Um hey chief, I want"), "I want");
assert.equal(stripWake("Hey chef. Read it"), "Read it");
assert.equal(stripWake("Hey Chief."), "");
assert.equal(stripWake("read my email"), "read my email");
assert.equal(stripWake("Egmen, I'll Egman. Uh hey uh Chief, what is the time?"), "what is the time?");
assert.equal(stripWake("hey um chef, uh, open the browser"), "open the browser");
assert.equal(stripWake("They chiefly said hey"), "They chiefly said hey");

console.log("pipeline checks passed");

/* ---- the end of a request (2026-12-17 voice feel) ---- */

const EARLY: PipelineTimes = { ...DEFAULT_TIMES, earlyMs: 700 };
const heardIn = (events: PipelineEvent[]) => events.filter((e) => e.kind === "heard") as Extract<PipelineEvent, { kind: "heard" }>[];

// a finished sentence ends after 0.7 s of quiet
{
  const t = make(() => "Hey Chief, what time is it?", undefined, EARLY);
  t.step({ wake: true });
  t.step({ seg: 20 });
  assert.equal(heardIn(t.events).length, 0);
  t.quiet(1);
  assert.equal(heardIn(t.events)[0]?.text, "what time is it?");
  assert.equal(heardIn(t.events)[0]?.endedMs, 700);
}

// an unfinished one waits for 1.5 s, and is transcribed only once
{
  let calls = 0;
  const t = make(() => (calls++, "Hey Chief, email Sam and"), undefined, EARLY);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(8);
  assert.equal(heardIn(t.events).length, 0);
  t.quiet(1);
  assert.equal(heardIn(t.events)[0]?.text, "email Sam and");
  assert.equal(calls, 1);
}

// the user carries on after a pause: the early text is dropped and everything is heard
{
  const t = make((a) => (a.length === 20 * FRAME ? "Hey Chief, email Sam and" : "Hey Chief, email Sam and tell him I'm late."), undefined, EARLY);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(3);
  t.step({ speaking: true });
  t.quiet(20);
  t.step({ speaking: false, seg: 10 });
  t.quiet(1);
  assert.deepEqual(heardIn(t.events).map((e) => e.text), ["email Sam and tell him I'm late."]);
}

// "Hey Chief." on its own isn't a finished request: keep waiting for the rest
{
  const t = make((a) => (a.length === 10 * FRAME ? "Hey Chief." : "Hey Chief. Open my calendar."), undefined, EARLY);
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(5);
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.step({ seg: 15 });
  t.quiet(1);
  assert.equal(heardIn(t.events)[0]?.text, "Open my calendar.");
}

// a slow transcription doesn't use up the next window: durations are counted in audio, not on the clock
{
  const t = make(() => (t.advance(5000), "Hey Chief, hi"));
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(9);
  assert.equal(heardIn(t.events)[0]?.endedMs, 6500); // the wait the user feels
  t.p.openFollowUp();
  t.advance(30_000);
  t.quiet(79);
  assert.equal(t.events.at(-1)?.kind, "heard");
  t.quiet(1);
  assert.deepEqual(t.events.at(-1), { kind: "nothing", followUp: true });
}

// was "Hey Chief" really said?
assert.equal(hasWake("Hey Chief, hi"), true);
assert.equal(hasWake("so hey, um, chef what's up"), true);
assert.equal(hasWake("the news at ten"), false);
assert.equal(hasWake("hey there chef"), false);
{
  const t = make(() => "The news at ten.");
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(9);
  assert.equal(heardIn(t.events)[0]?.wakeConfirmed, false);
  t.p.openFollowUp(); // a reply window needs no wake word
  t.step({ seg: 20 });
  t.quiet(9);
  assert.equal(heardIn(t.events)[1]?.wakeConfirmed, true);
}
// cut off at 20 s: half a request, so not confirmed
{
  const t = make();
  t.step({ wake: true, speaking: true });
  for (let i = 0; i < 200; i++) t.step({ seg: 5 });
  assert.equal(heardIn(t.events)[0]?.wakeConfirmed, false);
}
console.log("pipeline end-of-speech checks passed");

/* ---- tuned on 20 real recordings, 2026-12-17: 700 ms cut off 4 of them, 900 ms 3, 1100 ms none ---- */
assert.equal(DEFAULT_TIMES.earlyMs, 1100);
assert.equal(hasWake("Hay Chief, message Sam"), true); // heard in one of them
assert.equal(stripWake("Hay Chief, message Sam"), "message Sam");
assert.equal(hasWake("Hey Chaif, can you tell me a joke?"), true); // heard on 18 Dec, and sent on as part of the request
assert.equal(stripWake("Hey Chaif, can you tell me a joke?"), "can you tell me a joke?");
assert.equal(hasWake("a chai for me"), false);
assert.equal(hasWake("hey, chai for two"), false);
assert.equal(hasWake("His stop."), false); // also heard, but "his" starts ordinary sentences
{
  const t = make(() => "Hey Chief, what time is it?", undefined, DEFAULT_TIMES);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(4);
  assert.equal(heardIn(t.events).length, 0);
  t.quiet(1);
  assert.equal(heardIn(t.events)[0]?.endedMs, 1100);
}
console.log("pipeline tuned-wait checks passed");

/* ---- "Hey Chief" … a breath (or waiting for the chime) … the request ---- */
for (const times of [DEFAULT_TIMES, FULL_WAIT]) {
  const t = make((a) => (a.length === 7 * FRAME ? "Hey Chief." : "Hey Chief. Open my calendar."), undefined, times);
  t.step({ wake: true });
  t.step({ seg: 7 });
  t.quiet(40); // over 4 s of silence
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.step({ seg: 20 });
  t.quiet(9);
  assert.equal(heardIn(t.events)[0]?.text, "Open my calendar.");
  assert.equal(heardIn(t.events)[0]?.wakeConfirmed, true);
}
// nothing follows: it gives up 8 s after the wake phrase, and transcribes it only once
{
  let calls = 0;
  const t = make(() => (calls++, "Hey Chief."), undefined, DEFAULT_TIMES);
  t.step({ wake: true });
  t.step({ seg: 7 });
  t.quiet(73);
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.quiet(1);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "nothing", followUp: false, heard: "Hey Chief." }]);
  assert.equal(calls, 1);
}
// a cough in the reply window still ends it as before
{
  const t = make(() => "", undefined, DEFAULT_TIMES);
  t.p.openFollowUp();
  t.step({ seg: 5 });
  t.quiet(9);
  assert.deepEqual(t.events, [{ kind: "nothing", followUp: true }]);
}
// said twice, because the first try seemed lost
assert.equal(stripWake("Hey Chief. Hey Chief, what time is it?"), "what time is it?");

/* ---- from the live test on 17 Dec ---- */
// "can you tell me" and a pause: wait 3 s for the rest, then send what there is
for (const followUp of [false, true]) {
  const say = (a: Float32Array) => (a.length === 10 * FRAME ? "Can you tell me?" : "Can you tell me which is better, chocolate or vanilla?");
  const open = (t: ReturnType<typeof make>) => (followUp ? t.p.openFollowUp() : t.step({ wake: true }));
  const heard = (t: ReturnType<typeof make>) => t.events.filter((e) => e.kind === "heard").map((e) => (e as { text: string }).text);
  let t = make(say, undefined, DEFAULT_TIMES);
  open(t);
  t.step({ seg: 10 });
  t.quiet(15); // 2.1 s since the words ended
  assert.deepEqual(heard(t), []);
  t.step({ seg: 12 });
  t.quiet(10);
  assert.deepEqual(heard(t), ["Can you tell me which is better, chocolate or vanilla?"]);
  t = make(say, undefined, DEFAULT_TIMES);
  open(t);
  t.step({ seg: 10 });
  t.quiet(23);
  assert.deepEqual(heard(t), []);
  t.quiet(1);
  assert.deepEqual(heard(t), ["Can you tell me?"]);
}

// "Hi Chief" counts too, but only where a request starts
assert.equal(stripWake("Hi Chief, what time is it?"), "what time is it?");
assert.equal(stripWake("Hi, Chief."), "");
assert.equal(hasWake("Hi Chief."), true);
assert.equal(stripWake("Write hi chief in my notes."), "Write hi chief in my notes.");
assert.equal(hasWake("Say hi, chief."), false);

// calling it again in a reply window isn't a request to judge: keep listening for the request
for (const call of ["Hi Chief.", "Hey Chief."]) {
  const t = make((a) => (a.length === 7 * FRAME ? call : `${call} Open my calendar.`), undefined, DEFAULT_TIMES);
  t.p.openFollowUp();
  t.step({ seg: 7 });
  t.quiet(25);
  assert.equal(t.events.length, 0);
  t.step({ seg: 12 });
  t.quiet(10);
  assert.deepEqual(t.events.map((e) => [e.kind, (e as { text?: string }).text]), [["heard", "Open my calendar."]]);
}
console.log("pipeline pause-after-wake checks passed");

// stopped while listening to a request: dropped without a word, and the next wake works
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.p.cancel();
  t.quiet(100);
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(9);
  assert.equal(heardIn(t.events)[0]?.text, "20");
}
console.log("pipeline cancel checks passed");

/* ---- push-to-talk: a key press starts a request without the wake word ---- */
type Heard = Extract<PipelineEvent, { kind: "heard" }>;
const pushHeard = (evs: PipelineEvent[]) => evs.filter((e): e is Heard => e.kind === "heard");
// "Hey Chief" off: the spotter is never asked
{
  const t = make();
  t.p.setWakeWord(false);
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(30);
  assert.deepEqual(t.events, [], "no wake with the wake word off");
  t.p.setWakeWord(true);
  t.step({ wake: true });
  assert.deepEqual(t.events, [{ kind: "wake" }]);
}
// a hold: silence doesn't end it; the release does, after the tail
{
  const t = make(() => "open notepad");
  t.p.startPush();
  t.step();
  assert.deepEqual(t.events, [{ kind: "push-listening" }], "the first frame says audio is really arriving");
  t.step({ seg: 10 });
  t.quiet(20); // 2 s of silence while still held
  assert.equal(pushHeard(t.events).length, 0, "silence doesn't end a hold");
  t.p.endPush(true);
  t.step(); // 100 ms: the tail isn't over
  assert.equal(pushHeard(t.events).length, 0);
  t.step(); // 200 ms ≥ 150 ms
  const h = pushHeard(t.events)[0]!;
  assert.equal(h.text, "open notepad");
  assert.equal(h.pushed, true);
  assert.equal(h.followUp, false);
  assert.equal(h.wakeConfirmed, true, "a press needs no wake phrase");
  assert.equal(t.events.filter((e) => e.kind === "push-listening").length, 1, "said once");
}
// a tap: released at once, the request ends by the normal quiet rule
{
  const t = make(() => "what time is it");
  t.p.startPush();
  t.p.endPush(false);
  t.step({ seg: 10 });
  t.quiet(9);
  const h = pushHeard(t.events)[0]!;
  assert.equal(h.text, "what time is it");
  assert.equal(h.pushed, true);
}
// released with nothing said: nothing, marked as a press
{
  const t = make(() => "");
  t.p.startPush();
  t.quiet(3);
  t.p.endPush(true);
  t.quiet(2);
  const n = t.events.find((e) => e.kind === "nothing");
  assert.deepEqual(n, { kind: "nothing", followUp: false, pushed: true });
}
// a hold past the time limit ends there, cut
{
  const t = make(() => "keep talking");
  t.p.startPush();
  for (let i = 0; i < 210; i++) t.step({ seg: 1, speaking: true });
  const h = pushHeard(t.events)[0]!;
  assert.equal(h.pushed, true);
  assert.equal(h.wakeConfirmed, false, "cut at the limit");
}
// speech starting during a press (a line that was already on its way) doesn't drop it: the press is still heard
{
  const t = make(() => "make it eight");
  t.p.startPush();
  t.step({ seg: 5 });
  t.p.setSpeaking(true);
  t.step({ seg: 5 });
  t.p.endPush(true);
  t.quiet(5);
  const h = pushHeard(t.events);
  assert.equal(h.length, 1, "still heard");
  assert.equal(h[0]!.text, "make it eight");
  assert.equal(h[0]!.pushed, true);
}
// a wake request is still dropped when speech starts (unchanged)
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.p.setSpeaking(true);
  t.quiet(12);
  assert.equal(pushHeard(t.events).length, 0);
}
// endPush without a press is ignored, and a "Hey Chief" request isn't ended by it
{
  const t = make();
  t.p.endPush(true);
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.p.endPush(true);
  t.quiet(9);
  assert.equal(pushHeard(t.events)[0]?.pushed, undefined, "a wake request isn't a press");
  assert.equal(pushHeard(t.events).length, 1);
}
console.log("pipeline push checks passed");

// ---- talking over the Chief ----
const heardOf = (events: PipelineEvent[]) => events.filter((e): e is Extract<PipelineEvent, { kind: "heard" }> => e.kind === "heard");
// off (the default): speech while the Chief talks is ignored, as before
{
  const t = make(() => "wait, book the later one");
  t.p.setSpeaking(true, "The cheapest flight leaves at nine.");
  t.step({ seg: 10 });
  t.quiet(20);
  assert.deepEqual(t.events, []);
}
// on: the user cutting in stops the Chief and becomes a request, heard without a wake word
{
  const t = make(() => "wait, book the later one");
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "The cheapest flight leaves at nine.");
  t.step({ seg: 10 });
  assert.deepEqual(t.events, [{ kind: "barge" }]);
  t.p.setSpeaking(false); // the page stops the line
  t.quiet(9);
  const h = heardOf(t.events);
  assert.equal(h.length, 1);
  assert.equal(h[0]!.text, "wait, book the later one");
  assert.equal(h[0]!.barged, true);
  assert.equal(h[0]!.wakeConfirmed, true);
  assert.equal(h[0]!.followUp, false);
}
// the rest of the sentence after a pause is part of the same request
{
  let n = 0;
  const t = make((a) => (n++ === 0 ? "hold on" : a.length / FRAME === 5 ? "hold on" : "hold on, make it two people"));
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "Booking one seat now.");
  t.step({ seg: 5 });
  t.p.setSpeaking(false);
  t.quiet(3);
  t.step({ seg: 10 });
  t.quiet(9);
  const h = heardOf(t.events);
  assert.equal(h.length, 1);
  assert.equal(h[0]!.seconds, 1.5, "both stretches joined");
}
// the Chief's own voice coming back through the speakers isn't a cut-in
{
  const t = make(() => "the cheapest flight leaves at nine");
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "The cheapest flight leaves at nine.");
  t.step({ seg: 10 });
  t.quiet(20);
  assert.deepEqual(t.events, []);
}
// a cough or a stray word doesn't cut the Chief off
{
  const t = make(() => "uh");
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "Here is your summary.");
  t.step({ seg: 2 }); // 0.2 s: too short to bother transcribing
  t.step({ seg: 10 }); // "uh"
  t.quiet(20);
  assert.deepEqual(t.events, []);
}
// another voice (a clear voiceprint mismatch) isn't the owner cutting in
{
  const t = make(() => "wait, book the later one", { embed: () => new Float32Array([0, 1]) });
  t.p.setVoiceprint(new Float32Array([1, 0]));
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "The cheapest flight leaves at nine.");
  t.step({ seg: 20 });
  t.quiet(20);
  assert.deepEqual(t.events, []);
}
// the Chief starting another line meanwhile doesn't drop the cut-in
{
  const t = make(() => "stop");
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "Reading your inbox.");
  t.step({ seg: 5 });
  t.p.setSpeaking(true, "First email.");
  t.p.setSpeaking(false);
  t.quiet(10);
  const h = heardOf(t.events);
  assert.equal(h.length, 1);
  assert.equal(h[0]!.text, "stop");
}
// in the echo tail too, just after the Chief stopped
{
  const t = make(() => "no, the other one");
  t.p.setBargeIn(true);
  t.p.setSpeaking(true, "Opening the report.");
  t.p.setSpeaking(false);
  t.step({ seg: 10 });
  assert.deepEqual(t.events, [{ kind: "barge" }]);
}
console.log("pipeline barge checks passed");

/* ---- head start: partial transcripts at short pauses (2026-12-22) ---- */
{
  type Partial = Extract<PipelineEvent, { kind: "partial" }>;
  const partials = (evs: PipelineEvent[]) => evs.filter((e) => e.kind === "partial") as Partial[];
  const speak = (t: ReturnType<typeof make>, frames: number) => {
    for (let i = 0; i < frames; i++) t.step({ speaking: true });
  };
  /** n quiet frames; the first is where the VAD stops speaking */
  const pause = (t: ReturnType<typeof make>, n: number, seg?: number) => {
    for (let i = 0; i < n; i++) t.step({ speaking: false, ...(seg && i === 5 ? { seg } : {}) });
  };

  // speech 1.2 s, quiet 400 ms -> one partial (seq 1, wake stripped); quiet 300 ms -> none yet
  {
    const lengths: number[] = [];
    const t = make((a) => (lengths.push(a.length / FRAME), "Hey Chief, open my calendar"));
    t.p.setHeadStart(true);
    t.quiet(30); // quiet before "Hey Chief": only the last 3 quiet frames are kept with the request
    speak(t, 6); // "Hey Chi-"
    t.step({ wake: true, speaking: true }); // "-ef": the spotter fires
    speak(t, 12);
    pause(t, 3);
    assert.deepEqual(partials(t.events), [], "quiet 300 ms: no partial");
    pause(t, 1);
    assert.deepEqual(partials(t.events), [{ kind: "partial", text: "open my calendar", seq: 1 }]);
    assert.deepEqual(lengths, [26], "one decode of the raw audio: 3 quiet frames, the wake phrase, the speech and the pause");
    pause(t, 3);
    assert.equal(partials(t.events).length, 1, "once per pause");
  }

  // a second pause after only 300 ms of new speech -> no second partial; 600 ms in all -> seq 2
  {
    let n = 0;
    const t = make(() => (++n === 1 ? "Hey Chief, email Sam" : "Hey Chief, email Sam and tell him I'm late"));
    t.p.setHeadStart(true);
    t.step({ wake: true });
    speak(t, 12);
    pause(t, 4);
    speak(t, 3);
    pause(t, 5);
    assert.deepEqual(partials(t.events).map((p) => p.seq), [1], "300 ms of new speech: no second partial");
    speak(t, 3);
    pause(t, 4);
    assert.deepEqual(partials(t.events), [
      { kind: "partial", text: "email Sam", seq: 1 },
      { kind: "partial", text: "email Sam and tell him I'm late", seq: 2 },
    ]);
  }
  // 600 ms of new speech at once -> seq 2
  {
    const t = make(() => "Hey Chief, email Sam");
    t.p.setHeadStart(true);
    t.step({ wake: true });
    speak(t, 12);
    pause(t, 4);
    speak(t, 6);
    pause(t, 4);
    assert.deepEqual(partials(t.events).map((p) => p.seq), [1, 2]);
  }
  // seq starts at 1 again for the next request
  {
    const t = make(() => "Hey Chief, open my calendar");
    t.p.setHeadStart(true);
    for (let r = 0; r < 2; r++) {
      t.step({ wake: true });
      speak(t, 12);
      pause(t, 20, 12);
    }
    assert.deepEqual(partials(t.events).map((p) => p.seq), [1, 1]);
    assert.equal(heardIn(t.events).length, 2);
  }

  // headStart off (the pipeline's default, and switched off again) -> no partial
  for (const set of [undefined, false] as const) {
    const t = make(() => "Hey Chief, open my calendar");
    if (set === false) {
      t.p.setHeadStart(true);
      t.p.setHeadStart(false);
    }
    t.step({ wake: true });
    speak(t, 12);
    pause(t, 20, 12);
    assert.deepEqual(partials(t.events), [], "head start off");
    assert.equal(heardIn(t.events)[0]?.text, "open my calendar");
  }

  // no partial for a wake the words don't confirm (a TV, a conversation)
  {
    const t = make(() => "the news at ten tonight");
    t.p.setHeadStart(true);
    t.step({ wake: true });
    speak(t, 12);
    pause(t, 6);
    assert.deepEqual(partials(t.events), [], "wake not confirmed");
  }

  // a talk-over, a follow-up and a push hold -> no partial; a push tap -> partial
  {
    const t = make(() => "wait, book the later one");
    t.p.setHeadStart(true);
    t.p.setBargeIn(true);
    t.p.setSpeaking(true, "The cheapest flight leaves at nine.");
    t.step({ seg: 10 });
    assert.deepEqual(t.events, [{ kind: "barge" }]);
    t.p.setSpeaking(false);
    speak(t, 12);
    pause(t, 6);
    assert.deepEqual(partials(t.events), [], "talk-over");
  }
  {
    const t = make(() => "yes, the second one please");
    t.p.setHeadStart(true);
    t.p.openFollowUp();
    speak(t, 12);
    pause(t, 6);
    assert.deepEqual(partials(t.events), [], "follow-up");
  }
  {
    const t = make(() => "open notepad and write a list");
    t.p.setHeadStart(true);
    t.p.startPush();
    speak(t, 12);
    pause(t, 6, 12);
    assert.deepEqual(partials(t.events), [], "push held");
    t.p.endPush(true);
    pause(t, 2);
    assert.deepEqual(partials(t.events), [], "push hold released");
    assert.equal(heardIn(t.events).length, 1);
  }
  {
    const t = make(() => "open notepad and write a list");
    t.p.setHeadStart(true);
    t.p.startPush();
    t.p.endPush(false);
    speak(t, 12);
    pause(t, 4);
    assert.deepEqual(partials(t.events), [{ kind: "partial", text: "open notepad and write a list", seq: 1 }], "push tap");
  }

  // the user stops after a partial -> heard has the partial's words, and nothing is decoded again
  for (const times of [FULL_WAIT, DEFAULT_TIMES]) {
    let calls = 0;
    const t = make(() => (++calls === 1 ? "Hey Chief, open my calendar" : "Hey Chief, open my calendar."), undefined, times);
    t.p.setHeadStart(true);
    t.step({ wake: true });
    speak(t, 12);
    pause(t, 20, 12);
    const h = heardIn(t.events);
    assert.equal(h.length, 1);
    assert.equal(h[0]!.text, partials(t.events)[0]!.text, "the same words");
    assert.equal(h[0]!.wakeConfirmed, true);
    assert.equal(calls, 1, "the transcriber isn't called again");
  }
  // speech after the partial (too little for another) -> finish decodes again
  {
    let calls = 0;
    const t = make(() => (++calls === 1 ? "Hey Chief, open my calendar" : "Hey Chief, open my calendar for Friday"));
    t.p.setHeadStart(true);
    t.step({ wake: true });
    speak(t, 12);
    pause(t, 4);
    speak(t, 3);
    pause(t, 20, 15);
    assert.equal(partials(t.events).length, 1);
    assert.equal(heardIn(t.events)[0]?.text, "open my calendar for Friday");
    assert.equal(calls, 2);
  }
  // review fix 1: chatter running into "Hi Chief" -> heard text and wakeConfirmed as with head start off
  {
    const run = (on: boolean) => {
      const t = make((a) => (a.length === 12 * FRAME ? "Hi Chief, open my calendar" : "the weather today. Hi Chief, open my calendar"));
      t.p.setHeadStart(on);
      speak(t, 10); // chatter (a TV), straight into the wake
      t.step({ wake: true, speaking: true });
      speak(t, 12);
      pause(t, 20, 12);
      return t.events;
    };
    const off = heardIn(run(false))[0]!;
    const onEvents = run(true);
    const on = heardIn(onEvents)[0]!;
    assert.equal(off.text, "open my calendar");
    assert.equal(off.wakeConfirmed, true);
    assert.deepEqual([on.text, on.wakeConfirmed], [off.text, off.wakeConfirmed], "no worse with head start on");
    assert.deepEqual(partials(onEvents), [], "no partial without the wake phrase");
  }
  // the Chief's own voice (and its echo tail) is never kept as pre-roll
  {
    const lengths: number[] = [];
    const t = make((a) => (lengths.push(a.length / FRAME), "Hey Chief, open my calendar"));
    t.p.setHeadStart(true);
    t.p.setSpeaking(true, "Here is your summary.");
    speak(t, 5);
    t.p.setSpeaking(false);
    speak(t, 3); // inside the 300 ms echo tail
    t.step({ wake: true, speaking: true });
    speak(t, 12);
    pause(t, 4);
    assert.deepEqual(lengths, [17], "the wake frame, the speech and the pause only");
  }
  // review fix 2: switching head start off drops the pre-roll; nothing from before the off is prepended later
  {
    const lengths: number[] = [];
    const t = make((a) => (lengths.push(a.length / FRAME), "Hey Chief, open my calendar"));
    t.p.setHeadStart(true);
    speak(t, 5); // kept as pre-roll
    t.p.setHeadStart(false);
    t.p.setHeadStart(true);
    t.step({ wake: true, speaking: true });
    speak(t, 12);
    pause(t, 4);
    assert.deepEqual(lengths, [17], "no frames from before the off");
  }
  // review fix 3: head start off at the start -> no raw copy, and switching it on mid-request gives no partial of half a clip
  {
    const t = make(() => "Hey Chief, open my calendar");
    t.step({ wake: true, speaking: true });
    t.p.setHeadStart(true);
    speak(t, 12);
    pause(t, 20, 12);
    assert.deepEqual(partials(t.events), []);
    assert.equal(heardIn(t.events)[0]?.text, "open my calendar");
  }
}
console.log("pipeline head-start checks passed");
