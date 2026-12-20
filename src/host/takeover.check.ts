/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EscTwice,
  ESC_TWICE_MS,
  initTakeover,
  setTakeoverSettings,
  Takeover,
  takeoverSettings,
  validResumeAfter,
  afterWatcherExit,
  restartAfterFallback,
  watcherLine,
  watcherSession,
  watchPlan,
  watcherRunning,
  watchScript,
  type ResumeAfter,
  type TakeoverView,
} from "./takeover";
import { initComputer, typeText, typingChunks } from "./computer";

let clock = 1_000_000;
const now = () => clock;
const tick = async (ms: number) => {
  clock += ms;
  // let timers scheduled from the fake clock fire
  await new Promise((r) => setTimeout(r, Math.min(ms, 30) + 5));
};

function make(after: ResumeAfter = 3) {
  const views: (TakeoverView | null)[] = [];
  const stopped: string[][] = [];
  let resumeAfter = after;
  const t = new Takeover({ now, resumeAfter: () => resumeAfter, onView: (v) => views.push(v), onStop: (ids) => stopped.push(ids) });
  return { t, views, stopped, setAfter: (v: ResumeAfter) => (resumeAfter = v) };
}

async function main() {
  {
    // the user's own input means the window may have changed: the risk judge's view of it is dropped (final review)
    const jv = await import("./judgeView");
    const { t } = make();
    jv.noteRead(5, "Mail", ["[1] Button"]);
    t.input("other", true);
    assert.equal(jv.judgeView(5), null, "user input spoils the risk judge's view");
  }
  // settings: anything unknown falls back to 3 s
  assert.equal(validResumeAfter(5), 5);
  assert.equal(validResumeAfter(0), 0);
  assert.equal(validResumeAfter(7), 3);
  assert.equal(validResumeAfter("10"), 3);

  // no input: the action runs at once and no banner shows
  {
    const { t, views } = make();
    const r = await t.wait("r1");
    assert.deepEqual(r, { waitedMs: 0, stopped: false });
    assert.equal(views.length, 0);
  }

  // input pauses; still for 3 s carries on by itself
  {
    const { t, views } = make(3);
    t.input("move");
    assert.equal(t.paused(), true);
    const p = t.wait("r1");
    await tick(10);
    assert.equal(views.at(-1)?.waiting, 1);
    assert.equal(views.at(-1)?.resumeAt, clock - 10 + 3000);
    clock += 3000;
    t.refresh();
    const r = await p;
    assert.ok(r.waitedMs > 0 && !r.stopped);
    assert.equal(views.at(-1), null, "banner hides when it carries on");
  }

  // more input restarts the countdown
  {
    const { t } = make(3);
    t.input("other");
    clock += 2000;
    t.input("move");
    clock += 2000;
    assert.equal(t.paused(), true, "only 2 s since the last input");
    clock += 1001;
    assert.equal(t.paused(), false);
  }

  // Resume now releases straight away; input just after the click is the same hand movement
  {
    const { t } = make(10);
    t.input("move");
    const p = t.wait("r1");
    await tick(5);
    t.resume();
    const r = await p;
    assert.equal(r.stopped, false);
    clock += 100;
    t.input("move");
    assert.equal(t.paused(), false, "within the grace period");
    clock += 400;
    t.input("move");
    assert.equal(t.paused(), true, "new use after the grace period pauses again");
  }

  // Stay paused ignores the countdown until Resume
  {
    const { t, views } = make(3);
    t.input("move");
    const p = t.wait("r1");
    await tick(5);
    t.hold();
    assert.equal(views.at(-1)?.held, true);
    assert.equal(views.at(-1)?.resumeAt, null);
    clock += 60_000;
    t.refresh();
    assert.equal(t.paused(), true);
    t.resume();
    assert.equal((await p).stopped, false);
  }

  // "When I resume" (0) never carries on by itself
  {
    const { t, views } = make(0);
    t.input("move");
    const p = t.wait("r1");
    await tick(5);
    assert.equal(views.at(-1)?.resumeAt, null);
    clock += 120_000;
    t.refresh();
    assert.equal(t.paused(), true);
    t.resume();
    await p;
  }

  // switching the setting while waiting takes effect at once
  {
    const { t, setAfter } = make(0);
    t.input("move");
    const p = t.wait("r1");
    await tick(5);
    clock += 4000;
    setAfter(3);
    t.refresh();
    assert.ok((await p).waitedMs > 0);
  }

  // Stop ends every waiting run, once each
  {
    const { t, stopped } = make(3);
    t.input("move");
    const a = t.wait("r1");
    const b = t.wait("r2");
    const c = t.wait("r1");
    await tick(5);
    assert.equal(t.view()?.waiting, 2, "counts runs, not actions");
    t.stop();
    assert.deepEqual(stopped, [["r1", "r2"]]);
    const results = await Promise.all([a, b, c]);
    assert.ok(results.filter((r) => r.stopped).length >= 2);
    assert.equal(t.paused(), false);
  }

  // cancelling the run releases its wait
  {
    const { t } = make(0);
    t.input("move");
    const ctrl = new AbortController();
    const p = t.wait("r1", ctrl.signal);
    await tick(5);
    ctrl.abort();
    const r = await p;
    assert.ok(r.waitedMs > 0);
    assert.equal(t.hasWaiters(), false);
  }

  // approving a screen action counts as "do it now"
  {
    const { t } = make(3);
    t.input("move");
    assert.equal(t.paused(), true);
    t.approved();
    assert.equal(t.paused(), false);
  }

  // the agent's own keys don't pause it, but the user moving the mouse during them does
  {
    const { t } = make(3);
    let release!: () => void;
    const acting = t.acting("keys", () => new Promise<void>((r) => (release = r)));
    t.input("other");
    assert.equal(t.paused(), false, "keystrokes during the agent's typing are its own");
    t.input("move");
    assert.equal(t.paused(), true, "the pointer moved: that's the user");
    release();
    await acting;
  }

  // the agent's click may move the pointer: nothing counts during it or just after
  {
    const { t } = make(3);
    await t.acting("pointer", async () => {
      t.input("move");
      t.input("other");
    });
    t.input("move");
    assert.equal(t.paused(), false, "within the tail after the click");
    clock += 500;
    t.input("move");
    assert.equal(t.paused(), true);
  }

  // typing pieces: never split a surrogate pair, CRLF becomes one newline
  {
    assert.deepEqual(typingChunks("abcdef", 4), ["abcd", "ef"]);
    assert.deepEqual(typingChunks("", 4), [""]);
    assert.deepEqual(typingChunks("a\r\nb", 2), ["a\n", "b"]);
    const emoji = "😀😀😀";
    assert.deepEqual(typingChunks(emoji, 2), ["😀😀", "😀"]);
    assert.equal(typingChunks("x".repeat(50)).join(""), "x".repeat(50));
  }

  // key watch: real-device input counts even during the agent's own action
  {
    const t = new Takeover({ now, resumeAfter: () => 3, onView: () => undefined });
    let release!: () => void;
    const acting = t.acting("keys", () => new Promise<void>((r) => (release = r)));
    t.input("other"); // unknown origin while the agent types: ignored, as today
    assert.equal(t.paused(), false);
    t.input("other", true); // a real key while the agent types: counts
    assert.equal(t.paused(), true);
    release();
    await acting;
  }
  {
    const t = new Takeover({ now, resumeAfter: () => 3, onView: () => undefined });
    let release!: () => void;
    const acting = t.acting("pointer", () => new Promise<void>((r) => (release = r)));
    t.input("move", true); // the user's real mouse during the agent's click: counts
    assert.equal(t.paused(), true);
    release();
    await acting;
  }
  // Esc twice: 600 ms window, pairs reset
  {
    let c = 0;
    const e = new EscTwice(ESC_TWICE_MS, () => c);
    assert.equal(e.press(), false);
    c += 599;
    assert.equal(e.press(), true);
    c += 100;
    assert.equal(e.press(), false); // a third press starts a new pair
    c += 601;
    assert.equal(e.press(), false); // too slow: this one starts a new pair
    c += 300;
    assert.equal(e.press(), true);
  }

  // the watcher script: raw mode, and a key code is never written out
  {
    const s = watchScript();
    assert.match(s, /RegisterRawInputDevices/);
    assert.match(s, /ready raw/);
    assert.match(s, /AGENT_TAG = 0x434C4457/); // the agent's tagged pointer input isn't reported as the user's
    assert.doesNotMatch(s, /VKey\.ToString|\+\s*\w+\.VKey|\.VKey\s*\+|MakeCode\s*\+/);
  }
  // watcher lines → core
  {
    const t = new Takeover({ now, resumeAfter: () => 3, onView: () => undefined });
    let c = 0;
    const esc = new EscTwice(ESC_TWICE_MS, () => c);
    let release!: () => void;
    const acting = t.acting("keys", () => new Promise<void>((r) => (release = r)));
    assert.equal(watcherLine("u", "raw", t, esc), null);
    assert.equal(watcherLine("i", "raw", t, esc), null);
    assert.equal(t.paused(), false); // unknown input during the agent's typing: today's rule
    assert.equal(watcherLine("k", "raw", t, esc), null);
    assert.equal(t.paused(), true); // a real key: counts
    release();
    await acting;
    assert.equal(watcherLine("e", "raw", t, esc), null);
    c += 300;
    assert.equal(watcherLine("e", "raw", t, esc), "esc-twice");
    assert.equal(watcherLine("fallback", "raw", t, esc), "fallback");
    assert.equal(watcherLine("ready raw", "raw", t, esc), null);
  }
  // the setting
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-takeover-"));
    initTakeover({ dir, onView: () => undefined, onStop: () => undefined });
    assert.equal(takeoverSettings().watchKeys, true);
    const r = setTakeoverSettings({ watchKeys: false });
    assert.equal(r.watchKeys, false);
    assert.equal(r.resumeAfter, takeoverSettings().resumeAfter);
    assert.match(fs.readFileSync(path.join(dir, "takeover.json"), "utf8"), /"watchKeys":false/);
    assert.equal(watcherRunning(), false);
  }

  // review fix 1: after "fallback" the watcher is poll-only, so its "m" may be the agent's own click
  {
    const t = new Takeover({ now, resumeAfter: () => 3, onView: () => undefined });
    const line = watcherSession("raw", t, new EscTwice());
    assert.equal(line("fallback"), "fallback");
    let release!: () => void;
    const acting = t.acting("pointer", () => new Promise<void>((r) => (release = r)));
    line("m");
    assert.equal(t.paused(), false, "a poll move during the agent's click is the agent's");
    release();
    await acting;
  }
  // review fix 2: a move only the poll saw (touch, pen, remote control) keeps today's rule
  {
    const t = new Takeover({ now, resumeAfter: () => 3, onView: () => undefined });
    const esc = new EscTwice();
    let release!: () => void;
    const acting = t.acting("pointer", () => new Promise<void>((r) => (release = r)));
    watcherLine("p", "raw", t, esc);
    assert.equal(t.paused(), false, "during the agent's click: its own");
    release();
    await acting;
    clock += 500;
    let release2!: () => void;
    const typing = t.acting("keys", () => new Promise<void>((r) => (release2 = r)));
    watcherLine("p", "raw", t, esc);
    assert.equal(t.paused(), true, "the pointer moved while the agent types: the user");
    release2();
    await typing;
  }
  // Hey Chief needs only Esc twice: which watcher runs, for an agent on the screen and for a voice conversation
  {
    const w = (o: object) => watchPlan({ screen: false, voice: false, watchKeys: true, rawBroken: false, ...o });
    assert.equal(w({}), null);
    assert.equal(w({ voice: true }), "raw");
    assert.equal(w({ voice: true, watchKeys: false }), null); // the setting is off: the pill's Stop only
    assert.equal(w({ voice: true, rawBroken: true }), null); // the poll can't see Esc
    assert.equal(w({ screen: true }), "raw");
    assert.equal(w({ screen: true, watchKeys: false }), "poll"); // as today
    assert.equal(w({ screen: true, rawBroken: true, voice: true }), "poll");
    assert.equal(w({ screen: true, voice: true }), "raw");
  }

  // voice only: typing and mouse moves say nothing to the take-over core; Esc twice still counts
  {
    let screen = false;
    const t = new Takeover({ resumeAfter: () => 3, onView: () => undefined, onStop: () => undefined });
    const line = watcherSession("raw", t, new EscTwice(), () => screen);
    for (const l of ["k", "c", "m", "p", "u", "i"]) assert.equal(line(l), null);
    screen = true; // an agent starts using the screen right after: nothing is held against it
    assert.equal(t.paused(), false);
    assert.equal((await t.wait("r1")).waitedMs, 0);
    screen = false;
    assert.equal(line("e"), null);
    assert.equal(line("e"), "esc-twice");
    assert.equal(line("fallback"), "fallback");
    screen = true;
    line("k");
    assert.equal(t.paused(), true); // and with an agent on the screen, typing pauses it as before
    t.dispose();
  }

  // review fix 3: poll mode is today's script with no raw input in it; a raw watcher that dies before ready falls back to it
  {
    const poll = watchScript("poll");
    assert.doesNotMatch(poll, /RegisterRawInputDevices/);
    assert.match(poll, /ready poll/);
    assert.match(watchScript(), /RegisterRawInputDevices/);
    assert.equal(afterWatcherExit("raw", false), "poll");
    assert.equal(afterWatcherExit("raw", true), null);
    assert.equal(afterWatcherExit("poll", false), null);
  }
  // final review fix 1: a Mac raw watcher that fell back (no Accessibility) and then ended cleanly
  // (Accessibility was granted) is restarted; nothing else is
  {
    const base = { platform: "darwin" as NodeJS.Platform, mode: "raw" as const, fellBack: true, exitCode: 0 as number | null, wanted: true };
    assert.equal(restartAfterFallback(base), true);
    assert.equal(restartAfterFallback({ ...base, platform: "win32" }), false);
    assert.equal(restartAfterFallback({ ...base, mode: "poll" }), false);
    assert.equal(restartAfterFallback({ ...base, fellBack: false }), false);
    assert.equal(restartAfterFallback({ ...base, exitCode: 1 }), false);
    assert.equal(restartAfterFallback({ ...base, exitCode: null }), false);
    assert.equal(restartAfterFallback({ ...base, wanted: false }), false);
  }
  // review fix 4: a stopped run types nothing more (Esc twice while the agent types)
  {
    initComputer(fs.mkdtempSync(path.join(os.tmpdir(), "clowder-type-")));
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await typeText("abc", undefined, ctrl.signal);
    assert.match(r, /stopped/i);
    assert.match(r, /0 of 3/);
  }

  console.log("takeover checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
