import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { LocalSpeechStatus } from "../lib/localSpeech";

// Fixed code and arguments only; neither meeting text nor renderer input is executable.
const WORKER = String.raw`
import os, sys, json, io, base64
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_DISABLE_XET"] = "1"
from faster_whisper import WhisperModel
root = sys.argv[2]
if sys.argv[1] == "setup":
    from huggingface_hub import snapshot_download
    snapshot_download("mobiuslabsgmbh/faster-whisper-large-v3-turbo", revision="0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf", local_dir=root, allow_patterns=["config.json", "model.bin", "tokenizer.json", "vocabulary.*", "preprocessor_config.json"])
    # Readiness includes decoding, so incompatible audio dependencies fail setup.
    import wave
    from faster_whisper.audio import decode_audio
    probe = io.BytesIO()
    with wave.open(probe, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\x00\x00" * 1600)
    probe.seek(0)
    decode_audio(probe)
model = WhisperModel(root, device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True)
if sys.argv[1] == "setup":
    print(json.dumps({"ready": True}))
else:
    request = json.load(sys.stdin)
    segments, info = model.transcribe(io.BytesIO(base64.b64decode(request["audio"])), language=request.get("language") or None, beam_size=5, vad_filter=True, vad_parameters={"threshold": 0.15, "min_speech_duration_ms": 100, "min_silence_duration_ms": 500}, temperature=0, condition_on_previous_text=False)
    timed = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segments]
    print(json.dumps({"text": " ".join(t["text"] for t in timed), "segments": timed}, ensure_ascii=False))
`;

