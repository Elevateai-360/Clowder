/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { FRAME, Pipeline, stripWake, type PipelineEvent } from "./pipeline";

function make(say?: (a: Float32Array) => string, speaker?: { embed(a: Float32Array): Float32Array }) {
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
  const p = new Pipeline({ spotter, vad, transcriber, ...(speaker ? { speaker } : {}) }, () => clock);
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

// wake, one 3 s segment, 1.5 s quiet -> wake then heard
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(14);
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.quiet(1);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "heard", text: "30", seconds: 3, followUp: false, voice: "unknown", score: null }]);
}

// two segments 1 s apart -> one heard, both joined
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(9);
  t.step({ seg: 10 });
  assert.deepEqual(t.events, [{ kind: "wake" }]);
  t.quiet(15);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "heard", text: "30", seconds: 3, followUp: false, voice: "unknown", score: null }]);
}

// 1.4 s of quiet is not enough
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(14);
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
  t.advance(200);
  t.push(t.frame(9));
  assert.deepEqual(t.events, []);
  t.advance(101);
  t.push(t.frame(9));
  assert.deepEqual(t.events, [{ kind: "wake" }]);
}

// follow-up window: heard without a wake event
{
  const t = make();
  t.p.openFollowUp();
  t.step({ seg: 20 });
  t.quiet(15);
  assert.deepEqual(t.events, [{ kind: "heard", text: "20", seconds: 2, followUp: true, voice: "unknown", score: null }]);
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
  t.quiet(15);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "heard", text: "20", seconds: 2, followUp: false, voice: "unknown", score: null }]);
}

// state resets: two requests in a row
{
  const t = make();
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(15);
  t.step({ wake: true });
  t.step({ seg: 20 });
  t.quiet(15);
  assert.deepEqual(t.events, [
    { kind: "wake" },
    { kind: "heard", text: "10", seconds: 1, followUp: false, voice: "unknown", score: null },
    { kind: "wake" },
    { kind: "heard", text: "20", seconds: 2, followUp: false, voice: "unknown", score: null },
  ]);
}

// state resets: nothing, then a working request
{
  const t = make();
  t.step({ wake: true });
  t.quiet(80);
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(15);
  assert.deepEqual(t.events, [
    { kind: "wake" },
    { kind: "nothing", followUp: false },
    { kind: "wake" },
    { kind: "heard", text: "10", seconds: 1, followUp: false, voice: "unknown", score: null },
  ]);
}

// "Hey Chief." alone transcribes to nothing after the wake words -> nothing, not an empty heard
{
  const t = make(() => "Hey Chief.");
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(15);
  assert.deepEqual(t.events, [{ kind: "wake" }, { kind: "nothing", followUp: false }]);
}
{
  const t = make(() => "Hey Chief.");
  t.p.openFollowUp();
  t.step({ seg: 10 });
  t.quiet(15);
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
  t.quiet(15);
  const heard = t.events.find((e) => e.kind === "heard");
  assert.ok(heard && heard.kind === "heard" && heard.voice === "match" && Math.abs((heard.score ?? 0) - 1) < 1e-6);
  t.events.length = 0;
  t.p.setVoiceprint(null);
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(15);
  const after = t.events.find((e) => e.kind === "heard");
  assert.ok(after && after.kind === "heard" && after.voice === "unknown" && after.score === null, "deleted: unknown at once");
}
// a guest's request scores low
{
  const t = make(undefined, { embed: () => Float32Array.from([0, 1]) });
  t.p.setVoiceprint(Float32Array.from([1, 0]));
  t.step({ wake: true });
  t.step({ seg: 30 });
  t.quiet(15);
  const heard = t.events.find((e) => e.kind === "heard");
  assert.ok(heard && heard.kind === "heard" && heard.voice === "no-match");
}
// too short to judge: unknown even with a voiceprint
{
  const t = make(undefined, { embed: () => Float32Array.from([1, 0]) });
  t.p.setVoiceprint(Float32Array.from([1, 0]));
  t.step({ wake: true });
  t.step({ seg: 10 });
  t.quiet(15);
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
