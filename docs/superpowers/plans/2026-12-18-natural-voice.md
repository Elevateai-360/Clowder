# Natural voice on this PC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clowder speaks with Supertonic 3 voices made on this PC (Windows), wherever it speaks today, with the Windows voice as fallback.

**Architecture:** A new utility process (speech worker) runs sherpa-onnx `OfflineTts` with Supertonic files downloaded once into `userData/voice-models/supertonic-3-int8/`. The main process owns download, worker lifecycle and IPC (`natural-voice:*`). In the page, `speak()` in `src/lib/voice.ts` routes `natural:<n>` voices to a `NaturalSpeaker` that splits text into pieces, makes them ahead, plays them with Web Audio and falls back to `speechSynthesis`.

**Tech Stack:** Electron 38 utility process, sherpa-onnx-node 2.0.4 (`OfflineTts` with `supertonic` config), Web Audio, React, TypeScript; checks are standalone `*.check.ts` run by `bash .superpowers/all.sh <name>`.

**Spec:** `docs/superpowers/specs/2026-12-18-natural-voice-design.md`

## Global Constraints

- No new npm dependencies; sherpa-onnx-node 2.0.4 as shipped.
- Windows only for now: natural voices hidden on Mac, Linux and the browser build; a stored `natural:<n>` is spoken there with the default voice and kept.
- Voice values: `natural:1` … `natural:10` (sid = n − 1). Default natural voice: `natural:4`.
- Model files from the new public repo `Barry-Anil/clowder-models`, release tag `supertonic-3-int8`, pinned by size and SHA-256. Never the app's download repo `Barry-Anil/tombot`.
- Pieces at most 200 characters; a piece not ready 5 s after it was asked for → fall back for the rest of that reply.
- Worker: 1 thread, loads on first use, closes after 10 minutes unused.
- `speak()` always resolves (finish, stop, error, fallback), never rejects.
- Copy (exact): row title "Natural voice"; hint "Speak with a natural voice made on this computer. Free and private; a one-time 122 MB download."; credit "Uses Supertonic 3 by Supertone" linking to the licence; voice list group "Natural (on this computer)"; options "Natural voice 1" … "Natural voice 10".
- Never ship eSpeak NG data or any GPL code.
- Typecheck with `npx tsc -p tsconfig.json --noEmit` (never an emitting tsc).

## Review Focus

1. Stop (Esc, pill Stop, "Hey Chief, stop", a new reply) while a piece is still being made: no audio may play afterwards, and `speak()` resolves. → Task 5 test "stop while making".
2. An agent set to a natural voice when the model isn't downloaded, was removed, or on a non-Windows build: speaks with the default/remembered voice, nothing silent. → Task 5 test "not ready falls back" and Task 7 test "remove restores".
3. A 4000-character chat reply: no piece over 200 characters, pieces play in order with the next made ahead. → Task 2 test "long text" and Task 5 test "one ahead".
4. The worker dies mid-reply: the reply finishes in the fallback voice, and the next reply starts a fresh worker. → Task 4 test "worker exit".
5. "Hey Chief" ignores its own voice: the speaking flag stays on from the first piece being asked for until the last one ends, including the making gaps. → Task 6 test "speaking spans making".

---

### Task 1: Host the model files and pin them

**Files:**
- Create: `src/host/voice/naturalModels.ts`
- Test: `src/host/voice/naturalModels.check.ts`

**Interfaces:**
- Produces: `SUPERTONIC_FILES: ModelFile[]` (the 9 files, each `{ name, url, size, sha256 }`), `SUPERTONIC_BYTES: number`, `supertonicDir(userData: string): string` → `path.join(userData, "voice-models", "supertonic-3-int8")`. `ModelFile` comes from `src/host/voice/models.ts`.

