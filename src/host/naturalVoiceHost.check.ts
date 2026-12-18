// Run: bash .superpowers/all.sh naturalVoiceHost
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  initNaturalVoice,
  naturalVoiceStatus,
  downloadNaturalVoice,
  cancelNaturalVoice,
  removeNaturalVoice,
  sayNatural,
  cancelNaturalSpeech,
  dropNatural,
  warmNaturalVoice,
  type WorkerLike,
} from "./naturalVoice";
import type { NaturalVoiceStatus } from "../lib/naturalVoice";
import type { FromSpeech, ToSpeech } from "./voice/speechQueue";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nv-"));

class FakeWorker implements WorkerLike {
  sent: ToSpeech[] = [];
  killed = false;
  private onMsg: ((m: FromSpeech) => void)[] = [];
  private onExit: ((code: number) => void)[] = [];
  postMessage(m: ToSpeech) {
    this.sent.push(m);
  }
  on(ev: "message" | "exit", cb: (x: never) => void) {
    if (ev === "message") this.onMsg.push(cb as (m: FromSpeech) => void);
    else this.onExit.push(cb as (c: number) => void);
    return this;
  }
  kill() {
    this.killed = true;
    return true;
  }
  emit(m: FromSpeech) {
    for (const cb of this.onMsg) cb(m);
  }
  exit(code = 1) {
    for (const cb of this.onExit) cb(code);
  }
  lastSay() {
    const s = [...this.sent].reverse().find((m) => m.type === "say");
    return s && s.type === "say" ? s : undefined;
  }
}

const audio = (n: number) => ({ samples: new Float32Array(n), sampleRate: 44100 });

/** A ready install. */
async function readySetup(idleMs = 1000) {
  const dir = tmp();
  const workers: FakeWorker[] = [];
  const statuses: NaturalVoiceStatus[] = [];
  initNaturalVoice({
    dir,
    windows: true,
    onStatus: (s) => statuses.push(s),
    fork: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    download: async (_d, _f, onProgress) => onProgress(1),
    ready: () => true,
    idleMs,
  });
  return { dir, workers, statuses };
}

