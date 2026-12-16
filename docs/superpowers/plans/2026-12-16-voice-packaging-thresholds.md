# Hey Chief Plan 6: Packaging and Thresholds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make "Hey Chief" ship correctly in the Windows builds and the Mac builds (still off on Mac), make the voice numbers visible so the user can measure a real guest, a phone replay, false wakes and a room mic, then set the thresholds from those numbers.

**Architecture:** The Mac CI build installs the voice library for both Apple Silicon and Intel and checks each app contains it (and loads it in the arm64 app); a Mac microphone-permission step is added behind the existing Windows-only gate. Windows gets a packaged-build check that runs the real engines from the built app's resources. For measuring, the card shows each request's voice score, wakes that heard nothing go in the audit log, spoken approvals carry the answer's voice note, and `scripts/voice-report.mjs` summarises the audit log into test sessions. The last task applies a fixed rule to the user's numbers.

**Tech Stack:** Electron 38, electron-builder, sherpa-onnx-node 2.0.4 (+ `sherpa-onnx-darwin-arm64`/`-x64`, `sherpa-onnx-win-x64`), GitHub Actions (`.github/workflows/mac.yml`, macos-15), TypeScript, React.

**Spec:** `docs/superpowers/specs/2026-12-16-hey-chief-voice-design.md` (§2 "Still untested", §7 Packaging, §9 item 6, §11 open questions 1–3)

## Global Constraints

- Hey Chief stays Windows-only: `listenPhase` keeps returning "error" with `WINDOWS_ONLY` ("Voice listening is Windows-only for now.") off Windows. User decision: Mac build-ready, kept off until tested on a real Mac.
- Each Mac app (arm64 and x64) contains `app.asar.unpacked/node_modules/sherpa-onnx-darwin-<its arch>/sherpa-onnx.node`, at the installed `sherpa-onnx-node` version (2.0.4).
- Running the Mac workflow on this branch (`gh workflow run mac.yml --ref <branch>`) is an outward action: only with the user's OK. It creates a temporary release in clowder-src; delete it afterwards.
- Windows: the zip, NSIS and portable builds all carry `resources/voice-models/{silero_vad.onnx,kws/*,speaker/campplus.onnx,LICENSES.md}` and the unpacked `sherpa-onnx-win-x64`.
- Measuring never records audio. The audit log gains text only: `Voice wake: nothing heard` (outcome `ok`) for a wake with no words (never for a follow-up window that passed), and spoken-approval entries end with the answer's `voiceSummary` note.
- Card: a Heard line with a score shows it after the text as `match 0.82` / `no-match 0.21` (11.5px, tertiary); nothing when there is no score.
- Report: `node scripts/voice-report.mjs [--file <audit.jsonl>] [--since <YYYY-MM-DD>]`, default file `%APPDATA%/Clowder/audit.jsonl` (macOS `~/Library/Application Support/Clowder/audit.jsonl`). Sessions split at gaps over 3 minutes. Prints per session: time range, requests, refused, wakes with nothing heard, and per voice result count with min / median / max score.
- Threshold rule (Task 4): `VOICE_MATCH` = midpoint of the owner's lowest scored request and the highest non-owner score (guest + phone replay), rounded to 0.05, clamped to [0.35, 0.70]. If the owner's lowest is at or below the non-owner highest, keep 0.5 and report to the user that the check can't separate voices on that mic (no copy change without them). Keyword: if false wakes exceed 1 per 10 minutes of TV/talk, raise the keyword threshold from 0.25 to 0.35 (`keywordsThreshold` and the `#0.25` in both KEYWORDS lines); the owner fixture must still wake.
- Typecheck with `npx tsc -p tsconfig.json --noEmit` (never emit); checks via esbuild to `node_modules/.cache`. LF line endings. Commit only when the user asks.

## Review Focus

1. A Mac build where only one arch's native package got installed: that arch's app must fail the CI check, not ship. Test: the Task 1 CI step checks the file per arch.
2. The report on an audit log with other entry kinds, broken lines, or no voice entries: skip them, print "No voice entries." when none, never crash. Test: Task 3 report check fixture.
3. A follow-up window that passes in silence must not count as a false wake. Test: Task 3 `missAudited(true)` is false.
4. A Heard line for a request with no voiceprint shows no score. Test: Task 3 card check.
5. The Windows portable build (extracts to a temp folder each start) finds `voice-models` via `process.resourcesPath`. Test: Task 2 runs the packaged check against the portable's extracted resources.