- [ ] **Step 1: Create the public repo and release (user-approved; confirm once more before running).** From the extracted folder `%LOCALAPPDATA%\clowder-tts-trial\sherpa-onnx-supertonic-3-tts-int8-2026-05-11`: `gh repo create Barry-Anil/clowder-models --public --description "Model files Clowder downloads on demand"`, then `gh release create supertonic-3-int8 -R Barry-Anil/clowder-models --title "Supertonic 3 (int8, sherpa-onnx)" --notes "<source: k2-fsa/sherpa-onnx tts-models sherpa-onnx-supertonic-3-tts-int8-2026-05-11; model OpenRAIL-M, code MIT>"` with the 9 files: `duration_predictor.int8.onnx text_encoder.int8.onnx vector_estimator.int8.onnx vocoder.int8.onnx tts.json unicode_indexer.bin voice.bin LICENSE README.md`. Record each size and `sha256sum`.
- [ ] **Step 2: Write the failing check** `naturalModels.check.ts`: exactly those 9 names; every url starts with `https://github.com/Barry-Anil/clowder-models/releases/download/supertonic-3-int8/` and ends with its name; sizes > 0; sha256 matches `/^[0-9a-f]{64}$/`; `SUPERTONIC_BYTES` equals the sum; `supertonicDir("C:/u")` ends with `voice-models` + sep + `supertonic-3-int8`.
- [ ] **Step 3: Run** `bash .superpowers/all.sh naturalModels` — Expected: FAIL (module missing).
- [ ] **Step 4: Implement** `naturalModels.ts` with the recorded sizes and hashes.
- [ ] **Step 5: Verify the pins against the live URLs:** a one-off script in `.superpowers/` (not committed) that downloads each URL with `downloadModels` into a temp dir and checks `modelsReady`. Expected: ready. Then rerun the check — Expected: PASS.
- [ ] **Step 6: Commit** `git add src/host/voice/naturalModels.ts src/host/voice/naturalModels.check.ts && git commit -m "Natural voice: pin the Supertonic 3 files"`

### Task 2: Pieces and voice values (pure)

**Files:**
- Create: `src/lib/naturalVoice.ts`
- Test: `src/lib/naturalVoice.check.ts`

**Interfaces:**
- Produces: `NATURAL_VOICES = 10`, `DEFAULT_NATURAL = "natural:4"`, `naturalSid(voice: string | undefined): number | null` (`"natural:4"` → 3; anything else or out of range → null), `naturalLabel(n: number): string` → `"Natural voice " + n`, `speechPieces(text: string, max = 200): string[]`.

- [ ] **Step 1: Write the failing check** with these cases:
  - `naturalSid("natural:1") === 0`, `naturalSid("natural:10") === 9`; `naturalSid("natural:0")`, `("natural:11")`, `("natural:x")`, `("Microsoft Zira")`, `(undefined)` are all `null`.
  - "long text": `speechPieces("word ".repeat(900))` → every piece ≤ 200 chars, none empty, `pieces.join(" ")` has the same words in order.
  - Splits at sentence ends first: `speechPieces("Done. Calculator is open.")` → `["Done.", "Calculator is open."]`.
  - A 300-char sentence with a comma near the middle splits at the comma; with no comma, at a space; a single 250-char "word" is cut at 200.
  - Abbreviations and numbers don't split: `"Your meeting moved to 10 a.m. today."` and `"It costs $1.50."` stay one piece each.
  - `speechPieces("")` and `speechPieces("   ")` → `[]`.
- [ ] **Step 2: Run** `bash .superpowers/all.sh naturalVoice` — Expected: FAIL.
- [ ] **Step 3: Implement** in `src/lib/naturalVoice.ts`; reuse the sentence-end rule from `src/lib/speakEarly.ts` if it passes the cases above (it already handles "a.m." and decimals), else a local rule.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Natural voice: pieces and voice values"`

### Task 3: The speech worker