export class LocalSpeech {
  private root: string;
  private current: LocalSpeechStatus;
  private setupJob?: Promise<LocalSpeechStatus>;
  private controllers = new Set<AbortController>();
  constructor(dir: string, private changed: () => void) {
    this.root = path.join(dir, "local-speech", "faster-whisper-small-v1");
    let compatible = false;
    try { compatible = JSON.parse(fs.readFileSync(path.join(this.root, "ready-turbo-v1.json"), "utf8")).version === 3; } catch { /* First setup or incomplete readiness marker. */ }
    this.current = compatible && [this.python, ...["model.bin", "tokenizer.json", "config.json"].map((file) => path.join(this.root, "model-turbo-v1", file))].every((file) => fs.existsSync(file))
      ? { phase: "ready", message: "Ready · faster-whisper large-v3-turbo · CPU · local audio" }
      : { phase: "missing", message: "One-time setup needs Python 3.11+ and downloads faster-whisper plus the large-v3-turbo speech model (about 1.6 GB)." };
  }
  private get python() { return path.join(this.root, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"); }
  status(): LocalSpeechStatus { return { ...this.current }; }
  private update(phase: LocalSpeechStatus["phase"], message: string) { this.current = { phase, message }; this.changed(); }
  private run(exe: string, args: string[], input = "", signal?: AbortSignal, offline = false, timeout = 600_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(exe, args, { windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", ...(offline ? { HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1" } : {}) } });
      let output = "", errors = "", failure: Error | undefined;
      let terminating = false;
      const terminate = () => {
        if (terminating) return; terminating = true;
        // Windows venv launchers start a second Python process. Stop our whole tree.
        if (process.platform === "win32" && child.pid) {
          const killer = spawn(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", shell: false });
          killer.on("error", () => child.kill());
        } else child.kill();
      };
      const abort = () => { failure = Error("Local transcription or setup stopped."); terminate(); };
      const timer = setTimeout(() => { failure = Error("Local speech timed out. Retry; saved audio is retained."); terminate(); }, timeout);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      child.stdout.on("data", (data: string) => { output += data; if (output.length > 2_000_000) { failure = Error("Local speech output exceeded its limit."); terminate(); } });
      child.stderr.on("data", (data: string) => { errors = (errors + data).slice(-4000); });
      child.once("error", (e) => { cleanup(); reject(e); });
      child.once("close", (code) => { cleanup(); if (failure) reject(failure); else if (code !== 0) reject(Error(errors.trim().slice(-1200) || "Local speech process failed.")); else resolve(output.trim()); });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }
  setup(): Promise<LocalSpeechStatus> {
    if (this.setupJob) return this.setupJob;
    if (this.current.phase === "ready") return Promise.resolve(this.status());
    this.setupJob = this.install().finally(() => { this.setupJob = undefined; });
    return this.setupJob;
  }
  private async install(): Promise<LocalSpeechStatus> {
    const controller = new AbortController(); this.controllers.add(controller);
    try {
      fs.mkdirSync(this.root, { recursive: true });
      this.update("installing", "Preparing isolated Python environment…");
      if (!fs.existsSync(this.python)) {
        let found = false;
        for (const [exe, prefix] of (process.platform === "win32" ? [["py", ["-3"]], ["python", []]] : [["python3", []]]) as [string, string[]][]) {
          try {
            await this.run(exe, [...prefix, "-c", "import sys; assert sys.version_info >= (3,11)"], "", controller.signal, false, 30_000);
          } catch { controller.signal.throwIfAborted(); continue; }
          await this.run(exe, [...prefix, "-m", "venv", path.join(this.root, "venv")], "", controller.signal);
          found = true; break;
        }
        if (!found) throw Error("Install Python 3.11 or newer with Python added to PATH, then retry setup.");
      }
      this.update("installing", "Installing faster-whisper and its audio decoder…");
      // PyAV 19 removed metadata_errors, still used by faster-whisper 1.2.1.
      await this.run(this.python, ["-m", "pip", "install", "--disable-pip-version-check", "--only-binary=:all:", "--index-url", "https://pypi.org/simple", "faster-whisper==1.2.1", "av==18.1.0"], "", controller.signal);
      this.update("installing", "Downloading and checking the large-v3-turbo speech model…");
      await this.run(this.python, ["-c", WORKER, "setup", path.join(this.root, "model-turbo-v1")], "", controller.signal);
      fs.writeFileSync(path.join(this.root, "ready-turbo-v1.json"), JSON.stringify({ version: 3, at: Date.now(), fasterWhisper: "1.2.1", av: "18.1.0" }));
      this.update("ready", "Ready · faster-whisper large-v3-turbo · CPU · local audio");
    } catch (e) { this.update("error", e instanceof Error ? e.message : "Local speech setup failed. Retry setup."); }
    finally { this.controllers.delete(controller); }
    return this.status();
  }
  /** Text plus timed parts (milliseconds from the start of this clip). */
  async transcribe(audio: string, language: string, signal: AbortSignal): Promise<{ text: string; parts: { startMs: number; endMs: number; text: string }[] }> {
    signal.throwIfAborted();
    if (this.current.phase !== "ready") throw Error("Set up faster-whisper in the Transcript section first.");
    if (typeof audio !== "string" || !audio.length || audio.length > 28_000_000) throw Error("Invalid local audio segment.");
    const controller = new AbortController(); this.controllers.add(controller);
    try {
      const result = JSON.parse(await this.run(this.python, ["-c", WORKER, "transcribe", path.join(this.root, "model-turbo-v1")], JSON.stringify({ audio, language: /^[a-z]{2}$/i.test(language) ? language.toLowerCase() : null }), AbortSignal.any([signal, controller.signal]), true));
      if (typeof result.text !== "string") throw Error("Local speech returned an invalid transcript.");
      const ms = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 1000) : undefined;
      const parts = (Array.isArray(result.segments) ? result.segments as Record<string, unknown>[] : []).flatMap((p) => {
        const startMs = ms(p?.start), endMs = ms(p?.end), text = typeof p?.text === "string" ? p.text.trim() : "";
        return text && startMs !== undefined && endMs !== undefined && endMs >= startMs ? [{ startMs, endMs, text }] : [];
      });
      return { text: result.text.trim(), parts };
    } finally { this.controllers.delete(controller); }
  }
  stop() { for (const c of this.controllers) c.abort(); }
}
