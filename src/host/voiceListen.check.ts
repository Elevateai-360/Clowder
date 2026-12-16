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
  validVoiceSettings,
  decodeVoiceprint,
  encodeVoiceprint,
  loadVoiceprint,
  macMicStep,
  removeVoiceprintFile,
  saveVoiceprint,
} from "./voiceListen";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

assert.deepEqual(validVoiceSettings({}), { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal" });
assert.deepEqual(validVoiceSettings(null), { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal" });
assert.deepEqual(validVoiceSettings({ enabled: "yes", deviceId: 5, muteUntil: "x" }), { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal" });
assert.equal(validVoiceSettings({ muteUntil: -5 }).muteUntil, 0);
assert.equal(validVoiceSettings({ muteUntil: -1 }).muteUntil, -1);
assert.equal(validVoiceSettings({ muteUntil: 12345 }).muteUntil, 12345);
assert.deepEqual(validVoiceSettings({ enabled: true, deviceId: "abc" }), { enabled: true, deviceId: "abc", deviceLabel: "", muteUntil: 0, strictness: "normal" });

const on = { enabled: true, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal" as const };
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
  const off = { enabled: false, deviceId: "", deviceLabel: "", muteUntil: -1, strictness: "normal" as const };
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
console.log("voiceListen.check ok");