**Files:**
- Create: `src/host/voice/speechWorker.ts` (utility process entry), `src/host/voice/speechQueue.ts` (pure)
- Modify: `scripts/build-host.mjs` (bundle to `electron/speech-worker.cjs`, same options as the voice worker, `external: ["electron", "sherpa-onnx-node"]`)
- Test: `src/host/voice/speechQueue.check.ts`, `scripts/speech-worker.check.mjs` (runs only when the model dir is ready; prints "skipped: model not downloaded" otherwise)

**Interfaces:**
- Consumes: `SUPERTONIC_FILES`, `supertonicDir` (Task 1).
- Produces (exported from `speechQueue.ts`):
  - `ToSpeech = { type: "init"; dir: string } | { type: "say"; id: number; text: string; sid: number } | { type: "cancel"; id: number } | { type: "cancel-all" }`
  - `FromSpeech = { type: "ready" } | { type: "audio"; id: number; samples: Float32Array; sampleRate: number } | { type: "failed"; id: number; message: string } | { type: "error"; message: string }`
  - `class SpeechQueue { constructor(make: (text: string, sid: number) => { samples: Float32Array; sampleRate: number }, send: (m: FromSpeech) => void); add(id: number, text: string, sid: number): void; cancel(id: number): void; cancelAll(): void }` — makes one at a time in arrival order, skips cancelled ids, turns a throw into `failed`.

- [ ] **Step 1: Write the failing `speechQueue.check.ts`** with a fake `make`: three adds come out as three `audio` messages in id order; `cancel(2)` before its turn → no message for 2; `cancelAll()` drops everything queued; a `make` that throws for id 2 → `failed` for 2, then 3 still arrives.
- [ ] **Step 2: Run** `bash .superpowers/all.sh speechQueue` — Expected: FAIL.
- [ ] **Step 3: Implement `SpeechQueue`**, yielding (`setImmediate`) between items so cancel messages are read between pieces.
- [ ] **Step 4: Implement `speechWorker.ts`:** on `init`, create `new OfflineTts({ model: { supertonic: { durationPredictor, textEncoder, vectorEstimator, vocoder, ttsJson, unicodeIndexer, voiceStyle } }, numThreads: 1 })` from the files in `dir`, then send `ready` (or `error` with the message). `say` → `queue.add`, generating with `tts.generate({ text, sid, speed: 1.0 })`. Post audio with the samples buffer transferred.
- [ ] **Step 5: Add the bundle step** to `scripts/build-host.mjs`; run `npm run build` — Expected: build succeeds and `electron/speech-worker.cjs` exists.
- [ ] **Step 6: Write `scripts/speech-worker.check.mjs`** (plain node, real `OfflineTts` from the downloaded dir via `SpeechQueue`): "Done. Calculator is open." at sid 3 → audio at 44100 Hz, 1–4 s long. Run it — Expected: PASS here (model present from Task 1 step 5).
- [ ] **Step 7: Run** `bash .superpowers/all.sh speechQueue` — Expected: PASS. **Commit** `git commit -m "Natural voice: speech worker"`

### Task 4: Main process: download, worker, IPC

**Files:**
- Create: `src/host/naturalVoice.ts`
- Modify: `src/host/index.ts` (init + `ipcMain.handle`, near the voice handlers ~670–715), `electron/preload.cjs` (`naturalVoice` block beside `voiceListen`), `src/desktop.d.ts` (types beside `voiceListen`)
- Test: `src/host/naturalVoice.check.ts`

