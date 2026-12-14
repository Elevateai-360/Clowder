/** Process-boundary checks; no downloads or microphone access. Bundle for Node. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import * as childProcess from "node:child_process";
import { createRequire } from "node:module";
import { LocalSpeech } from "./localSpeech";

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-local-speech-check-"));
  const root = path.join(dir, "local-speech", "faster-whisper-small-v1");
  const native = createRequire(path.join(dir, "check.cjs"))("node:child_process") as typeof childProcess;
  const original = native.spawn;
  let missing = true, hold = false, active: EventEmitter | undefined;
  const calls: { args: string[]; options: childProcess.SpawnOptions; input: string }[] = [];
  native.spawn = ((_exe: string, args: string[], options: childProcess.SpawnOptions) => {
    const call = { args, options, input: "" }; calls.push(call);
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: Writable; pid: number; kill(): boolean };
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 123456;
    child.kill = () => { queueMicrotask(() => child.emit("close", 1)); return true; };
    child.stdin = new Writable({ write(data, _encoding, done) { call.input += data.toString(); done(); } });
    queueMicrotask(() => {
      if (args.includes("/T")) { active?.emit("close", 1); child.emit("close", 0); return; }
      if (missing) { child.emit("error", Error("fixture: Python missing")); child.emit("close", 1); return; }
      if (args.includes("venv")) {
        const python = path.join(root, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
        fs.mkdirSync(path.dirname(python), { recursive: true }); fs.writeFileSync(python, "fixture");
      }
      if (args.includes("setup")) {
        fs.mkdirSync(path.join(root, "model-turbo-v1"), { recursive: true });
        for (const file of ["model.bin", "tokenizer.json", "config.json"]) fs.writeFileSync(path.join(root, "model-turbo-v1", file), "fixture");
      }
      if (args.includes("transcribe")) {
        if (hold) { active = child; return; }
        child.stdout.write(JSON.stringify({ text: "Maya will send the report.", segments: [{ start: 1.2, end: 2.5, text: "Maya will send" }, { start: 2.5, end: 3.0004, text: " the report. " }, { start: 3.1, end: 3.2, text: "  " }] }));
      }
      child.emit("close", 0);
    });
    return child;
  }) as unknown as typeof native.spawn;
  const engine = new LocalSpeech(dir, () => {});
  try {
    assert.equal(engine.status().phase, "missing");
    const failed = await engine.setup(); assert.equal(failed.phase, "error"); assert.match(failed.message, /Install Python/);
    missing = false;
    const first = engine.setup(); assert.equal(engine.setup(), first, "setup clicks share one job");
    assert.equal((await first).phase, "ready", "setup can be retried after a missing runtime");
    assert.equal(new LocalSpeech(dir, () => {}).status().phase, "ready", "readiness survives restart");
    const install = calls.find((c) => c.args.includes("pip"))!;
    assert.ok(install.args.includes("av==18.1.0"), "decoder must remain compatible with faster-whisper");
    assert.deepEqual(await engine.transcribe("YQ==", "en; arbitrary code", new AbortController().signal), { text: "Maya will send the report.", parts: [{ startMs: 1200, endMs: 2500, text: "Maya will send" }, { startMs: 2500, endMs: 3000, text: "the report." }] }, "timed segments come back in milliseconds, blanks dropped");
    const speech = calls.find((c) => c.args.includes("transcribe"))!;
    assert.equal(speech.options.shell, false);
    assert.equal(speech.options.env?.HF_HUB_OFFLINE, "1", "transcription must not download or upload");
    assert.deepEqual(JSON.parse(speech.input), { audio: "YQ==", language: null }, "untrusted input is JSON data");
    assert.ok(speech.args.some((a) => a.includes('"threshold": 0.15')), "quiet call speech uses the tested sensitive detector");
    assert.ok(speech.args.some((a) => a.includes('temperature=0')), "decoding is deterministic");
    await engine.transcribe("YQ==", "EN", new AbortController().signal);
    assert.equal(JSON.parse(calls.filter((c) => c.args.includes("transcribe")).at(-1)!.input).language, "en", "explicit English reaches the local model");
    hold = true; const controller = new AbortController();
    const job = engine.transcribe("YQ==", "", controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 0)); controller.abort();
    await assert.rejects(job, /stopped/);
    if (process.platform === "win32") assert.ok(calls.some((c) => c.args.includes("/T")), "cancel stops the Windows launcher tree");
    fs.unlinkSync(path.join(root, "model-turbo-v1", "model.bin"));
    assert.equal(new LocalSpeech(dir, () => {}).status().phase, "missing", "incomplete model cannot claim ready");
    console.log("Local speech checks passed: setup failure/retry, single setup job, persistent readiness, compatible decoder, offline JSON boundary, cancellation, missing model.");
  } finally { engine.stop(); native.spawn = original; fs.rmSync(dir, { recursive: true, force: true }); }
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
