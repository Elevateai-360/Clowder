// Run: bash .superpowers/all.sh naturalSpeaker
import assert from "node:assert/strict";
import { NaturalSpeaker } from "./naturalSpeaker";

type Audio = { samples: Float32Array; sampleRate: number };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function later<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const p = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { p, resolve, reject };
}

/** A fake world: make() calls wait until the test answers them; play() waits until the test ends it. */
function world(timeoutMs = 5000) {
  const makes: { text: string; sid: number; id: number; d: ReturnType<typeof later<Audio>> }[] = [];
  const dropped: number[] = [];
  const plays: { text: string; ended: () => void; stopped: boolean }[] = [];
  const log: string[] = [];
  let cancels = 0;
  const speaker = new NaturalSpeaker({
    make: (text, sid, id) => {
      const d = later<Audio>();
      makes.push({ text, sid, id, d });
      log.push(`make:${text}`);
      return d.p;
    },
    play: (a, onStart) => {
      const text = String.fromCharCode(...Array.from(a.samples));
      log.push(`play:${text}`);
      let end!: () => void;
      const done = new Promise<void>((r) => (end = r));
      const rec = { text, ended: end, stopped: false };
      plays.push(rec);
      onStart();
      return {
        done,
        stop: () => {
          rec.stopped = true;
          end();
        },
      };
    },
    cancel: () => void cancels++,
    drop: (id) => void dropped.push(id),
    timeoutMs,
  });
  const audioOf = (text: string): Audio => ({ samples: Float32Array.from(text, (c) => c.charCodeAt(0)), sampleRate: 44100 });
  const answer = (i: number) => makes[i].d.resolve(audioOf(makes[i].text));
  return { speaker, makes, plays, log, answer, dropped, cancels: () => cancels };
}

