import assert from "node:assert/strict";
import {
  RestartBudget,
  afterAbort,
  downloadErrorMessage,
  listenPhase,
  NO_SOUND,
  nextVoiceSettings,
  noAudioMessage,
  shouldArmAudioWatchdog,
  powerState,
  progressStep,
  pushStatus,
  canPushNow,
  pushHelperWanted,
  validVoiceSettings,
  cloudHeard,
  decodeVoiceprint,
  encodeVoiceprint,
  loadVoiceprint,
  macMicStep,
  removeVoiceprintFile,
  saveVoiceprint,
  settingMessages,
  forwardPartial,
} from "./voiceListen";
import { groqReady } from "../lib/voiceListen";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

assert.deepEqual(validVoiceSettings({}), { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal", repeatBack: "relaxed", showPill: true, sounds: true, recognition: "local", wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true });
assert.deepEqual(validVoiceSettings(null), { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal", repeatBack: "relaxed", showPill: true, sounds: true, recognition: "local", wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true });
assert.deepEqual(validVoiceSettings({ enabled: "yes", deviceId: 5, muteUntil: "x" }), { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal", repeatBack: "relaxed", showPill: true, sounds: true, recognition: "local", wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true });
assert.equal(validVoiceSettings({ recognition: "cloud" }).recognition, "cloud");
assert.equal(validVoiceSettings({ riskJudge: false }).riskJudge, false, "the risk judge switch");
assert.equal(validVoiceSettings({ recognition: "x" }).recognition, "local", "unknown reads as on this PC");
{
  const c = (kind: string, enabled = true, hasKey = true) => ({ id: kind + enabled + hasKey, kind, enabled, hasKey }) as unknown as import("../types").ProviderConnection;
  const groq = c("groq");
  assert.equal(groqReady([c("openai"), groq]), groq);
  assert.equal(groqReady([c("groq", false)]), undefined, "switched off");
  assert.equal(groqReady([c("groq", true, false)]), undefined, "no key");
  assert.equal(groqReady([c("openai")]), undefined, "not Groq");
  assert.equal(groqReady([]), undefined);
}
assert.equal(validVoiceSettings({ muteUntil: -5 }).muteUntil, 0);
assert.equal(validVoiceSettings({ muteUntil: -1 }).muteUntil, -1);
assert.equal(validVoiceSettings({ muteUntil: 12345 }).muteUntil, 12345);
assert.deepEqual(validVoiceSettings({ enabled: true, deviceId: "abc" }), { enabled: true, deviceId: "abc", deviceLabel: "", muteUntil: 0, strictness: "normal", repeatBack: "relaxed", showPill: true, sounds: true, recognition: "local", wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true });

{
  // 19 Dec: a press during voice training waited out the 25 s backstop; the helper started for a shortcut another app holds
  const can = { ready: true, suspended: false, running: true, enabled: true, pushToTalk: true, engineWanted: true, enrolling: false };
  assert.equal(canPushNow(can), true);
  assert.equal(canPushNow({ ...can, enrolling: true }), false, "not during voice training");
  for (const k of ["ready", "running", "enabled", "pushToTalk", "engineWanted"] as const) assert.equal(canPushNow({ ...can, [k]: false }), false, k);
  assert.equal(canPushNow({ ...can, suspended: true }), false);
  assert.equal(pushHelperWanted("Control+Alt+Space", true), true);
  assert.equal(pushHelperWanted("Control+Alt+Space", false), false, "the shortcut isn't ours: no helper");
  assert.equal(pushHelperWanted("", true), false);
}
const on = { enabled: true, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal" as const, repeatBack: "relaxed" as const, showPill: true, sounds: true, recognition: "local" as const, wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true };
const env = { windows: true, modelsReady: true, downloading: false, screenLocked: false, asleep: false, failed: null as string | null, running: false, now: 1000 };
assert.equal(listenPhase({ ...on, enabled: false }, env), "off");
assert.equal(listenPhase({ ...on, enabled: false }, { ...env, failed: "x", downloading: true }), "off");
assert.equal(listenPhase(on, { ...env, modelsReady: false }), "needs-models");
assert.equal(listenPhase(on, { ...env, modelsReady: false, downloading: true }), "downloading");
assert.equal(listenPhase(on, { ...env, screenLocked: true }), "locked");
assert.equal(listenPhase(on, { ...env, asleep: true }), "locked");
assert.equal(listenPhase(on, { ...env, screenLocked: true, asleep: true, running: true }), "locked");
assert.equal(listenPhase({ ...on, muteUntil: 5000 }, env), "muted");
assert.equal(listenPhase({ ...on, muteUntil: -1 }, env), "muted");
assert.equal(listenPhase({ ...on, muteUntil: 500 }, env), "starting");
assert.equal(listenPhase({ ...on, muteUntil: 500 }, { ...env, running: true }), "listening");
assert.equal(listenPhase(on, { ...env, failed: "boom" }), "error");
assert.equal(listenPhase(on, { ...env, failed: "boom", downloading: true }), "error");
assert.equal(listenPhase(on, { ...env, downloading: true }), "downloading");
assert.equal(listenPhase(on, env), "starting");
// push-to-talk and the "Hey Chief" toggle
assert.equal(validVoiceSettings({ pushToTalkKeys: "Alt+Tab" }).pushToTalkKeys, "Control+Alt+Space", "a reserved shortcut falls back");
assert.equal(validVoiceSettings({ pushToTalkKeys: "Control+Alt+" + "K".repeat(200) }).pushToTalkKeys, "Control+Alt+Space");
assert.equal(validVoiceSettings({ pushToTalkKeys: "Alt+F9", pushToTalk: true, wakeWord: false, sayProgress: false }).pushToTalkKeys, "Alt+F9");
assert.equal(validVoiceSettings({ wakeWord: false }).wakeWord, false);
assert.equal(validVoiceSettings({ sayProgress: false }).sayProgress, false);
const ptt = { ...on, wakeWord: false, pushToTalk: true };
assert.equal(listenPhase(ptt, { ...env, running: true }), "push-only");
assert.equal(listenPhase(ptt, env), "starting", "push-only needs the engine up first");
assert.equal(listenPhase({ ...on, wakeWord: false }, { ...env, running: true }), "idle");
assert.equal(listenPhase({ ...ptt, muteUntil: -1 }, { ...env, running: true }), "push-only", "muting has nothing to mute without Hey Chief");
assert.equal(listenPhase(ptt, { ...env, screenLocked: true }), "locked");
assert.equal(listenPhase({ ...on, pushToTalk: true }, { ...env, running: true }), "listening");
assert.equal(listenPhase({ ...on, pushToTalk: true, muteUntil: -1 }, env), "muted");
assert.equal(listenPhase(on, { ...env, running: true }), "listening");
assert.equal(listenPhase({ ...on, muteUntil: -1 }, { ...env, screenLocked: true }), "locked");
assert.equal(listenPhase({ ...on, muteUntil: -1 }, { ...env, modelsReady: false }), "needs-models");

let t = 0;
const b = new RestartBudget(3, 60000, () => t);
assert.ok(b.allow() && b.allow() && b.allow());
assert.equal(b.allow(), false);
t = 59999;
assert.equal(b.allow(), false);
t = 60001;
assert.ok(b.allow());
assert.equal(afterAbort({ userCancelled: true, enabled: true, suspended: false }), "cancelled");
assert.equal(afterAbort({ userCancelled: false, enabled: true, suspended: false }), "retry");
assert.equal(afterAbort({ userCancelled: false, enabled: false, suspended: false }), "none");
assert.equal(afterAbort({ userCancelled: false, enabled: true, suspended: true }), "none");

// deviceLabel validation (I4)
assert.equal(validVoiceSettings({ deviceLabel: "USB Mic" }).deviceLabel, "USB Mic");
assert.equal(validVoiceSettings({ deviceLabel: 7 }).deviceLabel, "");
assert.equal(validVoiceSettings({ deviceLabel: "x".repeat(900) }).deviceLabel.length, 500);

// Windows-only (I7/R9): any other platform is an error, never a start or a download
assert.equal(listenPhase(on, { ...env, windows: false }), "error");
assert.equal(listenPhase(on, { ...env, windows: false, modelsReady: false }), "error");
assert.equal(listenPhase({ ...on, enabled: false }, { ...env, windows: false }), "off");

// lock vs sleep (I2): waking from sleep at the lock screen stays locked
{
  let p = { screenLocked: false, asleep: false };
  p = powerState(p, "lock-screen");
  p = powerState(p, "suspend");
  p = powerState(p, "resume");
  assert.deepEqual(p, { screenLocked: true, asleep: false });
  assert.equal(listenPhase(on, { ...env, ...p }), "locked");
  p = powerState(p, "unlock-screen");
  assert.equal(listenPhase(on, { ...env, ...p }), "starting");
  // sleep without locking, then resume
  p = powerState(powerState({ screenLocked: false, asleep: false }, "suspend"), "resume");
  assert.deepEqual(p, { screenLocked: false, asleep: false });
  // unlock before resume still waits for resume
  p = powerState(powerState(powerState({ screenLocked: false, asleep: false }, "suspend"), "lock-screen"), "unlock-screen");
  assert.equal(listenPhase(on, { ...env, ...p }), "locked");
}

// progress steps (I3): whole percents, clamped
assert.equal(progressStep(0), 0);
assert.equal(progressStep(0.00999), 0);
assert.equal(progressStep(0.0101), 0.01);
assert.equal(progressStep(0.4299), 0.42);
assert.equal(progressStep(1), 1);
assert.equal(progressStep(1.5), 1);
assert.equal(progressStep(-1), 0);
{
  // 661 MB in 64 KB chunks -> at most 101 distinct steps
  const total = 661 * 1024 * 1024;
  const seen = new Set<number>();
  for (let done = 0; done <= total; done += 65536) seen.add(progressStep(done / total));
  seen.add(progressStep(1));
  assert.ok(seen.size <= 101, `steps ${seen.size}`);
}

// enabling clears a leftover mute (m2)
{
  const off = { enabled: false, deviceId: "", deviceLabel: "", muteUntil: -1, strictness: "normal" as const, repeatBack: "relaxed" as const, showPill: true, sounds: true, recognition: "local" as const, wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true };
  assert.equal(nextVoiceSettings(off, { enabled: true }).muteUntil, 0);
  assert.equal(nextVoiceSettings({ ...off, muteUntil: 99999 }, { enabled: true }).muteUntil, 0);
  // already on: other changes keep the mute
  assert.equal(nextVoiceSettings({ ...off, enabled: true }, { deviceId: "m" }).muteUntil, -1);
  assert.equal(nextVoiceSettings({ ...off, enabled: true }, { deviceId: "m", deviceLabel: "Mic" }).deviceLabel, "Mic");
}

// download errors (I8)
assert.equal(downloadErrorMessage(new TypeError("fetch failed")), "The download stopped. Check your connection and try again.");
assert.equal(downloadErrorMessage(new Error("Couldn't download x (HTTP 503). Try again.")), "The download stopped. Check your connection and try again.");
assert.equal(downloadErrorMessage(new Error("The download of encoder.int8.onnx didn't match. Try again.")), "The download of encoder.int8.onnx didn't match. Try again.");
assert.equal(
  downloadErrorMessage(Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC", syscall: "write" })),
  "The speech model couldn't be saved. Check there's free disk space and try again.",
);
assert.equal(downloadErrorMessage(new Error("The model file couldn't be written.")), "The speech model couldn't be saved. Check there's free disk space and try again.");

// no-sound watchdog (round 2): armed only when worker-ready AND capture-started, whichever is second
{
  type W = { workerReady: boolean; captureStarted: boolean; audioSeen: boolean; armed: boolean };
  const base: W = { workerReady: false, captureStarted: false, audioSeen: false, armed: false };
  // capture first, model still loading: not yet
  assert.equal(shouldArmAudioWatchdog({ ...base, captureStarted: true }), false);
  // then the worker is ready: arm now
  assert.equal(shouldArmAudioWatchdog({ ...base, captureStarted: true, workerReady: true }), true);
  // worker first, then capture: arm at capture
  assert.equal(shouldArmAudioWatchdog({ ...base, workerReady: true }), false);
  assert.equal(shouldArmAudioWatchdog({ ...base, workerReady: true, captureStarted: true }), true);
  // audio already arrived, or already armed: never (again)
  assert.equal(shouldArmAudioWatchdog({ workerReady: true, captureStarted: true, audioSeen: true, armed: false }), false);
  assert.equal(shouldArmAudioWatchdog({ workerReady: true, captureStarted: true, audioSeen: false, armed: true }), false);
  // simulate the cold-disk order: started at t=0, ready at t=8s -> the timer starts at 8s, not 0s
  const events: (keyof W)[] = ["captureStarted", "workerReady"];
  const st = { ...base };
  const armedAfter: string[] = [];
  for (const e of events) {
    (st as Record<string, boolean>)[e] = true;
    if (shouldArmAudioWatchdog(st)) {
      armedAfter.push(e);
      st.armed = true;
    }
  }
  assert.deepEqual(armedAfter, ["workerReady"]);
}
assert.equal(noAudioMessage(false), NO_SOUND);
assert.equal(noAudioMessage(true), "Audio frames arrived in an unexpected format.");
// voice check strictness: default normal, unknown values fall back to normal
assert.equal(validVoiceSettings({}).strictness, "normal");
assert.equal(validVoiceSettings({ strictness: "strict" }).strictness, "strict");
assert.equal(validVoiceSettings({ strictness: "relaxed" }).strictness, "relaxed");
assert.equal(validVoiceSettings({ strictness: "paranoid" }).strictness, "normal");
assert.equal(nextVoiceSettings(validVoiceSettings({}), { strictness: "strict" }).strictness, "strict");

// voiceprint bytes: Float32 little-endian round trip; broken lengths are null
assert.deepEqual(Array.from(decodeVoiceprint(encodeVoiceprint([0.5, -0.25]))!), [0.5, -0.25]);
assert.equal(decodeVoiceprint(Buffer.alloc(3)), null);
assert.equal(decodeVoiceprint(Buffer.alloc(0)), null);

// no secure storage: nothing is written, the user is told
{
  let wrote = false;
  const err = saveVoiceprint([0.1, 0.2], { available: () => false, encrypt: () => Buffer.from("x") }, () => (wrote = true));
  assert.equal(err, "This PC can't store the voiceprint securely, so it wasn't saved.");
  assert.equal(wrote, false);
}
// with secure storage: what was saved loads back; unreadable or missing files load as none
{
  const crypto = {
    available: () => true,
    encrypt: (t: string) => Buffer.from("enc:" + t, "utf8"),
    decrypt: (b: Buffer) => {
      const t = b.toString("utf8");
      if (!t.startsWith("enc:")) throw new Error("bad");
      return t.slice(4);
    },
  };
  let stored: Buffer | null = null;
  assert.equal(saveVoiceprint([0.5, -0.25, 1], crypto, (b) => (stored = b)), null);
  assert.ok(stored && !(stored as Buffer).toString("utf8").includes("0.5"), "stored encrypted, not as plain numbers");
  assert.deepEqual(Array.from(loadVoiceprint(() => stored, crypto)!), [0.5, -0.25, 1]);
  assert.equal(loadVoiceprint(() => null, crypto), null);
  assert.equal(loadVoiceprint(() => Buffer.from("garbage"), crypto), null);
  assert.equal(loadVoiceprint(() => stored, { ...crypto, available: () => false }), null);
}
// delete removes the file; deleting when there is none is fine
{
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vp-")), "voiceprint.bin");
  fs.writeFileSync(file, "x");
  removeVoiceprintFile(file);
  assert.equal(fs.existsSync(file), false);
  assert.doesNotThrow(() => removeVoiceprintFile(file));
}
// Mac microphone permission (Plan 6; unreachable while Hey Chief is Windows-only)
assert.equal(macMicStep("granted"), "start");
assert.equal(macMicStep("not-determined"), "ask");
assert.equal(macMicStep("denied"), "denied");
assert.equal(macMicStep("restricted"), "denied");
assert.equal(macMicStep("unknown"), "ask");
// push-to-talk status: the shortcut taken by another app, or no release helper
assert.deepEqual(pushStatus(true, "Control+Alt+Space", true), {});
assert.deepEqual(pushStatus(false, "Control+Alt+Space", true), { pushError: "Another app is using Ctrl+Alt+Space. Pick a different shortcut." });
assert.deepEqual(pushStatus(false, "Control+Shift+K", true).pushError, "Another app is using Ctrl+Shift+K. Pick a different shortcut.");
assert.deepEqual(pushStatus(true, "Control+Alt+Space", false), { holdUnavailable: true });
// head start: partials reach the page; the switch reaches the worker (on ready, and when it changes)
assert.equal(validVoiceSettings({ headStart: false }).headStart, false);
assert.equal(validVoiceSettings({ headStart: "no" }).headStart, true);
{
  const got: unknown[] = [];
  assert.equal(forwardPartial({ type: "partial", text: "open my calendar", seq: 1 }, { onPartial: (p) => got.push(p) }), true);
  assert.deepEqual(got, [{ text: "open my calendar", seq: 1 }], "worker partial -> deps.onPartial");
  assert.equal(forwardPartial({ type: "wake" }, { onPartial: (p) => got.push(p) }), false, "not a partial");
  assert.equal(forwardPartial({ type: "partial", text: "x", seq: 2 }, null), true, "no page yet: dropped quietly");
  assert.equal(got.length, 1);
  assert.deepEqual(settingMessages(null, on), [
    { type: "wake-word", on: true },
    { type: "barge-in", on: true },
    { type: "head-start", on: true },
  ], "on ready: every switch");
  assert.deepEqual(settingMessages(on, { ...on, headStart: false }), [{ type: "head-start", on: false }], "headStart change -> head-start off");
  assert.deepEqual(settingMessages(on, { ...on, talkOver: false }), [{ type: "barge-in", on: false }]);
  assert.deepEqual(settingMessages(on, { ...on, deviceId: "m" }), [], "nothing the worker keeps changed");
}
console.log("voiceListen.check ok");

assert.equal(validVoiceSettings({ repeatBack: "strict" }).repeatBack, "strict");
assert.equal(validVoiceSettings({ repeatBack: "x" }).repeatBack, "relaxed");
console.log("voiceListen mode checks passed");
assert.equal(validVoiceSettings({ showPill: false }).showPill, false);
assert.equal(validVoiceSettings({ sounds: false }).sounds, false);
assert.equal(validVoiceSettings({ sounds: "no" }).sounds, true);

// cloud recognition: the cloud's words when it answers in time, else this PC's; nothing after a stop
let cloudDone = false;
process.on("exit", () => {
  if (!cloudDone) {
    console.error("the cloud checks never finished");
    process.exitCode = 1;
  }
});
const keepAlive = setInterval(() => undefined, 1000); // AbortSignal.timeout's timer alone doesn't keep node running
void (async () => {
  const groq = { id: "g", kind: "groq", enabled: true, hasKey: true, baseUrl: "https://api.groq.com/openai/v1" } as unknown as import("../types").ProviderConnection;
  const audio = new Float32Array(1600);
  const base = { text: "open not pad", followUp: false, wakeConfirmed: true, audio, groq, prompt: "Hey Chief.", stillWanted: () => true };
  const sent: unknown[][] = [];
  const answer = (text: string) => async (...a: unknown[]) => {
    sent.push(a);
    return text;
  };

  const ok = await cloudHeard({ ...base, transcribe: answer("Hey Chief, open Notepad.") });
  assert.equal(ok!.text, "open Notepad.");
  assert.equal(ok!.cloud!.fellBack, false);
  assert.ok(ok!.cloud!.ms >= 0);
  assert.equal((sent[0]![1] as Buffer).toString("ascii", 0, 4), "RIFF", "a wav is sent");
  assert.equal(sent[0]![2], "Hey Chief.");

  const failed = await cloudHeard({ ...base, transcribe: async () => { throw new Error("Transcription failed (500)."); } });
  assert.equal(failed!.text, "open not pad", "an error: this PC's words");
  assert.equal(failed!.cloud!.fellBack, true);

  const slow = await cloudHeard({ ...base, limitMs: 30, transcribe: (_c, _w, _p, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))) });
  assert.equal(slow!.text, "open not pad", "too slow: this PC's words");
  assert.equal(slow!.cloud!.why, "timeout");

  let calls = 0;
  const noGroq = await cloudHeard({ ...base, groq: undefined, transcribe: async () => { calls++; return "x"; } });
  assert.equal(noGroq!.text, "open not pad", "Groq switched off: this PC's words");
  assert.equal(calls, 0, "nothing is sent without a Groq account");

  const noAudio = await cloudHeard({ ...base, audio: undefined, transcribe: async () => { calls++; return "x"; } });
  assert.deepEqual(noAudio, { text: "open not pad" }, "on this PC: unchanged");
  assert.equal(calls, 0);

  const falseWake = await cloudHeard({ ...base, wakeConfirmed: false, transcribe: async () => { calls++; return "x"; } });
  assert.equal(falseWake!.text, "open not pad", "no wake phrase heard (maybe a TV): this PC's words");
  assert.equal(calls, 0, "room speech after a false wake is never sent");
  const reply = await cloudHeard({ ...base, followUp: true, wakeConfirmed: true, transcribe: answer("sounds good") });
  assert.equal(reply!.text, "sounds good", "a reply in the reply window is sent");

  let wanted = true;
  const stopped = await cloudHeard({ ...base, stillWanted: () => wanted, transcribe: async () => { wanted = false; return "Hey Chief, open Notepad."; } });
  assert.equal(stopped, null, "stopped while waiting: nothing is delivered");

  console.log("voiceListen cloud checks passed");
  cloudDone = true;
  clearInterval(keepAlive);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
  clearInterval(keepAlive);
});