---

### Task 1: Mac build-ready (both arches, still off)

**Files:**
- Modify: `.github/workflows/mac.yml`, `src/host/voiceListen.ts`
- Test: `src/host/voiceListen.check.ts`

**Interfaces:**
- Produces: `export function macMicStep(status: string): "start" | "ask" | "denied"` ("granted" → start; "denied" | "restricted" → denied; anything else, including "not-determined" → ask).

- [ ] **Step 1: Write the failing test**: `macMicStep` for "granted", "not-determined", "denied", "restricted", "unknown".
- [ ] **Step 2: Run** the voiceListen check. Expected: missing export.
- [ ] **Step 3: Implement** `macMicStep`; in `launch()` (before forking), when `isMac`: `systemPreferences.getMediaAccessStatus("microphone")` → "denied" fails with `micMessage("denied")`; "ask" awaits `systemPreferences.askForMediaAccess("microphone")` and fails the same way on false (ignore the answer if `gen` moved on). Unreachable while the Windows-only gate stands, so turning Mac on later is a one-line change.
- [ ] **Step 4: CI** in `mac.yml`: after Install, `V=$(node -p "require('sherpa-onnx-node/package.json').version")` then `npm install --no-save --no-audit --no-fund --force sherpa-onnx-darwin-arm64@$V sherpa-onnx-darwin-x64@$V`. After the two Package steps, one step "Voice library in both apps" that fails unless both `out/mac-arm64/Clowder.app/Contents/Resources/app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node` and `out/mac/Clowder.app/Contents/Resources/app.asar.unpacked/node_modules/sherpa-onnx-darwin-x64/sherpa-onnx.node` exist, then runs `ELECTRON_RUN_AS_NODE=1 out/mac-arm64/Clowder.app/Contents/MacOS/Clowder -e "console.log(require(process.argv[1]).version)" "$PWD/out/mac-arm64/Clowder.app/Contents/Resources/app.asar/node_modules/sherpa-onnx-node"` and checks it prints `$V`.
- [ ] **Step 5: Verify**: check passes; tsc clean; read the YAML diff. With the user's OK only: run the workflow on this branch, read the new step's log, delete the temporary release.
- [ ] **Step 6: Commit** (if asked): "Mac build: voice library for Apple Silicon and Intel".

### Task 2: Windows packaged builds carry and run the voice engine

**Files:**
- Create: `scripts/voice-packaged.check.cjs`
- Test: the script itself

**Interfaces:**
- The script takes `<resources dir>` (a folder with `app.asar` or the repo root's stand-in) and is run by the packaged `Clowder.exe` with `ELECTRON_RUN_AS_NODE=1`. It requires `sherpa-onnx-node` from `<resources>/app.asar/node_modules`, builds the keyword spotter and the speaker from `<resources>/voice-models` with the same settings as `src/host/voice/sherpaEngines.ts` (an esbuild bundle of `sherpaEngines.ts` with `sherpa-onnx-node` external, required after pointing `module.paths` at the asar's `node_modules`), feeds `src/host/voice/fixtures/owner.wav` through the spotter (one wake) and the speaker (owner ≥ `VOICE_MATCH`, guest below), and prints `packaged voice check: PASS`.

- [ ] **Step 1: Write the script**; run it with the dev Electron against a stand-in resources dir (repo `build/voice-models` + `node_modules`). Expected: PASS.
- [ ] **Step 2: Build**: `npm run package:win`, `npm run package:win:portable`, `npm run package:win:installer`. Expected: the three artifacts in `release/`.
- [ ] **Step 3: Run** the script with `release/win-unpacked/Clowder.exe` (zip and NSIS share it) and with the portable's extracted folder. Expected: PASS both; `speaker/campplus.onnx` present.
- [ ] **Step 4: User test**: install the NSIS build; turn on listening; "Hey Chief, what time is it?" answers; Teach it your voice saves.
- [ ] **Step 5: Commit** (if asked): "Windows builds: packaged voice check".

