# Voiceprint Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Hey Chief" can learn the owner's voice (40 s of reading), check every request against it, and by the chosen strictness ignore other voices or ask for a tap on the riskiest actions; the voiceprint is numbers only, encrypted with the OS key store, and deletable.

**Architecture:** A pure rules module (`src/lib/voiceCheck.ts`) turns a score into match / no-match / unknown and decides what a heard request or spoken answer may do under Relaxed / Normal / Strict. The voice worker gains a speaker extractor (CAM++, bundled) and an enrol mode; the pipeline scores each request against the voiceprint it holds in memory. The main process stores the voiceprint with `safeStorage` in `voiceprint.bin`, keeps strictness in `voice-listen.json`, and forwards `{voice, score}` with each heard request. The page applies the rules in `voiceBridge.ts` and the Voice card gets Teach / Retrain / Delete and the strictness choice.

**Tech Stack:** sherpa-onnx-node `SpeakerEmbeddingExtractor` (utility process), Electron `safeStorage`, React (`VoiceSection.tsx`, existing `Switch` and radio-pill pattern).

**Spec:** `docs/superpowers/specs/2026-12-16-hey-chief-voice-design.md` §2 (voice check results), §3 (Teach it your voice, card controls), §4 (pipeline step 3, `voiceprint.bin`), §6 (which answers count, strictness, privacy), §9 item 5.

## Global Constraints