(async () => {
  // fresh dir → missing; download reports progress then ready
  {
    const statuses: NaturalVoiceStatus[] = [];
    let ready = false;
    initNaturalVoice({
      dir: tmp(),
      windows: true,
      onStatus: (s) => statuses.push(s),
      fork: () => new FakeWorker(),
      download: async (_d, _f, onProgress) => {
        onProgress(0.25);
        onProgress(0.75);
        ready = true;
      },
      ready: () => ready,
    });
    assert.deepEqual(naturalVoiceStatus(), { state: "missing" });
    downloadNaturalVoice();
    await tick();
    assert.deepEqual(statuses, [
      { state: "downloading", fraction: 0 },
      { state: "downloading", fraction: 0.25 },
      { state: "downloading", fraction: 0.75 },
      { state: "ready" },
    ]);
  }

  // cancel mid-way → missing
  {
    initNaturalVoice({
      dir: tmp(),
      windows: true,
      onStatus: () => {},
      fork: () => new FakeWorker(),
      download: (_d, _f, _p, signal) =>
        new Promise((_res, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))),
      ready: () => false,
    });
    downloadNaturalVoice();
    await tick();
    cancelNaturalVoice();
    await tick();
    assert.deepEqual(naturalVoiceStatus(), { state: "missing" });
  }

  // a failing download → failed with its message
  {
    initNaturalVoice({
      dir: tmp(),
      windows: true,
      onStatus: () => {},
      fork: () => new FakeWorker(),
      download: async () => {
        throw new Error("No internet connection.");
      },
      ready: () => false,
    });
    downloadNaturalVoice();
    await tick();
    assert.deepEqual(naturalVoiceStatus(), { state: "failed", message: "No internet connection." });
  }

  // say: one worker for two calls, init then say, answers by id; failed rejects only that call
  {
    const { dir, workers } = await readySetup();
    const a = sayNatural("Hello.", 3);
    const b = sayNatural("Bad.", 3);
    await tick();
    assert.equal(workers.length, 1, "one fork");
    const w = workers[0];
    assert.deepEqual(w.sent[0], { type: "init", dir });
    const says = w.sent.filter((m) => m.type === "say") as Extract<ToSpeech, { type: "say" }>[];
    assert.equal(says.length, 2);
    const [s1, s2] = says;
    assert.equal(s1.text, "Hello.");
    assert.equal(s1.sid, 3);
    w.emit({ type: "ready" });
    w.emit({ type: "failed", id: s2.id, message: "bad text" });
    w.emit({ type: "audio", id: s1.id, ...audio(10) });
    assert.equal((await a).samples.length, 10);
    await assert.rejects(b, /bad text/);
  }

  // worker exit mid-say → that call rejects; the next say forks a new worker
  {
    const { workers } = await readySetup();
    const a = sayNatural("One.", 0);
    await tick();
    workers[0].exit(1);
    await assert.rejects(a);
    const b = sayNatural("Two.", 0);
    await tick();
    assert.equal(workers.length, 2, "a fresh worker");
    const w = workers[1];
    w.emit({ type: "audio", id: w.lastSay()!.id, ...audio(5) });
    assert.equal((await b).samples.length, 5);
  }

  // idle: killed after idleMs with nothing pending; a later say forks again
  {
    const { workers } = await readySetup(50);
    const a = sayNatural("One.", 0);
    await tick();
    workers[0].emit({ type: "audio", id: workers[0].lastSay()!.id, ...audio(1) });
    await a;
    await tick(80);
    assert.ok(workers[0].killed, "closed when unused");
    const b = sayNatural("Two.", 0);
    await tick();
    assert.equal(workers.length, 2);
    workers[1].emit({ type: "audio", id: workers[1].lastSay()!.id, ...audio(1) });
    await b;
  }

  // stop: cancel-all goes to the worker and waiting calls reject
  {
    const { workers } = await readySetup();
    const a = sayNatural("One.", 0);
    await tick();
    cancelNaturalSpeech();
    await assert.rejects(a, /stopped/i);
    assert.ok(workers[0].sent.some((m) => m.type === "cancel-all"));
  }

  // drop one piece by the page's id: the worker skips it, that call rejects, others carry on
  {
    const { workers } = await readySetup();
    const a = sayNatural("Old.", 0, 41);
    const b = sayNatural("New.", 0, 42);
    await tick();
    const w = workers[0];
    const says = w.sent.filter((m) => m.type === "say") as Extract<ToSpeech, { type: "say" }>[];
    dropNatural(41);
    await assert.rejects(a, /dropped/i);
    assert.ok(w.sent.some((m) => m.type === "cancel" && m.id === says[0].id), "the worker is told to skip it");
    assert.ok(!w.sent.some((m) => m.type === "cancel-all"));
    w.emit({ type: "audio", id: says[1].id, ...audio(3) });
    assert.equal((await b).samples.length, 3);
    dropNatural(999); // unknown: nothing happens
  }

  // warm up on "Hey Chief": the worker starts and loads now; a say right after uses it; unused, it closes when idle
  {
    const { dir, workers } = await readySetup(50);
    warmNaturalVoice();
    assert.equal(workers.length, 1, "started at once");
    assert.deepEqual(workers[0].sent, [{ type: "init", dir }]);
    warmNaturalVoice();
    assert.equal(workers.length, 1, "a second wake doesn't start another");
    const a = sayNatural("Hi.", 3);
    await tick();
    assert.equal(workers.length, 1, "the say uses the warm worker");
    workers[0].emit({ type: "audio", id: workers[0].lastSay()!.id, ...audio(2) });
    await a;
    await tick(80);
    assert.ok(workers[0].killed, "closed when unused");
  }
  {
    const { workers } = await readySetup(50);
    warmNaturalVoice();
    await tick(80);
    assert.ok(workers[0].killed, "a warm-up nobody uses still closes when idle");
  }
  {
    let forks = 0;
    initNaturalVoice({ dir: tmp(), windows: true, onStatus: () => {}, fork: () => (forks++, new FakeWorker()), ready: () => false });
    warmNaturalVoice();
    assert.equal(forks, 0, "nothing to warm before the download");
  }

  // not ready → say rejects without starting a worker
  {
    let forks = 0;
    initNaturalVoice({ dir: tmp(), windows: true, onStatus: () => {}, fork: () => (forks++, new FakeWorker()), ready: () => false });
    await assert.rejects(sayNatural("Hi.", 0));
    assert.equal(forks, 0);
  }

  // remove: kills the worker, deletes the dir, reports missing
  {
    const { dir, workers } = await readySetup();
    fs.writeFileSync(path.join(dir, "voice.bin"), "x");
    const a = sayNatural("One.", 0);
    const rejected = assert.rejects(a);
    await tick();
    await removeNaturalVoice();
    await rejected;
    assert.ok(workers[0].killed);
    assert.ok(!fs.existsSync(dir), "files deleted");
    assert.deepEqual(naturalVoiceStatus(), { state: "missing" });
  }

  // not Windows: download does nothing
  {
    let called = false;
    initNaturalVoice({
      dir: tmp(),
      windows: false,
      onStatus: () => {},
      fork: () => new FakeWorker(),
      download: async () => {
        called = true;
      },
      ready: () => true,
    });
    assert.deepEqual(naturalVoiceStatus(), { state: "missing" });
    downloadNaturalVoice();
    await tick();
    assert.equal(called, false);
    assert.deepEqual(naturalVoiceStatus(), { state: "missing" });
  }

  console.log("naturalVoiceHost: ok");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