### Task 3: Make the numbers visible

**Files:**
- Modify: `src/lib/voiceCheck.ts`, `src/components/VoiceSection.tsx`, `src/state/voiceBridge.ts`
- Create: `scripts/voice-report.mjs`, `scripts/voice-report.check.mjs`
- Test: `src/lib/voiceCheck.check.ts`, `src/components/voiceSection.check.tsx`, `scripts/voice-report.check.mjs`

**Interfaces:**
- Produces: `export function heardScoreLabel(voice: VoiceResult, score: number | null): string` ("" when `score` is null, else `` `${voice} ${score.toFixed(2)}` ``); `export function missAudited(followUp: boolean): boolean` (true only for `followUp` false). `scripts/voice-report.mjs` exports `summarise(lines: string[], since?: number): string` and runs on the file when executed directly.

- [ ] **Step 1: Write the failing tests**: `heardScoreLabel("match", 0.823)` → "match 0.82", `("unknown", null)` → ""; `missAudited(false)` true, `missAudited(true)` false; card: a Heard item with `voice: "match", score: 0.82` shows "match 0.82", one with `score: null` shows neither "match" nor "unknown"; report fixture: session 1 = 3 started requests `(voice: match 0.63|0.81|0.87)` + 1 `Voice wake: nothing heard`; 10 minutes later session 2 = 2 denied `(voice: no-match 0.48, ignored)` / `0.21` + 1 `(voice: unknown)` + a broken line + a non-voice entry. Output has two sessions, "match 3: 0.63 / 0.81 / 0.87", "no-match 2: 0.21 / 0.35 / 0.48", "wakes with nothing heard: 1", "refused: 2"; `summarise([])` → "No voice entries."
- [ ] **Step 2: Run** each check. Expected: missing exports / missing script.
- [ ] **Step 3: Implement**. Bridge: `api.onMissed` audits `{ threadId: <voice thread id or "voice">, summary: "Voice wake: nothing heard", outcome: "ok" }` when `missAudited(m.followUp)`; `heard()` keeps the answering heard's `voiceSummary` note and the `approve` action appends it to its audit summary. Card: the label in a tertiary span after the text.
- [ ] **Step 4: Verify**: checks pass; tsc clean; `node scripts/voice-report.mjs` on the real audit log prints the Plan 5 test entries.
- [ ] **Step 5: The user's tests** (each its own session, 3+ minutes apart):
  1. Owner: 10 requests at normal distance, a few short ("Hey Chief, what time is it?").
  2. Real guest: someone else says 5 requests (Normal: expect refusals).
  3. Phone replay: record yourself on a phone saying 3 requests, play them at the mic.
  4. False wakes: 10 minutes of TV/YouTube and normal talk near the mic, no "Hey Chief".
  5. Room mic (if available): repeat 1 with it.
  Then `node scripts/voice-report.mjs --since <today>` and share the output.
- [ ] **Step 6: Commit** (if asked): "Voice measuring: scores on the card, a report from the audit log".

### Task 4: Set the thresholds from the measurements

**Files:**
- Modify: `src/lib/voiceCheck.ts` (`VOICE_MATCH`), maybe `src/host/voice/sherpaEngines.ts` (keyword threshold), `src/lib/voiceCheck.check.ts`, spec §2 and §11, `docs/todo.md`

- [ ] **Step 1**: Apply the Global Constraints threshold rule to the report; ledger the inputs and the result.
- [ ] **Step 2**: Update the constants and any check expectations that name the old values; if the keyword threshold changes, run the sherpaEngines check with `PARAKEET_DIR` (owner and guest wake once, near-misses don't).
- [ ] **Step 3: Verify**: full suite, tsc, `build:host`.
- [ ] **Step 4: Docs**: spec §2 rows (real guest, phone replay, false wakes per 10 min, room mic), §11 answers, §9 item 6 links this plan; todo: tick "Still to test", Mac line "build-ready, off until tested on a Mac", Plan 6 line.
- [ ] **Step 5: Commit** (if asked): "Hey Chief thresholds from real measurements".