- Model: `wespeaker_en_voxceleb_CAM++_LM.onnx` from `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/` (29,281,678 bytes, sha256 `0be5daa2973ccf935ff75016ac908e78a2b8bba6b0d92a4d51474a6f4e767704`, the spike's `campplus.onnx`), bundled as `build/voice-models/speaker/campplus.onnx`, Apache 2.0 entry in `build/voice-models/LICENSES.md`.
- Audio never leaves the utility process and is never written to disk; only the embedding (numbers) goes to the main process, which stores it encrypted with `safeStorage` in `userData/voiceprint.bin`. Never uploaded or synced. If `safeStorage` isn't available, enrolment fails with "This PC can't store the voiceprint securely, so it wasn't saved." (no plain-text fallback).
- Enrolment: the six sentences from the spike (below), up to 40 s, speech only (VAD); under 12 s of speech fails with "Only <N> s of speech heard. Move closer or speak up, and try again." Wake detection is off while enrolling.
- Scores: cosine of L2-normalised embeddings. `VOICE_MATCH = 0.5` (owner 0.77–0.87, synthetic guest 0.15–0.19; Plan 6 tunes it from the guest test). Speech under `MIN_CHECK_SECONDS = 1.5` isn't judged: "unknown".
- Strictness `"relaxed" | "normal" | "strict"`, default `"normal"`, only applies when a voiceprint exists. Relaxed: accept anyone, note a mismatch in the audit log. Normal: a "no-match" request is ignored with the spoken line "Sorry, I only take requests from <name>." (`<name>` = `prefs.displayName`, or "the person who set me up" when it is empty or "You"). Strict: as Normal, and a spoken "yes" doesn't approve pay, delete or send; the Chief says "This one needs a tap: please press Allow on the screen or your phone." and leaves the card open.
- Spoken answers to an approval: accepted only when the request that started this voice conversation was "match" (or no voiceprint exists); an answer itself scored "no-match" is refused (the Chief asks again); "unknown" (short) answers follow the request's result.
- Audit: each voice request entry's summary ends with the voice result, e.g. `(voice: match 0.82)`, `(voice: no-match 0.21, ignored)`, `(voice: unknown)`, `(no voiceprint)`.
- Card copy: button "Teach it your voice"; with a voiceprint, "Retrain my voice" and "Delete my voiceprint"; without one, the line "Anyone in the room can give commands. Teach it your voice so only you can." Strictness label "Voice check", options "Relaxed", "Normal", "Strict", with the line "It's a filter, not a lock: a recording or a convincing voice clone can fool it, which is why risky actions still ask."
- Windows only, like the rest of "Hey Chief". Typecheck with `npx tsc -p tsconfig.json --noEmit` (never emit); checks via esbuild to `node_modules/.cache` (`--external:electron --external:sherpa-onnx-node`). LF line endings. Never commit real voice recordings. Commit only when the user asks.

Enrolment sentences (verbatim from the spike):
1. "Hey Chief, please check my inbox and tell me what's new today."
2. "The quick brown fox jumps over the lazy dog near the river bank."
3. "Draft an email to the team about Friday's meeting and read it back to me."
4. "Remind me to call the bank tomorrow morning at half past nine."
5. "My favourite places are quiet, with good coffee and plenty of light."
6. "Hey Chief, open my calendar and move the review to Thursday afternoon."

## Review Focus

1. A guest's short "yes" right after the owner's request must not approve a risky action on its own merit, and a guest's long "yes" must be refused. Test: Task 1 `answerVerdict` assertions (unknown answer follows the request; no-match answer refused).
2. Enrolling must never wake the Chief (the sentences contain "Hey Chief"). Test: Task 2 pipeline check: frames during enrol produce no `wake` even when the fake spotter fires.
3. Deleting the voiceprint must take effect at once in the running worker (no restart), and requests become "unknown". Test: Task 2 pipeline check (`setVoiceprint(null)` → next heard is `unknown`); Task 3 host test that delete removes the file.
4. A PC without `safeStorage` must not store the voiceprint in plain text. Test: Task 3 `saveVoiceprint` with an unavailable crypto writes nothing and returns the error.
5. Strict must never block a spoken "no": denying stays one word. Test: Task 1 `answerVerdict` with Strict + pay + "no" → deny.

---

### Task 1: The voice check rules

**Files:**
- Create: `src/lib/voiceCheck.ts`
- Test: `src/lib/voiceCheck.check.ts`

**Interfaces:**
- Produces:
  - `export type VoiceResult = "match" | "no-match" | "unknown"`; `export type Strictness = "relaxed" | "normal" | "strict"`; `export const STRICTNESS: Strictness[] = ["relaxed", "normal", "strict"]`.
  - `export const VOICE_MATCH = 0.5`, `export const MIN_CHECK_SECONDS = 1.5`, `export const ENROLL_SECONDS = 40`, `export const ENROLL_MIN_SECONDS = 12`, `export const ENROLL_SENTENCES: readonly string[]` (the six above).
  - `export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number` (0 for empty or mismatched lengths).
  - `export function voiceResult(score: number | null, seconds: number): VoiceResult` (null score → unknown; seconds < MIN_CHECK_SECONDS → unknown).
  - `export function requestVerdict(o: { voice: VoiceResult; hasPrint: boolean; strictness: Strictness }): "accept" | "ignore"` (ignore only for no-match under normal/strict with a print).
  - `export function answerVerdict(o: { answer: "yes" | "no"; voice: VoiceResult; requestVoice: VoiceResult; hasPrint: boolean; strictness: Strictness; category?: string }): "approve" | "deny" | "ask-again" | "needs-tap"`.
  - `export function refusalLine(displayName: string): string` and `export const NEEDS_TAP = "This one needs a tap: please press Allow on the screen or your phone."`.
  - `export function voiceSummary(voice: VoiceResult, score: number | null, hasPrint: boolean, ignored: boolean): string` (the audit suffix from Global Constraints).

- [ ] **Step 1: Write the failing check** `src/lib/voiceCheck.check.ts`:

```ts
assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9);
assert.equal(cosine([1, 0], [0, 1]), 0);
assert.equal(cosine([], []), 0);
assert.equal(voiceResult(0.82, 4), "match");
assert.equal(voiceResult(0.2, 4), "no-match");
assert.equal(voiceResult(0.9, 1.2), "unknown"); // too short to judge
assert.equal(voiceResult(null, 4), "unknown");
// requests
assert.equal(requestVerdict({ voice: "no-match", hasPrint: true, strictness: "normal" }), "ignore");
assert.equal(requestVerdict({ voice: "no-match", hasPrint: true, strictness: "relaxed" }), "accept");
assert.equal(requestVerdict({ voice: "unknown", hasPrint: true, strictness: "strict" }), "accept");
assert.equal(requestVerdict({ voice: "no-match", hasPrint: false, strictness: "strict" }), "accept");
// answers (Review Focus 1, 5)
const base = { hasPrint: true, strictness: "normal" as const };
assert.equal(answerVerdict({ ...base, answer: "yes", voice: "unknown", requestVoice: "match" }), "approve");
assert.equal(answerVerdict({ ...base, answer: "yes", voice: "unknown", requestVoice: "no-match" }), "ask-again");
assert.equal(answerVerdict({ ...base, answer: "yes", voice: "no-match", requestVoice: "match" }), "ask-again");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "yes", voice: "match", requestVoice: "match", category: "pay" }), "needs-tap");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "yes", voice: "match", requestVoice: "match", category: "post" }), "approve");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "no", voice: "no-match", requestVoice: "match", category: "pay" }), "deny");
assert.equal(answerVerdict({ hasPrint: false, strictness: "strict", answer: "yes", voice: "unknown", requestVoice: "unknown", category: "send" }), "approve");
// copy
assert.equal(refusalLine("Sam"), "Sorry, I only take requests from Sam.");
assert.equal(refusalLine("You"), "Sorry, I only take requests from the person who set me up.");
assert.equal(voiceSummary("match", 0.823, true, false), "(voice: match 0.82)");
assert.equal(voiceSummary("no-match", 0.21, true, true), "(voice: no-match 0.21, ignored)");
assert.equal(voiceSummary("unknown", null, false, false), "(no voiceprint)");
assert.equal(ENROLL_SENTENCES.length, 6);
console.log("voiceCheck checks passed");
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx esbuild src/lib/voiceCheck.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceCheck.cjs && node node_modules/.cache/voiceCheck.cjs`
Expected: build error, `./voiceCheck` not found.

- [ ] **Step 3: Implement** `src/lib/voiceCheck.ts` (no node or electron imports: the page uses it). A "no" is always "deny"; Strict's tap applies to categories `pay`, `delete`, `send`.

- [ ] **Step 4: Run to verify it passes.** Expected: `voiceCheck checks passed`.

- [ ] **Step 5: Commit** (if asked): "Voiceprint: the voice check rules".

---

### Task 2: Speaker check and enrolment in the voice worker

**Files:**
- Add: `build/voice-models/speaker/campplus.onnx` (download from the Global Constraints URL, verify size and sha256), `build/voice-models/LICENSES.md` (Apache 2.0 entry for WeSpeaker CAM++)
- Modify: `src/host/voice/pipeline.ts`, `src/host/voice/sherpaEngines.ts`, `src/host/voice/worker.ts`
- Test: `src/host/voice/pipeline.check.ts`, `src/host/voice/sherpaEngines.check.ts`

**Interfaces:**
- Consumes: Task 1 `cosine`, `voiceResult`, `ENROLL_SECONDS`, `ENROLL_MIN_SECONDS`.
- Produces:
  - `pipeline.ts`: `export interface Speaker { embed(audio: Float32Array): Float32Array }` (L2-normalised); `Engines.speaker?: Speaker`; `PipelineEvent` heard gains `voice: VoiceResult; score: number | null`; new events `{ kind: "enrolled"; vector: number[]; seconds: number }` and `{ kind: "enroll-failed"; message: string }`.
  - `Pipeline.setVoiceprint(v: Float32Array | null): void`; `Pipeline.startEnroll(): void` (wake off, collect VAD segments); `Pipeline.stopEnroll(): PipelineEvent` (embed the speech: `enrolled`, or `enroll-failed` with the under-12 s message); enrol also ends by itself after `ENROLL_SECONDS` from `push()`.
  - `sherpaEngines.ts`: `EngineDirs` unchanged; `createEngines` adds `speaker` from `<bundled>/speaker/campplus.onnx` (`SpeakerEmbeddingExtractor`, `numThreads: 1`, normalised output).
  - `worker.ts`: `ToWorker` init gains `voiceprint?: number[]`; new `{ type: "set-voiceprint"; vector: number[] | null }`, `{ type: "enroll-start" }`, `{ type: "enroll-stop" }`. `FromWorker` heard gains `voice`, `score`; new `{ type: "enrolled"; vector: number[]; seconds: number }`, `{ type: "enroll-failed"; message: string }`.

- [ ] **Step 1: Write the failing pipeline tests** (append to `src/host/voice/pipeline.check.ts`, with a fake `Speaker` returning a fixed vector per call):
  - heard with a voiceprint and ≥1.5 s of speech carries `voice: "match"` and the score; with no voiceprint `voice: "unknown"`, `score: null`; after `setVoiceprint(null)` the next heard is `unknown` (Review Focus 3).
  - during `startEnroll()`, frames that make the fake spotter fire produce no `wake` (Review Focus 2); `stopEnroll()` with 13 s of speech returns `enrolled` with `seconds: 13`; with 5 s returns `enroll-failed` and the message "Only 5 s of speech heard. Move closer or speak up, and try again."; after enrolment the spotter works again.

- [ ] **Step 2: Write the failing real-model test** (append to `src/host/voice/sherpaEngines.check.ts`, runs without `PARAKEET_DIR`: build only the speaker from `build/voice-models/speaker/campplus.onnx`): enrol from `owner.wav` speech, then `cosine(embed(owner), print) >= VOICE_MATCH` and `cosine(embed(guest), print) < VOICE_MATCH`. Print both scores.

- [ ] **Step 3: Run to verify they fail**

Run: `npx esbuild src/host/voice/pipeline.check.ts --bundle --platform=node --outfile=node_modules/.cache/pipeline.cjs && node node_modules/.cache/pipeline.cjs` and the sherpaEngines check with `--external:sherpa-onnx-node`.
Expected: type/build errors or failing assertions (no `voice` on heard, no `startEnroll`, no model file).

- [ ] **Step 4: Implement**: download and verify the model; speaker in `sherpaEngines.ts`; the pipeline changes (score the whole request audio in `finish()`); worker message handling.

- [ ] **Step 5: Verify**: both checks print their passed lines; `node src/host/voice/worker.check.cjs` (the existing worker harness, after `npm run build:host`) still passes; `npx tsc -p tsconfig.json --noEmit` clean.

- [ ] **Step 6: Commit** (if asked): "Voiceprint: speaker check and enrolment in the voice worker".

---

### Task 3: Main process: encrypted voiceprint, strictness, enrol and delete

**Files:**
- Modify: `src/lib/voiceListen.ts` (`VoiceListenSettings.strictness`, `VoiceListenStatus.voiceprint: boolean`, `VoiceHeard.voice`, `VoiceHeard.score`)
- Modify: `src/host/voiceListen.ts` (settings validation, voiceprint load/save/delete, worker messages, enrol control, forward voice/score)
- Modify: `src/host/index.ts` (IPC `voice-listen:enroll`, `voice-listen:enroll-cancel`, `voice-listen:voiceprint-delete`), `electron/preload.cjs`, `src/desktop.d.ts`
- Test: `src/host/voiceListen.check.ts`

**Interfaces:**
- Consumes: Task 2 worker messages; Task 1 `Strictness`, `STRICTNESS`.
- Produces:
  - `validVoiceSettings` accepts `strictness` (default `"normal"`, unknown values → `"normal"`).
  - `export function encodeVoiceprint(v: number[]): Buffer` / `export function decodeVoiceprint(b: Buffer): Float32Array | null` (Float32 little-endian; a length that isn't a multiple of 4, or zero → null).
  - `export function saveVoiceprint(v: number[], crypto: { available: () => boolean; encrypt: (s: string) => Buffer }, write: (b: Buffer) => void): string | null` (error message or null; base64 of `encodeVoiceprint` is what gets encrypted). Matching `export function loadVoiceprint(read: () => Buffer | null, crypto: { available: () => boolean; decrypt: (b: Buffer) => string }): Float32Array | null`.
  - `export function enrollVoice(): Promise<{ ok: true; seconds: number } | { ok: false; message: string }>` (needs the engine listening, else `{ ok: false, message: "Turn on listening first." }`; sends `enroll-start`, resolves on `enrolled` / `enroll-failed`; on success saves the print and sends `set-voiceprint`), `cancelEnroll(): void`, `deleteVoiceprint(): void` (removes `voiceprint.bin`, sends `set-voiceprint` null, emits status).
  - On worker launch, `init.voiceprint` carries the loaded print. `VoiceHeard` forwarded with `voice` and `score`.
  - Preload `voiceListen.enroll()`, `voiceListen.cancelEnroll()`, `voiceListen.deleteVoiceprint()`; `set()` patch accepts `strictness`.

- [ ] **Step 1: Write the failing tests** (append to `src/host/voiceListen.check.ts`): settings strictness default and validation; `decodeVoiceprint(encodeVoiceprint([0.5, -0.25]))` round-trips and a 3-byte buffer → null; `saveVoiceprint` with `available: () => false` returns the "can't store the voiceprint securely" message and never calls `write` (Review Focus 4); with a fake crypto, `loadVoiceprint` of what was written returns the same vector.

- [ ] **Step 2: Run to verify it fails.** Run: `npx esbuild src/host/voiceListen.check.ts --bundle --platform=node --external:electron --external:sherpa-onnx-node --outfile=node_modules/.cache/voiceListen.cjs && node node_modules/.cache/voiceListen.cjs`. Expected: missing exports.

- [ ] **Step 3: Implement** in `src/host/voiceListen.ts` with Electron's `safeStorage` behind the injected crypto; IPC, preload and types. Enrolment while a request is being collected: `enroll-start` drops it (same as `setSpeaking(true)`).

- [ ] **Step 4: Verify**: the check passes; `npx tsc -p tsconfig.json --noEmit` clean; `npm run build:host` writes both bundles.

- [ ] **Step 5: Commit** (if asked): "Voiceprint: encrypted storage, strictness, enrol and delete".

---

### Task 4: The page: apply the rules, the Voice card, docs

**Files:**
- Modify: `src/state/voiceBridge.ts` (on heard: `requestVerdict`; remember the conversation's request voice; on an approval answer: `answerVerdict`)
- Modify: `src/state/actions.ts` (~line 944: the voice audit summary gets `voiceSummary(...)`)
- Modify: `src/components/VoiceSection.tsx` (Teach / Retrain / Delete, enrol panel, strictness)
- Modify: `docs/features.md` (voice row), `docs/todo.md` (Plan 5 line), spec §9 item 5 (link this plan)
- Test: `src/components/voiceSection.check.tsx` (existing pattern)

**Interfaces:**
- Consumes: Task 1 rules and copy; Task 3 `VoiceHeard.voice/score`, `VoiceListenStatus.voiceprint`, settings `strictness`, preload `enroll`/`cancelEnroll`/`deleteVoiceprint`.

- [ ] **Step 1: Write the failing card test** (extend `src/components/voiceSection.check.tsx`): with no voiceprint the card shows "Teach it your voice" and the "Anyone in the room can give commands…" line and no strictness pills; with a voiceprint it shows "Retrain my voice", "Delete my voiceprint" and the three strictness pills with "Normal" checked by default.

- [ ] **Step 2: Run to verify it fails** (the check's own run line). Expected: the new copy isn't found.

- [ ] **Step 3: Implement**:
  - `voiceBridge.ts`: a heard request with `requestVerdict` "ignore" → say `refusalLine(prefs.displayName)`, send nothing, audit it as ignored; otherwise send as today and keep `requestVoice` for the conversation (reset when the conversation returns to "none"). For an approval answer, map the conversation's yes/no through `answerVerdict` with the card's `confirm` category: approve / deny as today, "ask-again" → the existing ask-again path, "needs-tap" → say `NEEDS_TAP` and leave the card open (no follow-up window).
  - `actions.ts`: pass `voice`, `score`, `hasPrint` into the voice-request audit summary.
  - `VoiceSection.tsx`: the controls and copy from Global Constraints; the enrol panel lists the six sentences, a Start button, a 40 s countdown with "Stop", then "Saved your voiceprint from <N> s of speech (numbers only, no audio)." or the failure message. Delete asks once ("Delete your voiceprint? Anyone in the room will be able to give commands.") before calling `deleteVoiceprint()`. Existing classes and `Switch`/pill patterns; no new animation.

- [ ] **Step 4: Verify**: the card check passes; voiceConversation, voiceRisk, voicePermit and voiceCheck checks pass; `npx tsc -p tsconfig.json --noEmit` clean; `npm run build:host` and `npx vite build` succeed.

- [ ] **Step 5: Docs**: features voice row (voiceprint, strictness, encrypted, deletable); todo Plan 5 line "implemented, awaiting the in-app test"; spec §9 item 5 "Plan: `docs/superpowers/plans/2026-12-16-voiceprint.md`."

- [ ] **Step 6: In-app test (the user, `npm run desktop` from Windows Terminal, headset as in the spike).**
  1. Settings → Voice: "Teach it your voice", read the sentences; expect "Saved your voiceprint from N s…". Say "Hey Chief, what time is it?": it answers (audit shows `voice: match`).
  2. Play a recording of someone else (or have someone else say it) "Hey Chief, what time is it?": on Normal it says "Sorry, I only take requests from …" and does nothing.
  3. Set Strict; ask the Chief by voice to delete a test file it can delete; say "yes": it asks for a tap; tap Allow: it goes ahead. Say "no" instead: it won't.
  4. Delete the voiceprint: the card shows "Anyone in the room…"; the other voice's request is now accepted.

- [ ] **Step 7: Commit** (if asked): "Voiceprint: only your voice counts".