(async () => {
  // one ahead: piece 2 is made while piece 1 plays; in order; onStart once
  {
    const w = world();
    let starts = 0;
    const done = w.speaker.speak("One. Two. Three.", 3, () => starts++);
    await tick();
    assert.deepEqual(w.makes.map((m) => m.text), ["One."]);
    assert.equal(w.makes[0].sid, 3);
    w.answer(0);
    await tick();
    assert.deepEqual(w.plays.map((p) => p.text), ["One."]);
    assert.deepEqual(w.makes.map((m) => m.text), ["One.", "Two."], "next piece asked for while the first plays");
    assert.equal(w.speaker.speaking, true);
    w.answer(1);
    w.plays[0].ended();
    await tick();
    assert.deepEqual(w.plays.map((p) => p.text), ["One.", "Two."]);
    w.answer(2);
    w.plays[1].ended();
    await tick();
    w.plays[2].ended();
    assert.equal(await done, "done");
    assert.equal(starts, 1, "onStart once, on the first sound");
    assert.equal(w.speaker.speaking, false);
  }

  // prepared reuse: prepare then speak the same text → made once
  {
    const w = world();
    w.speaker.prepare("Calculator is open.", 3);
    await tick();
    assert.equal(w.makes.length, 1);
    w.answer(0);
    const done = w.speaker.speak("Calculator is open.", 3);
    await tick();
    assert.equal(w.makes.length, 1, "not made again");
    w.plays[0].ended();
    assert.equal(await done, "done");
  }

  // two sentences prepared ahead: both reused, each made once
  {
    const w = world();
    w.speaker.prepare("First.", 3);
    w.speaker.prepare("Second.", 3);
    await tick();
    assert.deepEqual(w.makes.map((m) => m.text), ["First.", "Second."]);
    w.answer(0);
    w.answer(1);
    const a = w.speaker.speak("First.", 3);
    await tick();
    w.plays[0].ended();
    assert.equal(await a, "done");
    const b = w.speaker.speak("Second.", 3);
    await tick();
    w.plays[1].ended();
    assert.equal(await b, "done");
    assert.equal(w.makes.length, 2, "nothing made twice");
  }

  // many sentences prepared ahead (a fast model): none is dropped and made again
  {
    const w = world();
    const lines = ["One.", "Two.", "Three.", "Four.", "Five.", "Six."];
    for (const l of lines) w.speaker.prepare(l, 0);
    await tick();
    lines.forEach((_, i) => w.answer(i));
    for (let i = 0; i < lines.length; i++) {
      const d = w.speaker.speak(lines[i], 0);
      await tick();
      w.plays[i].ended();
      assert.equal(await d, "done");
    }
    assert.equal(w.makes.length, 6, "each sentence made once");
  }

  // the time limit counts from when a piece is needed, not from when it was made ahead
  {
    const w = world(50);
    w.speaker.prepare("Later.", 0);
    await tick(80);
    const d = w.speaker.speak("Later.", 0);
    await tick(10);
    w.answer(0);
    await tick();
    assert.equal(w.plays.length, 1, "played, not fallen back");
    w.plays[0].ended();
    assert.equal(await d, "done");
  }

  // a new reply drops the piece the old one asked for ahead, but not sentences prepared for later
  {
    const w = world();
    const old = w.speaker.speak("One. Two.", 0);
    await tick();
    w.answer(0);
    await tick();
    const ahead = w.makes.find((m) => m.text === "Two.")!;
    w.speaker.prepare("Next.", 0);
    const next = w.makes.find((m) => m.text === "Next.")!;
    void w.speaker.speak("Other.", 0);
    assert.equal(await old, "stopped");
    assert.ok(w.dropped.includes(ahead.id), "the old reply's next piece is dropped");
    assert.ok(!w.dropped.includes(next.id), "a prepared sentence is kept");
    w.speaker.stop();
  }

  // a different voice after prepare → prepared audio not used
  {
    const w = world();
    w.speaker.prepare("Hello.", 3);
    await tick();
    w.answer(0);
    const done = w.speaker.speak("Hello.", 5);
    await tick();
    assert.equal(w.makes.length, 2, "made again for the other voice");
    assert.equal(w.makes[1].sid, 5);
    w.answer(1);
    await tick();
    w.plays[0].ended();
    assert.equal(await done, "done");
  }

  // stop while making: resolves stopped, nothing plays afterwards, cancel called
  {
    const w = world();
    const done = w.speaker.speak("One. Two.", 0);
    await tick();
    w.speaker.stop();
    assert.equal(await done, "stopped");
    assert.equal(w.cancels(), 1);
    w.answer(0);
    await tick();
    assert.equal(w.plays.length, 0, "audio that arrives after stop is never played");
  }

  // stop during playback: playback stopped, resolves stopped
  {
    const w = world();
    const done = w.speaker.speak("One. Two.", 0);
    await tick();
    w.answer(0);
    await tick();
    w.speaker.stop();
    assert.equal(await done, "stopped");
    assert.equal(w.plays[0].stopped, true);
    w.answer(1);
    await tick();
    assert.equal(w.plays.length, 1);
  }

  // a piece that fails → fallback with the rest
  {
    const w = world();
    const done = w.speaker.speak("One. Two. Three.", 0);
    await tick();
    w.answer(0);
    await tick();
    w.makes[1].d.reject(new Error("bad"));
    w.plays[0].ended();
    assert.equal(await done, "fallback");
    assert.equal(w.speaker.lastRest, "Two. Three.");
  }

  // not ready in time → fallback with the whole text
  {
    const w = world(50);
    const done = w.speaker.speak("One. Two.", 0);
    assert.equal(await done, "fallback");
    assert.equal(w.speaker.lastRest, "One. Two.");
    assert.equal(w.plays.length, 0);
  }

  // a new speak halts the old one (old resolves stopped) without cancelling the worker
  {
    const w = world();
    const first = w.speaker.speak("Old.", 0);
    await tick();
    const second = w.speaker.speak("New.", 0);
    assert.equal(await first, "stopped");
    assert.equal(w.cancels(), 0);
    await tick();
    w.answer(0);
    w.answer(1);
    await tick();
    assert.deepEqual(w.plays.map((p) => p.text), ["New."]);
    w.plays[0].ended();
    assert.equal(await second, "done");
  }

  // nothing to say → done at once
  {
    const w = world();
    assert.equal(await w.speaker.speak("   ", 0), "done");
  }

  console.log("naturalSpeaker: ok");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
