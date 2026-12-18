// Run: bash .superpowers/all.sh speechQueue
import assert from "node:assert/strict";
import { SpeechQueue, type FromSpeech } from "./speechQueue";

const idle = () => new Promise((r) => setTimeout(r, 20));
const audioOf = (text: string) => ({ samples: new Float32Array([text.length]), sampleRate: 44100 });

(async () => {
  // three in, three out, in id order
  {
    const got: FromSpeech[] = [];
    const q = new SpeechQueue((t) => audioOf(t), (m) => got.push(m));
    q.add(1, "one", 3);
    q.add(2, "two", 3);
    q.add(3, "three", 3);
    await idle();
    assert.deepEqual(got.map((m) => (m.type === "audio" ? m.id : -1)), [1, 2, 3]);
  }
  // a cancelled id is skipped
  {
    const got: FromSpeech[] = [];
    const made: string[] = [];
    const q = new SpeechQueue((t) => (made.push(t), audioOf(t)), (m) => got.push(m));
    q.add(1, "one", 0);
    q.add(2, "two", 0);
    q.add(3, "three", 0);
    q.cancel(2);
    await idle();
    assert.deepEqual(got.map((m) => (m.type === "audio" ? m.id : -1)), [1, 3]);
    assert.ok(!made.includes("two"), "cancelled text is never made");
  }
  // cancelAll drops everything queued
  {
    const got: FromSpeech[] = [];
    const q = new SpeechQueue((t) => audioOf(t), (m) => got.push(m));
    q.add(1, "one", 0);
    q.add(2, "two", 0);
    q.cancelAll();
    await idle();
    assert.equal(got.length, 0);
  }
  // a throw becomes failed for that id only
  {
    const got: FromSpeech[] = [];
    const q = new SpeechQueue(
      (t) => {
        if (t === "two") throw new Error("bad text");
        return audioOf(t);
      },
      (m) => got.push(m),
    );
    q.add(1, "one", 0);
    q.add(2, "two", 0);
    q.add(3, "three", 0);
    await idle();
    assert.deepEqual(
      got.map((m) => `${m.type}:${"id" in m ? m.id : ""}`),
      ["audio:1", "failed:2", "audio:3"],
    );
    const f = got[1];
    assert.ok(f.type === "failed" && f.message.includes("bad text"));
  }
  // a cancel that arrives while one is being made stops the ones after it
  {
    const got: FromSpeech[] = [];
    let q!: SpeechQueue;
    q = new SpeechQueue(
      (t) => {
        if (t === "one") setImmediate(() => q.cancelAll());
        return audioOf(t);
      },
      (m) => got.push(m),
    );
    q.add(1, "one", 0);
    q.add(2, "two", 0);
    await idle();
    assert.deepEqual(got.map((m) => (m.type === "audio" ? m.id : -1)), [1]);
  }
  console.log("speechQueue: ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