**Interfaces:**
- Consumes: Task 1, Task 3 message types, `downloadModels`/`modelsReady` from `src/host/voice/models.ts`.
- Produces:
  - `type NaturalVoiceStatus = { state: "missing" } | { state: "downloading"; fraction: number } | { state: "ready" } | { state: "failed"; message: string }` (exported from `src/lib/naturalVoice.ts`, shared with the page).
  - `initNaturalVoice(deps: { dir: string; windows: boolean; onStatus: (s: NaturalVoiceStatus) => void; fork?: () => WorkerLike; download?: typeof downloadModels; idleMs?: number }): void`, `naturalVoiceStatus(): NaturalVoiceStatus`, `downloadNaturalVoice(): void`, `cancelNaturalVoice(): void`, `removeNaturalVoice(): Promise<void>`, `sayNatural(text: string, sid: number): Promise<{ samples: Float32Array; sampleRate: number }>` (rejects on failure), `cancelNaturalSpeech(): void`.
  - IPC: `natural-voice:get` → status, `natural-voice:download`, `natural-voice:cancel`, `natural-voice:remove`, `natural-voice:say` (text, sid) → `{ samples, sampleRate }`, `natural-voice:stop`; broadcast `natural-voice:status`.
  - Preload `window.desktop.naturalVoice = { get, download, cancel, remove, say, stop, onStatus }` (optional in `desktop.d.ts`); only exposed on Windows (`process.platform === "win32"`).

- [ ] **Step 1: Write the failing `naturalVoice.check.ts`** with a fake fork and fake download:
  - Fresh dir → `missing`; `downloadNaturalVoice()` reports `downloading` fractions then `ready`; `cancelNaturalVoice()` mid-way → back to `missing`; a download that throws → `failed` with its message.
  - `sayNatural` starts the worker once (one fork for two calls), sends `init` then `say`, and resolves with the worker's `audio` for that id; a `failed` message rejects only that call.
  - "worker exit": the fake worker exits mid-say → that call rejects; the next `sayNatural` forks a new worker.
  - Idle: with `idleMs: 50`, the worker is killed 50 ms after the last answer, and a later say forks again.
  - `removeNaturalVoice()` kills the worker, deletes the dir and reports `missing`.
  - `windows: false` → `download` does nothing and status stays `missing`.
- [ ] **Step 2: Run** `bash .superpowers/all.sh naturalVoice` — Expected: FAIL.
- [ ] **Step 3: Implement** `src/host/naturalVoice.ts`; the real fork is `utilityProcess.fork(path.join(__dirname, "speech-worker.cjs"), [], { serviceName: "Clowder speech" })`, with Electron loaded lazily as in `voiceListen.ts` so the check runs under plain node. Idle default 10 minutes.
- [ ] **Step 4: Wire** IPC in `src/host/index.ts`, preload and `desktop.d.ts`.
- [ ] **Step 5: Run** the check and `npx tsc -p tsconfig.json --noEmit` — Expected: PASS, no errors. **Commit** `git commit -m "Natural voice: download, worker and IPC"`

### Task 5: Speaking in the page

**Files:**
- Create: `src/lib/naturalSpeaker.ts`
- Modify: `src/lib/voice.ts` (`speak`, `stopSpeaking`, `isSpeaking`, new `prepareSpeech`)
- Test: `src/lib/naturalSpeaker.check.ts`

**Interfaces:**
- Consumes: `naturalSid`, `speechPieces` (Task 2); `window.desktop.naturalVoice.say/stop/get` (Task 4).
- Produces:
  - `class NaturalSpeaker { constructor(deps: { make(text: string, sid: number): Promise<{ samples: Float32Array; sampleRate: number }>; play(a: { samples: Float32Array; sampleRate: number }, onStart: () => void): { done: Promise<void>; stop(): void }; cancel(): void; timeoutMs?: number }); prepare(text: string, sid: number): void; speak(text: string, sid: number, onStart?: () => void): Promise<"done" | "stopped" | "fallback">; stop(): void; readonly speaking: boolean; lastRest: string }` — on `"fallback"`, `lastRest` holds the unspoken rest.
  - In `voice.ts`: `prepareSpeech(text: string, voiceName?: string): void` (no-op for non-natural voices); `speak(text, voiceName?, onStart?, fallbackVoice?: string)` — new optional 4th parameter. For a natural voice when `naturalVoice` is absent or status isn't `ready` → speak with the fallback voice; on `"fallback"` → speak `lastRest` with the fallback voice. Fallback voice = `fallbackVoice` if given, else system default.

