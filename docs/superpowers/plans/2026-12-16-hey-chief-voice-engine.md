# Hey Chief, Plan 1: Voice Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With "Listen for 'Hey Chief'" on, saying "Hey Chief, …" anywhere in the room shows the transcribed request in Settings → Voice, fully offline, and the packaged Windows app ships the native engine.

**Architecture:** A hidden, never-shown window records the mic (getUserMedia + AudioWorklet, 16 kHz mono, 100 ms frames) and streams frames over a MessagePort to an Electron utility process. The utility process runs sherpa-onnx-node: keyword spotter → Silero VAD collection → Parakeet transcription, all behind a pure `Pipeline` class. The main process (`voiceListen.ts`) owns settings, model download, start/stop, mute, lock handling, and forwards results to the page.

**Tech Stack:** Electron 38 (utilityProcess, MessageChannelMain, powerMonitor, globalShortcut), sherpa-onnx-node 2.0.4, TypeScript, React, esbuild check scripts.

**Spec:** `docs/superpowers/specs/2026-12-16-hey-chief-voice-design.md` (this plan covers build-order step 1 and the Windows half of step 6). Plans 2–6 (Chief conversation, spoken approvals, screen lease, voiceprint, thresholds) are written after this one ships.

## Global Constraints

- Setting label, exact: **Listen for "Hey Chief"**; description, exact: "Your Chief listens for "Hey Chief" and does what you ask. Always asks before sending, deleting or paying. Audio never leaves this PC."
- Off by default. Nothing opens the microphone unless `enabled` is true, models are ready, and it isn't muted or locked.
- No audio is written to disk or leaves the utility process; only text goes out.
- sherpa-onnx-node pinned to `2.0.4`. Every call that returns audio or embeddings passes `false` for `enableExternalBuffer` (Electron's memory cage rejects external buffers).
- Keyword spotter: `maxActivePaths: 16`, `keywordsScore: 1.5`, `keywordsThreshold: 0.25`, two keyword lines, exactly:
  `▁HE Y ▁CHI E F :1.5 #0.25 @HEY_CHIEF` and `▁HE Y ▁C HE F :1.5 #0.25 @HEY_CHIEF`.
- VAD: Silero, `minSilenceDuration 0.6`, `minSpeechDuration 0.25`, `maxSpeechDuration 12`, window 512. A request ends after **1.5 s** of quiet, or **20 s** total; a wake with no speech gives up after **8 s**. Ignore the spotter while Clowder speaks and **300 ms** after. Follow-up window **8 s**.
- Parakeet TDT 0.6B v2 int8, `modelType: "nemo_transducer"`, `greedy_search`, `numThreads: 4`. Files and checksums in Task 3.
- Keyword spotter and VAD models (5.9 MB) ship in the app under `build/voice-models/`; Parakeet (661 MB) downloads on first enable into `userData/voice-models/parakeet-tdt-0.6b-v2-int8/`.
- Settings file `userData/voice-listen.json`. Mute shortcut `Ctrl+Alt+M` (`Cmd+Alt+M` on macOS).
- Typecheck with `npx tsc -p tsconfig.json --noEmit` (never emit; stray .js shadows .ts). Check scripts: `npx esbuild <file> --bundle --platform=node --outfile=node_modules/.cache/<name>.cjs && node node_modules/.cache/<name>.cjs`. Keep files LF.
- UI follows the existing Tailwind patterns in `src/components` (this repo has no shadcn layer); motion uses the transitions.dev recipes from `C:\Users\ANIL B\transitions\` (copy, don't link).
- Work on a new branch `feat/hey-chief-voice`. Commit steps run only after the user has OK'd committing; never stage `supabase/functions/contact/index.ts`.
- Never commit the user's own voice recordings. Fixtures are the synthetic clips only.

## Review Focus

1. **No microphone, or it's unplugged while listening**: status becomes an error with "No microphone found…" and nothing crashes; plugging it back and toggling resumes. Test in Task 6 (capture error → status) and Task 7.
2. **Mic permission denied** (Windows privacy setting or macOS prompt refused): clear message pointing to the OS setting, toggle stays on but phase `error`. Test in Task 6.
3. **Download interrupted or corrupted** (network drop, app quit mid-download, disk full): `.part` file removed, checksum mismatch never marks models ready, retry works. Test in Task 3.
4. **Utility process crashes** (bad model file, native fault): main restarts it at most 3 times in 1 minute, then shows an error instead of looping. Test in Task 6.
5. **Turning it off really releases the mic** (Windows mic-in-use indicator clears within 1 s; capture window and worker are gone). Manual check in Tasks 7 and 8.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/host/voice/pipeline.ts` (new) | Pure request pipeline: wake → collect → transcribe, timers, speaking/echo mute, follow-up window. No Electron, no sherpa. |
| `src/host/voice/pipeline.check.ts` (new) | Fake-engine tests for the pipeline. |
| `src/host/voice/sherpaEngines.ts` (new) | Real `Spotter`/`Vad`/`Transcriber` built on sherpa-onnx-node. |
| `src/host/voice/sherpaEngines.check.ts` (new) | Runs the synthetic fixtures through the real engines. |
| `src/host/voice/fixtures/*.wav` (new) | The four synthetic spike clips (owner, guest, two near-misses). |
| `src/host/voice/worker.ts` (new) | Utility-process entry: wires the audio port to `Pipeline`, posts events to the parent. Bundled to `electron/voice-worker.cjs`. |
| `src/host/voice/models.ts` (new) | Model file list, readiness check, verified download with progress and cancel. |
| `src/host/voice/models.check.ts` (new) | Download tests against a local HTTP server. |
| `src/host/voiceListen.ts` (new) | Main-process controller: settings, phases, start/stop worker + capture window, mute, lock, shortcut, crash restarts. |
| `src/host/voiceListen.check.ts` (new) | Settings validation, phase rules, restart limits. |
| `electron/voice-capture.html`, `voice-capture.js`, `voice-worklet.js`, `voice-capture-preload.cjs` (new) | The hidden mic window. |
| `build/voice-models/` (new) | Bundled keyword spotter + VAD models and their licences. |
| `src/components/VoiceSection.tsx` (new) | Settings → Voice page. |
| `src/components/ListeningDot.tsx` (new) | Title-bar dot and its mute menu. |
| Modify: `scripts/build-host.mjs`, `package.json`, `src/host/index.ts`, `electron/main.cjs`, `electron/preload.cjs`, `src/desktop.d.ts`, `src/components/SettingsPanel.tsx`, `src/components/WindowFrameBar.tsx`, `docs/code-map.md`, `docs/features.md`, `docs/todo.md` | Wiring. |

---

### Task 1: The pipeline (pure logic)

**Files:**
- Create: `src/host/voice/pipeline.ts`
- Test: `src/host/voice/pipeline.check.ts`

**Interfaces:**
- Produces:
  ```ts
  export const SAMPLE_RATE = 16000;
  export const FRAME = 1600; // 100 ms
  export interface Spotter { accept(frame: Float32Array): boolean; reset(): void }
  export interface Vad { accept(frame: Float32Array): Float32Array[]; speaking(): boolean; reset(): void }
  export interface Transcriber { transcribe(audio: Float32Array): string }
  export interface Engines { spotter: Spotter; vad: Vad; transcriber: Transcriber }
  export type PipelineEvent =
    | { kind: "wake" }
    | { kind: "heard"; text: string; seconds: number; followUp: boolean }
    | { kind: "nothing"; followUp: boolean };
  export interface PipelineTimes { quietMs: number; maxMs: number; noSpeechMs: number; followUpMs: number; echoTailMs: number }
  export const DEFAULT_TIMES: PipelineTimes; // 1500, 20000, 8000, 8000, 300
  export function stripWake(text: string): string;
  export class Pipeline {
    constructor(engines: Engines, now: () => number, times?: PipelineTimes);
    push(frame: Float32Array): PipelineEvent[];
    setSpeaking(on: boolean): void;
    openFollowUp(): void;
  }
  ```

- [ ] **Step 1: Write the failing tests** in `pipeline.check.ts` with a fake clock and fake engines (spotter fires on a frame whose first sample is `9`; VAD returns a queued segment per frame and reports `speaking()` from a flag; transcriber returns `"Hey Chief, " + segmentLengthInFrames`). Cases, each an `assert`:
  - wake, then one 3 s segment, then 1.5 s of quiet frames → events `wake` then `heard` with `followUp: false`, `seconds` 3.0, text without the wake phrase.
  - two segments 1.0 s apart → one `heard` with both joined (no event at the gap).
  - segment then only 1.4 s quiet → no `heard` yet; at 1.5 s → `heard`.
  - continuous speech parts for 20 s → `heard` at 20 s even while `speaking()` is true.
  - wake then 8 s without speech → `nothing` with `followUp: false`.
  - `setSpeaking(true)`: a wake frame is ignored; after `setSpeaking(false)`, a wake frame within 300 ms is ignored, at 301 ms it fires.
  - `openFollowUp()` then a segment and 1.5 s quiet → `heard` with `followUp: true`, no `wake` event; with no speech for 8 s → `nothing` with `followUp: true`.
  - segments that ended before the wake are dropped (not part of the request).
  - `stripWake`: `"Hey Chief, draft an email"` → `"draft an email"`; `"Um hey chief, I want"` → `"I want"`; `"Hey chef. Read it"` → `"Read it"`; `"Hey Chief."` → `""`; `"read my email"` → unchanged.

- [ ] **Step 2: Run to verify it fails**
  Run: `npx esbuild src/host/voice/pipeline.check.ts --bundle --platform=node --outfile=node_modules/.cache/pipeline.check.cjs && node node_modules/.cache/pipeline.check.cjs`
  Expected: build error, `pipeline.ts` not found.

- [ ] **Step 3: Implement `Pipeline` and `stripWake` in `pipeline.ts`**
  Two states, `listening` and `collecting { since, parts, lastSpeech, followUp }`. Every frame goes to the VAD; the spotter only sees frames in `listening` when not speaking and past the echo tail. No separate pre-roll: the VAD segment already starts before the wake (in the spike every transcript began with "Hey Chief"). `stripWake` removes a leading filler (`um|uh|ok|okay`) and `hey (chief|chef)` with any following punctuation, case-insensitive. The transcriber runs on the joined parts; `seconds` = samples / 16000, one decimal.

- [ ] **Step 4: Run to verify it passes** (same command). Expected: no output, exit 0.

- [ ] **Step 5: Commit**
  ```bash
  git add src/host/voice/pipeline.ts src/host/voice/pipeline.check.ts
  git commit -m "voice: request pipeline (wake, collect, follow-up) with fake-engine checks"
  ```

### Task 2: Real engines on sherpa-onnx-node, with bundled small models

**Files:**
- Create: `src/host/voice/sherpaEngines.ts`, `src/host/voice/sherpaEngines.check.ts`, `src/host/voice/fixtures/{owner,guest,near-chef,near-cheering}.wav`, `build/voice-models/kws/{encoder,decoder,joiner}.int8.onnx`, `build/voice-models/kws/tokens.txt`, `build/voice-models/silero_vad.onnx`, `build/voice-models/LICENSES.md`
- Modify: `package.json` (dependency `"sherpa-onnx-node": "2.0.4"`)

**Interfaces:**
- Consumes: `Spotter`, `Vad`, `Transcriber`, `Engines` from Task 1.
- Produces:
  ```ts
  export interface EngineDirs { bundled: string; parakeet: string } // bundled = build/voice-models (dev) or resources/voice-models (packaged)
  export function createEngines(dirs: EngineDirs, scratch: string): Engines; // scratch: writable dir for keywords.txt
  ```

- [ ] **Step 1: Copy the models and fixtures.** From the spike folder (`…/chat-scratch/b6805bf0431ffb69ec2896c819c7fcb2/voice-spike/`): KWS `*-epoch-12-avg-2-chunk-16-left-64.int8.onnx` renamed to `encoder|decoder|joiner.int8.onnx`, `tokens.txt`, `silero_vad.onnx`; `selftest/case0..3.wav` → `owner, guest, near-chef, near-cheering`. Expected SHA-256 after copying:
  encoder `1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678`, decoder `e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a`, joiner `eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c`, tokens `fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53`, silero `9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6`. `LICENSES.md`: the keyword spotter (k2-fsa/sherpa-onnx, zipformer gigaspeech 3.3M 2024-01-01, Apache-2.0) and Silero VAD (snakers4/silero-vad, MIT), each with its licence text. Run `npm install sherpa-onnx-node@2.0.4 --save-exact`.

- [ ] **Step 2: Write the failing test** `sherpaEngines.check.ts`: build `Pipeline` with `createEngines({ bundled: "build/voice-models", parakeet: process.env.PARAKEET_DIR })`, feed each fixture in 1600-sample frames followed by 2.5 s of zeros, using a clock that advances 100 ms per frame. Assert:
  - `owner.wav` and `guest.wav` each give exactly one `heard`, and its text, lower-cased with punctuation removed, contains `draft an email to hr asking for my last three`.
  - `near-chef.wav` and `near-cheering.wav` give no `wake`.
  - the same `owner.wav` with 1.0 s of zeros spliced in at 1.2 s still gives exactly one `heard` containing `asking for my last three`.
  - If `PARAKEET_DIR` is unset, print `skipped: set PARAKEET_DIR` and exit 0.

- [ ] **Step 3: Run to verify it fails.** Run: `PARAKEET_DIR="<spike>/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8" npx esbuild src/host/voice/sherpaEngines.check.ts --bundle --platform=node --external:sherpa-onnx-node --outfile=node_modules/.cache/engines.check.cjs && node node_modules/.cache/engines.check.cjs`. Expected: build error, module not found.

- [ ] **Step 4: Implement `createEngines`.** `KeywordSpotter` with the Global Constraints settings and `keywordsFile` written to `scratch/keywords.txt`; `Vad` with the VAD constants and `bufferSizeInSeconds: 30`, whose `accept` feeds 512-sample windows and drains finished segments (copying samples); `OfflineRecognizer` for Parakeet. `readWave`, `compute`, segment access all with external buffers off.

- [ ] **Step 5: Run to verify it passes** (same command). Expected: exit 0, no assertion errors.

- [ ] **Step 6: Commit**
  ```bash
  git add package.json package-lock.json build/voice-models src/host/voice/sherpaEngines.ts src/host/voice/sherpaEngines.check.ts src/host/voice/fixtures
  git commit -m "voice: sherpa-onnx engines with bundled keyword spotter and VAD models"
  ```

### Task 3: Parakeet download

**Files:**
- Create: `src/host/voice/models.ts`, `src/host/voice/models.check.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ModelFile { name: string; url: string; size: number; sha256: string }
  export const PARAKEET_FILES: ModelFile[];
  export const PARAKEET_BYTES: number; // sum of sizes
  export function parakeetDir(userData: string): string; // <userData>/voice-models/parakeet-tdt-0.6b-v2-int8
  export function modelsReady(dir: string): boolean;     // every file present at its size and `.verified` exists
  export async function downloadModels(dir: string, files: ModelFile[], onProgress: (fraction: number) => void, signal: AbortSignal): Promise<void>;
  ```
  Files, all at `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/<name>`:
  `encoder.int8.onnx` 652282309 `92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b`;
  `decoder.int8.onnx` 7257753 `4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41`;
  `joiner.int8.onnx` 1739080 `77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428`;
  `tokens.txt` 9384 `ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d`.

- [ ] **Step 1: Write the failing tests** with a local `http.createServer` serving small files (one served correctly, one with a wrong body, one that drops the connection halfway):
  - good files → resolves, `modelsReady` true, progress values are non-decreasing and end at `1`.
  - wrong checksum → rejects with a message containing `didn't match`; no `<name>` and no `<name>.part` left; `modelsReady` false.
  - dropped connection → rejects; retrying with the server fixed succeeds.
  - abort mid-download → rejects with `AbortError`; `.part` removed.
  - an already-verified file is not downloaded again (server hit count unchanged).
  - `PARAKEET_BYTES === 661288526`.

- [ ] **Step 2: Run to verify it fails.** `npx esbuild src/host/voice/models.check.ts --bundle --platform=node --outfile=node_modules/.cache/models.check.cjs && node node_modules/.cache/models.check.cjs` → module not found.

- [ ] **Step 3: Implement.** Stream each file with `fetch` to `<name>.part` while hashing with `crypto.createHash("sha256")`; on match rename to `<name>`, else delete and throw `Error("The download of <name> didn't match. Try again.")`. Write `.verified` only after every file passes. Progress = bytes done / total bytes.

- [ ] **Step 4: Run to verify it passes.** Expected: exit 0.

- [ ] **Step 5: Commit**
  ```bash
  git add src/host/voice/models.ts src/host/voice/models.check.ts
  git commit -m "voice: verified Parakeet model download with progress and cancel"
  ```

### Task 4: Utility-process worker and the build

**Files:**
- Create: `src/host/voice/worker.ts`, `src/host/voice/worker.check.cjs` (Electron harness)
- Modify: `scripts/build-host.mjs`

**Interfaces:**
- Consumes: `Pipeline` (Task 1), `createEngines`, `EngineDirs` (Task 2).
- Produces the parent ⇄ worker protocol (exported as types from `worker.ts`):
  ```ts
  export type ToWorker =
    | { type: "init"; dirs: EngineDirs; scratch: string } // with the audio MessagePort in ports[0]
    | { type: "speaking"; on: boolean }
    | { type: "follow-up" };
  export type FromWorker =
    | { type: "ready" }
    | { type: "wake" }
    | { type: "heard"; text: string; seconds: number; followUp: boolean }
    | { type: "nothing"; followUp: boolean }
    | { type: "error"; message: string };
  ```
  Audio port messages: one `Float32Array` of 1600 samples per message (transferred).

- [ ] **Step 1: Add the worker bundle** to `build-host.mjs`: a second `build()` for `src/host/voice/worker.ts` → `electron/voice-worker.cjs`, same options, `external: ["electron", "sherpa-onnx-node"]`. Add `"sherpa-onnx-node"` to the host bundle's `external` list too.

- [ ] **Step 2: Write the failing harness** `worker.check.cjs`, run by Electron's main process: `utilityProcess.fork("electron/voice-worker.cjs")`, a `MessageChannelMain` whose `port1` gets the `owner.wav` frames then 2.5 s of zeros, `init` with `port2`. Assert it receives `ready`, then `wake`, then `heard` whose text contains `draft an email`; write `PASS` or the failure to the file in `TK_OUT`, then `app.quit()`.

- [ ] **Step 3: Run to verify it fails.** `npm run build:host`, then from Git Bash: `env -u ELECTRON_RUN_AS_NODE PARAKEET_DIR=… TK_OUT="$(cygpath -aw node_modules/.cache)\\worker.txt" node_modules/electron/dist/electron.exe --no-sandbox src/host/voice/worker.check.cjs; cat node_modules/.cache/worker.txt` → fails (worker missing).

- [ ] **Step 4: Implement `worker.ts`.** On `init`: create engines (post `error` with the message and exit 1 if it throws), make a `Pipeline` with `Date.now`, post `ready`, then for each audio message `push` and post each event. `speaking` → `setSpeaking`; `follow-up` → `openFollowUp`.

- [ ] **Step 5: Run to verify it passes.** Expected: `PASS`.

- [ ] **Step 6: Commit**
  ```bash
  git add src/host/voice/worker.ts src/host/voice/worker.check.cjs scripts/build-host.mjs
  git commit -m "voice: utility-process worker bundle and Electron harness"
  ```

### Task 5: Hidden mic window

**Files:**
- Create: `electron/voice-capture.html`, `electron/voice-capture.js`, `electron/voice-worklet.js`, `electron/voice-capture-preload.cjs`

**Interfaces:**
- Produces (used by Task 6):
  - The window is loaded as `file://…/electron/voice-capture.html?device=<deviceId or empty>` (a `file://` URL, so the existing microphone permission handler in `electron/main.cjs` allows it).
  - Preload receives `ipcRenderer.on("voice:port", (e) => window.postMessage("voice:port", "*", e.ports))` and exposes `window.voiceCapture = { started(): void, failed(reason: "no-device" | "denied" | "other", message: string): void }` → IPC `voice:capture-started` / `voice:capture-failed`.
  - The page sends one 1600-sample `Float32Array` per message on the port (transfer the buffer).

- [ ] **Step 1: Implement the page.** `getUserMedia({ audio: { deviceId: device ? { exact: device } : undefined, channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true } })`; `new AudioContext({ sampleRate: 16000 })`; `audioWorklet.addModule("voice-worklet.js")`; the worklet accumulates 128-sample render quanta into 1600-sample frames and posts them to the page, which forwards them on the port. Map `NotFoundError`/`OverconstrainedError` → `no-device`, `NotAllowedError` → `denied`. The track's `ended` event → `failed("no-device", …)`. CSP meta: `default-src 'none'; script-src 'self'`.

- [ ] **Step 2: Manual check.** Temporarily open it visible from a scratch Electron script with the preload and log frames per second in the page console: expect 10 per second, and `failed("no-device")` when the headset is unplugged. Don't commit the scratch script.

- [ ] **Step 3: Commit**
  ```bash
  git add electron/voice-capture.html electron/voice-capture.js electron/voice-worklet.js electron/voice-capture-preload.cjs
  git commit -m "voice: hidden mic capture window (AudioWorklet, 16 kHz frames)"
  ```

### Task 6: Main-process controller

**Files:**
- Create: `src/host/voiceListen.ts`, `src/host/voiceListen.check.ts`
- Modify: `src/host/index.ts`, `electron/main.cjs`, `electron/preload.cjs`, `src/desktop.d.ts`

**Interfaces:**
- Consumes: `FromWorker`/`ToWorker` (Task 4), `parakeetDir`/`modelsReady`/`downloadModels`/`PARAKEET_FILES` (Task 3), the capture window contract (Task 5).
- Produces:
  ```ts
  export interface VoiceListenSettings { enabled: boolean; deviceId: string; muteUntil: number } // muteUntil: 0 = not muted, -1 = until unmuted, else epoch ms
  export type VoiceListenPhase = "off" | "needs-models" | "downloading" | "starting" | "listening" | "muted" | "locked" | "error";
  export interface VoiceListenStatus { phase: VoiceListenPhase; message: string; progress?: number; mutedUntil?: number }
  export interface VoiceHeard { text: string; seconds: number; followUp: boolean; at: number }
  export function validVoiceSettings(raw: unknown): VoiceListenSettings;
  export function listenPhase(s: VoiceListenSettings, env: { modelsReady: boolean; downloading: boolean; locked: boolean; failed: string | null; running: boolean; now: number }): VoiceListenPhase;
  export class RestartBudget { constructor(max: number, windowMs: number, now: () => number); allow(): boolean }
  export function initVoiceListen(deps: { dir: string; bundledModels: string; onStatus: (s: VoiceListenStatus) => void; onHeard: (h: VoiceHeard) => void; setTray: (listening: boolean) => void }): void;
  export function voiceListenStatus(): VoiceListenStatus;
  export function voiceListenSettings(): VoiceListenSettings;
  export async function setVoiceListenSettings(patch: Partial<VoiceListenSettings>): Promise<VoiceListenStatus>;
  export function muteVoiceListen(minutes: number | "forever" | "unmute"): void;
  export function cancelVoiceDownload(): void;
  export function setVoiceSpeaking(on: boolean): void; // used by Plan 2
  export function openVoiceFollowUp(): void;            // used by Plan 2
  export function stopVoiceListen(): void;
  ```
  IPC (preload `window.desktop.voiceListen`): `get() → {settings, status}`, `set(patch) → status`, `mute(minutes | "forever" | "unmute")`, `cancelDownload()`, `onStatus(cb) → off`, `onHeard(cb) → off`; channels `voice-listen:get|set|mute|cancel`, pushes `voice-listen:status` and `voice-listen:heard`.

- [ ] **Step 1: Write the failing tests** in `voiceListen.check.ts`:
  - `validVoiceSettings({})` → `{ enabled: false, deviceId: "", muteUntil: 0 }`; non-boolean `enabled`, non-string `deviceId`, `muteUntil` of `"x"` or `-5` fall back to defaults; `-1` is kept.
  - `listenPhase`: disabled → `off`; enabled + not ready + not downloading → `needs-models`; downloading → `downloading`; ready + `locked` → `locked`; `muteUntil` in the future or `-1` → `muted`; `muteUntil` in the past → the listening path; `failed` set → `error`; ready, unmuted, not running → `starting`; running → `listening`. Precedence: off > error > downloading > needs-models > locked > muted > starting/listening.
  - `RestartBudget(3, 60000)`: allows 3, refuses the 4th within a minute, allows again after the window.

- [ ] **Step 2: Run to verify it fails.** `npx esbuild src/host/voiceListen.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/voiceListen.check.cjs && node node_modules/.cache/voiceListen.check.cjs` → module not found.

- [ ] **Step 3: Implement the pure parts** (`validVoiceSettings`, `listenPhase`, `RestartBudget`) and run the check until it passes.

- [ ] **Step 4: Implement the controller.** `setVoiceListenSettings` with `enabled: true` starts the download when models aren't ready (progress to `onStatus`; when done, it goes on to start). Starting = `utilityProcess.fork(electron/voice-worker.cjs)` + hidden `BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: { preload: voice-capture-preload.cjs, backgroundThrottling: false, sandbox: true, contextIsolation: true } })` + `MessageChannelMain` (one port to the worker in `init`, the other to the window via `voice:port`). Phase `listening` once both `ready` and `voice:capture-started` have arrived. Stopping destroys the window and kills the worker. Worker `exit` while running → restart if `RestartBudget(3, 60000).allow()`, else phase `error` "Voice listening stopped after repeated errors. Turn it off and on to retry." Capture `failed`: `no-device` → "No microphone found. Plug one in or pick another in Settings → Voice."; `denied` → "Clowder isn't allowed to use the microphone. Allow it in Windows Settings → Privacy & security → Microphone." (macOS: "System Settings → Privacy & Security → Microphone"). `powerMonitor` `lock-screen`/`suspend` stop it and set `locked`; `unlock-screen`/`resume` start it again. A mute timer restarts listening when `muteUntil` passes. `globalShortcut` `CommandOrControl+Alt+M`, registered while enabled, toggles `"forever"`/`"unmute"`. `setTray(phase === "listening")`. Save settings to `voice-listen.json` on every change.

- [ ] **Step 5: Wire it.** In `src/host/index.ts` (next to `initTakeover`, skipped when `worker`): `initVoiceListen({ dir, bundledModels: app.isPackaged ? path.join(process.resourcesPath, "voice-models") : path.join(appRoot, "build", "voice-models"), onStatus: s => broadcast("voice-listen:status", s), onHeard: h => broadcast("voice-listen:heard", h), setTray })`; the four IPC handlers; `stopVoiceListen()` on quit. In `electron/main.cjs`, pass a `setTrayListening(on)` into `registerHost` that sets the tray tooltip to `Clowder is listening for "Hey Chief"` / `Clowder is running` when a tray exists. Preload + `src/desktop.d.ts` types matching the IPC above.

- [ ] **Step 6: Verify.** `npx tsc -p tsconfig.json --noEmit` passes; the check passes; `npm run build:host` succeeds.

- [ ] **Step 7: Commit**
  ```bash
  git add src/host/voiceListen.ts src/host/voiceListen.check.ts src/host/index.ts electron/main.cjs electron/preload.cjs src/desktop.d.ts
  git commit -m "voice: main-process controller (settings, download, start/stop, mute, lock, restarts)"
  ```

### Task 7: Settings → Voice page and the listening dot

**Files:**
- Create: `src/components/VoiceSection.tsx`, `src/components/ListeningDot.tsx`, `src/components/voiceSection.check.tsx`
- Modify: `src/components/SettingsPanel.tsx` (GROUPS "AI & agents": `{ id: "voice", label: "Voice", icon: Mic }` after "Features"; `case "voice": return <VoiceSection />;`), `src/components/WindowFrameBar.tsx`

**Interfaces:**
- Consumes: `window.desktop.voiceListen` (Task 6).
- Produces: `export function VoiceSection(): JSX.Element`; `export function VoiceCard(props: { settings: VoiceListenSettings; status: VoiceListenStatus; heard: VoiceHeard[]; devices: { id: string; label: string }[]; onChange(patch: Partial<VoiceListenSettings>): void; onCancel(): void; onMute(m: number | "forever" | "unmute"): void }): JSX.Element` (pure, for the check); `export function ListeningDot(): JSX.Element | null`.

- [ ] **Step 1: Write the failing check** `voiceSection.check.tsx` with `renderToStaticMarkup(<VoiceCard …/>)`:
  - phase `off`: contains `Listen for &quot;Hey Chief&quot;`, the exact description from Global Constraints, and a switch with `aria-checked="false"`.
  - phase `downloading`, progress 0.42: contains `42%`, `661 MB`, and a `Cancel` button.
  - phase `listening` with two heard items: shows both texts, newest first, and `Try it: say "Hey Chief, what time is it?"`.
  - phase `error` with a message: the message is shown with `role="alert"`.
  - phase `muted` with `mutedUntil: -1`: contains `Muted until you unmute` and an `Unmute` button.

- [ ] **Step 2: Run to verify it fails.** `npx esbuild src/components/voiceSection.check.tsx --bundle --platform=node --outfile=node_modules/.cache/voiceSection.check.cjs && node node_modules/.cache/voiceSection.check.cjs` → module not found.

- [ ] **Step 3: Implement `VoiceCard` and `VoiceSection`.** The card follows the Row/pill styles in `SettingsPanel.tsx` and the take-over `TakeoverSetting`. Below the toggle when on: the status line, the progress bar (transitions.dev number-subtle-change recipe for the percentage), the microphone picker (`navigator.mediaDevices.enumerateDevices()`, `audioinput`, "Default microphone" first), mute buttons (1 hour / Until I unmute), and "Heard" with the last 5 transcripts (in memory only, cleared on reload). The first enable shows a short confirm: the mic stays on while this is on, only "Hey Chief" wakes it, audio isn't kept, and there's a one-time 661 MB download.

- [ ] **Step 4: Implement `ListeningDot`** in `WindowFrameBar.tsx`: visible only while the phase is `listening` or `muted`; a red `#ef4444` dot (grey when muted), `aria-label="Listening for Hey Chief"`; clicking opens a menu (transitions.dev dropdown recipe): Mute for 1 hour / Mute until I unmute (or Unmute) / Turn off.

- [ ] **Step 5: Verify.** The check passes; `npx tsc -p tsconfig.json --noEmit` passes.

- [ ] **Step 6: Manual check in the app** (`npm run desktop` from Windows Terminal, not Orca's terminal): enable → confirm → download progress → "Listening"; say "Hey Chief, what time is it?" → it appears under Heard within ~2.5 s of finishing; unplug the headset → the no-microphone error; Ctrl+Alt+M mutes and the dot turns grey; Win+L then unlock → back to listening; turn off → the Windows mic indicator clears within 1 s.

- [ ] **Step 7: Commit**
  ```bash
  git add src/components/VoiceSection.tsx src/components/ListeningDot.tsx src/components/voiceSection.check.tsx src/components/SettingsPanel.tsx src/components/WindowFrameBar.tsx
  git commit -m "voice: Settings → Voice page and title-bar listening dot"
  ```

### Task 8: Ship it in the Windows build, and docs

**Files:**
- Modify: `package.json` (`build.files`, `build.asarUnpack`, `build.extraResources`, `mac.extendInfo.NSMicrophoneUsageDescription`), `docs/code-map.md`, `docs/features.md`, `docs/todo.md`

- [ ] **Step 1: Packaging config.** `extraResources: [{ "from": "build/voice-models", "to": "voice-models" }]`; make sure `node_modules/sherpa-onnx-node/**` and the matching `node_modules/sherpa-onnx-<platform>-<arch>/**` end up in the app, with `asarUnpack: ["node_modules/sherpa-onnx-*/**"]`; `voice-worker.cjs` and the `voice-capture*` files ship with `electron/**`. Mic text: `Clowder uses the microphone for voice notes, call mode and "Hey Chief".`

- [ ] **Step 2: Build and inspect.** `npm run package:win`, then `npx asar list release/win-unpacked/resources/app.asar | grep -E "voice-worker|voice-capture|sherpa-onnx-node/package.json"` lists all three, and these exist: `release/win-unpacked/resources/app.asar.unpacked/node_modules/sherpa-onnx-win-x64/sherpa-onnx.node`, `…/onnxruntime.dll`, and `release/win-unpacked/resources/voice-models/kws/encoder.int8.onnx`.

- [ ] **Step 3: Run the packaged app** (`release/win-unpacked/Clowder.exe`) and repeat the Task 7 manual check. A "Hey Chief" request shows under Heard.

- [ ] **Step 4: Docs.** `code-map.md` rows for every new file; `features.md` row `Listen for "Hey Chief"` (engine; the Chief conversation comes next); `todo.md` item 10: tick the packaged-build check, add "Plan 1 voice engine implemented, awaiting release", leave Mac unchecked.

- [ ] **Step 5: Commit**
  ```bash
  git add package.json docs/code-map.md docs/features.md docs/todo.md
  git commit -m "voice: ship the engine in the Windows build; docs"
  ```

---

## Self-review notes

- Spec coverage for Plan 1: settings card and first-enable flow (§3) → Task 7; listening dot, mute, shortcut, lock (§3) → Tasks 6–7; capture window, utility process, pipeline, no audio kept (§4) → Tasks 1, 4, 5, 6; model download (§3, §7) → Task 3; packaging (§7, Windows) → Task 8. Deferred by design: voice thread, routing, spoken replies, repeat-back (Plan 2), spoken approvals and always-confirm (Plan 3), screen lease (Plan 4), voiceprint and strictness (Plan 5), the Mac build and thresholds (Plan 6). `setVoiceSpeaking`/`openVoiceFollowUp` exist now so Plan 2 only has to wire them.
- Spec §4 said to keep ~1 s before the wake; the spike showed the VAD segment already includes the wake phrase, so there's no separate pre-roll (Task 1, Step 3).