- [ ] **Step 1: Write the failing `naturalSpeaker.check.ts`** with fake make/play and a controllable clock:
  - "one ahead": a 3-piece text → make called for piece 2 before piece 1 finishes playing; pieces played in order; resolves `"done"`; `onStart` once, when piece 1 starts.
  - Prepared reuse: `prepare(t, 3)` then `speak(t, 3)` → make called once per piece of t.
  - A different voice or text after `prepare` → the prepared audio isn't used.
  - "stop while making": `stop()` while make is pending → resolves `"stopped"`, `play` never called afterwards, `cancel()` called.
  - Stop during playback → current `play().stop()` called, resolves `"stopped"`.
  - "not ready falls back": make rejects for piece 2 → resolves `"fallback"`, `lastRest` = pieces 2..n joined with spaces.
  - Timeout: make for piece 1 never settles → after 5000 ms resolves `"fallback"` with the whole text as `lastRest`.
  - Never rejects in any case above.
- [ ] **Step 2: Run** `bash .superpowers/all.sh naturalSpeaker` — Expected: FAIL.
- [ ] **Step 3: Implement `NaturalSpeaker`.**
- [ ] **Step 4: Wire `voice.ts`:** a fallback is logged once per reply (`console.warn`), never shown; real `play` uses one shared `AudioContext` and an `AudioBufferSourceNode` (`createBuffer(1, samples.length, sampleRate)`); `isSpeaking()` is true while either engine speaks; `stopSpeaking()` stops both and calls `naturalVoice.stop()`. The natural path is used only when `window.desktop?.naturalVoice` exists.
- [ ] **Step 5: Run** the check and tsc — Expected: PASS. **Commit** `git commit -m "Natural voice: speaking in the page"`

### Task 6: "Hey Chief" prepares sentences ahead

**Files:**
- Modify: `src/state/voiceBridge.ts` (`queueSay` calls `prepareSpeech`; `say` passes the Chief's remembered voice as `fallbackVoice`; export `chiefOf`), and the other reply speakers — `MessageList.tsx:400-406`, `actions.ts:513` (`speakReplies`), `VoiceAndApi.tsx:248,285` (call mode) — pass the speaking bot's `voiceBefore` as `fallbackVoice` (only the Chief ever has one)
- Test: `src/state/voiceBridge.check.ts` (extend; create it if no check covers `queueSay` yet)

**Interfaces:**
- Consumes: `prepareSpeech`, `speak(text, voice, onStart, fallbackVoice)` (Task 5); `Bot.voiceBefore` (Task 7 adds the field; read it as optional here and add the field in this task if Task 7 hasn't).
- Produces: `export function chiefOf(s: State): Bot | undefined`.

- [ ] **Step 1: Write the failing test:** queuing two sentences calls `prepareSpeech` for the second before the first finishes; "speaking spans making": `voiceApi.speaking(true)` is sent before the first `speak` resolves and `speaking(false)` only after the last; `say` passes `chiefOf(state).voiceBefore` as the 4th argument.
- [ ] **Step 2: Run** `bash .superpowers/all.sh voiceBridge` — Expected: FAIL.
- [ ] **Step 3: Implement.** Skip `prepareSpeech` while `pill.collecting` or `pill.deciding` is true; prepare when it next becomes the sentence's turn.
- [ ] **Step 4: Run** — Expected: PASS. **Commit** `git commit -m "Natural voice: Hey Chief makes the next sentence ahead"`

### Task 7: Settings, voice list and the Chief's switch

**Files:**
- Modify: `src/types.ts` (`Bot.voiceBefore?: string`; `Prefs.naturalVoiceSwitched?: boolean`), `src/components/VoiceSection.tsx` (Natural voice row), `src/components/VoiceAndApi.tsx` (`AgentVoice` natural group and "Hear it"), `src/lib/naturalVoice.ts` (pure `chiefSwitch`/`chiefRestore`), the page-side status listener in a new `src/state/naturalVoiceSwitch.ts`
- Test: `src/lib/naturalVoice.check.ts` (extend), `src/components/voiceSection.check.tsx` (extend)

**Interfaces:**
- Consumes: `NaturalVoiceStatus`, `window.desktop.naturalVoice` (Task 4), `chiefOf` (Task 6), `updateBot(botId, patch)` (`src/state/actions.ts`).
- Produces: `chiefSwitch(o: { status: NaturalVoiceStatus; chief?: { voice?: string; voiceBefore?: string }; switched: boolean }): { voice: string; voiceBefore: string } | null` and `chiefRestore(chief: { voice?: string; voiceBefore?: string }): { voice: string; voiceBefore: undefined } | null`.

- [ ] **Step 1: Write the failing checks:**
  - `chiefSwitch` on `ready` with Chief voice `"Microsoft Zira"`, `switched: false` → `{ voice: "natural:4", voiceBefore: "Microsoft Zira" }`; Chief voice undefined → `voiceBefore: ""`; `switched: true` → null; no chief → null; status not ready → null.
  - "remove restores": `chiefRestore({ voice: "natural:7", voiceBefore: "Microsoft Zira" })` → `{ voice: "Microsoft Zira", voiceBefore: undefined }`; Chief on a Windows voice → null.
  - `voiceSection.check.tsx`: status `missing` renders "Natural voice", the exact hint, a Download button and the credit "Uses Supertonic 3 by Supertone"; `downloading 0.4` renders 40% and Cancel; `ready` renders Remove; `failed` renders its message and Try again.
- [ ] **Step 2: Run** `bash .superpowers/all.sh naturalVoice voiceSection` — Expected: FAIL.
- [ ] **Step 3: Implement:** `chiefSwitch`/`chiefRestore`; the Natural voice row in `VoiceSection` (status from `naturalVoice.get` + `onStatus`; Remove clears `prefs.naturalVoiceSwitched`); the `AgentVoice` group "Natural (on this computer)" with the 10 options above the Windows voices, only when `window.desktop?.naturalVoice` exists, plus a Download button beside the list when a natural voice is picked and status isn't `ready`; "Hear it" speaks through `speak()`. `naturalVoiceSwitch.ts` subscribes once at startup: applies `chiefSwitch` on each status (then sets `prefs.naturalVoiceSwitched = true`) and `chiefRestore` when the status turns `missing` after `ready`.
- [ ] **Step 4: Run** the checks and tsc — Expected: PASS. **Commit** `git commit -m "Natural voice: Settings row, voice list and the Chief's switch"`

### Task 8: Docs, licence notice, full verification, live test

**Files:**
- Modify: `docs/features.md` (voice row: natural voice); website repo `Barry-Anil/clowder-website` terms page — a short "Natural voice (Supertonic 3)" section passing on the OpenRAIL-M use restrictions and linking the licence, made in a separate worktree on its own branch (the user has uncommitted work in the main checkout), not pushed to main without the user's OK.

- [ ] **Step 1:** Update `docs/features.md`; draft the website terms section on its branch.
- [ ] **Step 2:** Full suite (background, ~14 min): `bash .superpowers/all.sh $(git ls-files -co --exclude-standard | grep -E '\.check\.(ts|tsx|mjs|cjs)$' | xargs -n1 basename | sed -E 's/\.check\..*//' | grep -v '^keyWatch$' | sort -u)` — Expected: all pass. Then tsc and `npm run build` — Expected: clean; `electron/voice-worker.cjs` and `electron/speech-worker.cjs` both built.
- [ ] **Step 3:** Ask the user for a live test in the dev app (Windows Terminal, `npm run desktop`): download in Settings, the Chief switches to Natural voice 4, a "Hey Chief" request is answered in the natural voice without gaps, Esc stops it at once, Remove brings back the old voice. Read first-word times from the timing log.
- [ ] **Step 4: Commit** `git commit -m "Docs: natural voice"`
