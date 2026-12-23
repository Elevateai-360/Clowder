# Voice Head Start Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While the user is still speaking a "Hey Chief" request, transcribe as they go and start the Chief's real run on the words so far, held. It may read, but nothing changes until they finish with the same words. Otherwise the held run is dropped without a trace and a normal run starts.

**Architecture:**
1. The voice pipeline emits `partial` transcripts at short pauses.
2. The renderer starts a **held run** for a partial that sounds complete. Its user message and reply live in a side store, not in the thread, so no list, preview, TTS or relay ever sees them.
3. The host gives a held run a **hold**. Allowlisted reads that need no card go ahead, and every other step waits at the top of `guardStep`.
4. On `heard`:
   - **Same words:** commit. The messages move into the thread, the hold opens, and post-run steps run.
   - **Otherwise:** drop. The run is cancelled, the side store is cleared, and the request goes through today's `sendVoiceMessage`.

**Tech Stack:** Electron 38 main + utility process (sherpa-onnx Parakeet), React renderer, TypeScript, checks run with `bash .superpowers/all.sh <name>`.

**Spec:** `docs/superpowers/specs/2026-12-22-voice-head-start-design.md`

## Global Constraints

- Branch `feat/voice-head-start` from `main` (the spec and plan files are copied into it). Never commit on `main`.
- Typecheck with `npx tsc -p tsconfig.json --noEmit` only (never an emitting tsc).
- Python edits: read with `newline=''`, write with `open(p,'w',encoding='utf-8',newline='')`. Some files are CRLF.
- `pauseMs` = 400. Minimum new speech before a partial = 500 ms. At most **2** held starts per spoken request. A held start needs **≥ 3 words**.
- Read allowlist: `files.list`, `files.read`, `computer.read`, `browser.read`, `data.query`, `memory.read`, `web.fetch`, `cloud.read`. Anything else, unknown keys included, waits.
- During the hold: no risk judge call, no audit line for a waiting step, no approval card, no screen lease taken, `screenOwner.used` not called.
- No held run for a CLI-engine Chief (`bot.engine`). None for queued, steering, follow-up-to-a-running-task or Talk over Chief (barged) requests.
- Filler dropped when comparing: `um`, `uh`, `er`, `ah`, `hmm`, `please`, `thanks`, `thank you`, `okay`, `ok`. Only at the end of the text, and only to the extent the final text adds them.
- Setting `headStart` defaults to `true`. UI label: **"Start thinking while I talk"**. Description: "The Chief starts on your request at a pause, and waits for you to finish before it does anything. May use a little more of your AI allowance."
- A dropped run writes no usage record (like Stop today).
- `speechWorker.check.cjs` fails on `main` already. `keyWatch.check.ts` fails while someone uses the PC. Neither blocks a task.

## Review Focus

1. **Cloud recognition on (Groq):** the final text comes from the cloud, the partial from Parakeet. Minor wording differences must drop, never commit (fail-safe). Owner: Task 4's check "cloud words differ → drop".
2. **The user stops talking mid-request (`nothing` / time limit / Esc / "stop"):** a live held run must be dropped, leaving no message, no speech and no card. Owner: Task 4's check "missed after held start → dropped, thread unchanged".
3. **A held run finishes before the user does** (text-only answer): nothing is spoken, then everything is spoken exactly once on commit. Owner: Task 4's check "finished while held → spoken once after commit".
4. **App reload while a held run is live:** the host run must not hang on its hold forever. Owner: Task 4's `reattachRuns` check (a held snapshot is cancelled).
5. **Another agent holds the screen when a held run reads it:** the read waits at the gate, and the other agent's next click is not invalidated. Owner: Task 3's `holdStep` check "lease held by another run → wait".

---

### Task 1: Pure head-start rules

**Files:**
- Create: `src/lib/headStart.ts`
- Test: `src/lib/headStart.check.ts`

**Interfaces:**
- Produces:
  - `export const HELD_MAX_STARTS = 2; export const HELD_MIN_WORDS = 3; export const PAUSE_MS = 400; export const MIN_NEW_SPEECH_MS = 500;`
  - `export const HELD_READ_KEYS: ReadonlySet<string>` (the allowlist above).
  - `export function normalizeWords(text: string): string`: lowercase, punctuation stripped, spaces collapsed, trailing filler removed.
  - `export function sameWords(held: string, final: string): boolean`
  - `export interface HeldStartInput { text: string; enabled: boolean; engineChief: boolean; busy: boolean; queued: boolean; awaitingAnswer: boolean; starts: number; liveWords: string | null }`
  - `export function heldStartDecision(i: HeldStartInput): "start" | "keep" | "drop-and-start" | "drop" | "none"`
    - `keep`: a live held run's words still match.
    - `drop`: a live one no longer matches and a new start isn't allowed.

- [ ] **Step 1: Write the failing check** `src/lib/headStart.check.ts` (header comment `// Run: bash .superpowers/all.sh headStart`):

```ts
assert.equal(normalizeWords("Open my Calendar, please."), "open my calendar");
assert.equal(normalizeWords("Hmm, open my calendar um"), "hmm open my calendar"); // only trailing filler
assert.ok(sameWords("open my calendar", "Open my calendar, thanks!"));
assert.ok(sameWords("open my calendar.", "open my calendar"));
assert.ok(!sameWords("open my calendar", "open my calendar and move the 3pm"));
assert.ok(!sameWords("delete the draft", "don't delete the draft"));
assert.ok(!sameWords("send it to Sam", "send it to Pam"));
const base = { enabled: true, engineChief: false, busy: false, queued: false, awaitingAnswer: false, starts: 0, liveWords: null };
assert.equal(heldStartDecision({ ...base, text: "open my calendar." }), "start");
assert.equal(heldStartDecision({ ...base, text: "open calendar" }), "none"); // 2 words
assert.equal(heldStartDecision({ ...base, text: "can you tell me" }), "none"); // justAnOpening
assert.equal(heldStartDecision({ ...base, text: "open my calendar and" }), "none"); // !looksFinished
for (const k of ["enabled", "engineChief", "busy", "queued", "awaitingAnswer"] as const)
  assert.equal(heldStartDecision({ ...base, text: "open my calendar.", [k]: k === "enabled" ? false : true }), "none", k);
assert.equal(heldStartDecision({ ...base, text: "stop." }), "none");
assert.equal(heldStartDecision({ ...base, text: "wait, make it two people." }), "none"); // steersTask
assert.equal(heldStartDecision({ ...base, text: "open my calendar.", liveWords: "open my calendar" }), "keep");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and move the 3pm.", liveWords: "open my calendar", starts: 1 }), "drop-and-start");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and move the 3pm.", liveWords: "open my calendar", starts: 2 }), "drop");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and", liveWords: "open my calendar", starts: 1 }), "drop"); // words changed, new ones not ready
assert.ok(HELD_READ_KEYS.has("computer.read") && !HELD_READ_KEYS.has("computer.act") && !HELD_READ_KEYS.has("mcp.composio"));
```

- [ ] **Step 2: Run it and confirm it fails.** Run `bash .superpowers/all.sh headStart`. Expected: `0 passed, 1 failed` (module not found).
- [ ] **Step 3: Implement `src/lib/headStart.ts`.**
  - Use `looksFinished` and `justAnOpening` from `./endOfSpeech`, `steersTask` from `./bargeIn`, and `isStopCommand` from `./voiceConversation`.
  - Run the text through `stripWake` from `../host/voice/pipeline`, or copy its regex if that import drags in host code, before counting words.
  - Count words on `normalizeWords`.
- [ ] **Step 4: Run it and confirm it passes.** Run `bash .superpowers/all.sh headStart`. Expected: `1 passed`.
- [ ] **Step 5: Commit.** Run `git add src/lib/headStart.ts src/lib/headStart.check.ts && git commit -m "Voice head start: same-words compare and held-start rules"`.

### Task 2: Partial transcripts from the pipeline to the page, and the setting

**Files:**
- Modify: `src/host/voice/pipeline.ts` (State `collecting`, `push`, `quietRules`, `finish`, new `setHeadStart`, `PipelineEvent`)
- Modify: `src/host/voice/worker.ts` (`ToWorker` `{ type: "head-start"; on: boolean }`, `FromWorker` `{ type: "partial"; text: string; seq: number }`, `toMessage`)
- Modify: `src/host/voiceListen.ts`:
  - `deps.onPartial?`;
  - forward `partial`;
  - send `head-start` on ready and on a settings change, mirroring `talkOver` at lines ~698 and ~1134.
- Modify: `src/host/index.ts` (`onPartial: (p) => broadcast("voice-listen:partial", p)`, accept `headStart` in the settings patch at ~795)
- Modify: `electron/preload.cjs` (`onPartial`, mirroring `onHeard` at line 371)
- Modify: `src/desktop.d.ts` (`onPartial: (cb: (p: VoicePartial) => void) => () => void`, `headStart?: boolean` in `set`)
- Modify: `src/lib/voiceListen.ts` (`headStart: boolean` in `VoiceListenSettings`, default `true` in `DEFAULT_VOICE_SETTINGS`, `export interface VoicePartial { text: string; seq: number }`)
- Modify: `src/components/VoiceSection.tsx`: a toggle under "Talk over Chief", with the label and description from Global Constraints.
- Test: `src/host/voice/pipeline.check.ts`, `src/host/voiceListen.check.ts`

**Interfaces:**
- Consumes: `PAUSE_MS` and `MIN_NEW_SPEECH_MS` from Task 1.
- Produces:
  - `PipelineEvent` `{ kind: "partial"; text: string; seq: number }`, with `text` already `stripWake`d.
  - `Pipeline.setHeadStart(on: boolean): void`.
  - Renderer `window.desktop.voiceListen.onPartial(cb)` delivering `VoicePartial`.
  - `VoiceListenSettings.headStart`.

**Rules:**
- While collecting, keep the raw frames since `start` (`raw: Float32Array[]`).
- A partial fires when all of these hold:
  - `headStart` is on;
  - not `barge`, not `followUp`, and not a push **hold** (a tap is fine);
  - the VAD has not been speaking for ≥ `PAUSE_MS`;
  - ≥ `MIN_NEW_SPEECH_MS` of speech since the last partial (or since start).
- The partial decodes `join(raw)` once. `seq` starts at 1 for each request.
- `finish` uses the last partial's text when no speech came after it (store `{ seq, text, speechMsAtDecode }`). This guarantees same words when the user simply stops.
- Partials never replace or skip `early` or `finish` otherwise.

- [ ] **Step 1: Write failing checks in `pipeline.check.ts`.** Use the file's existing fake engines: scripted VAD speaking frames and a transcriber that returns a scripted string per call.
  - "speech 1.2 s, quiet 400 ms → one partial (seq 1, wake stripped)";
  - "quiet 300 ms → no partial";
  - "second pause after only 300 ms of new speech → no second partial";
  - "after 600 ms of new speech → partial seq 2";
  - "headStart off → no partial";
  - "barge / follow-up / push hold → no partial; push tap → partial";
  - "user stops after a partial → heard.text equals the partial's text and the transcriber is not called again";
  - "speech after the partial → finish decodes again".

  In `voiceListen.check.ts`: "worker partial → deps.onPartial called with {text, seq}", and "headStart setting change → worker gets {type:'head-start', on:false}".
- [ ] **Step 2: Run the checks and confirm they fail.** Run `bash .superpowers/all.sh pipeline voiceListen`. Expected: both FAIL.
- [ ] **Step 3: Implement the pipeline rules, worker mapping, voiceListen forwarding, IPC, preload, types, setting default and toggle.**
- [ ] **Step 4: Run the checks and confirm they pass.** Run `bash .superpowers/all.sh pipeline voiceListen headStart && npx tsc -p tsconfig.json --noEmit`. Expected: 3 passed, tsc clean.
- [ ] **Step 5: Commit.** Message: "Voice head start: partial transcripts at pauses, and the setting".

### Task 3: The host hold

**Files:**
- Create: `src/host/hold.ts`
- Modify: `src/host/protocol.ts` (`RunRequest.held?: true`)
- Modify: `src/host/engine.ts`:
  - `LiveRun.hold?: Hold`;
  - `startRun` creates it when `incoming.held && !incoming.engine`;
  - `guardStep` asks `holdStep` first, right after the `blockedCommand` refusal;
  - export `releaseHold(runId: string): boolean`.
- Modify: `src/host/index.ts` (`ipcMain.handle("host:release", (_e, runId) => releaseHold(String(runId)))`)
- Modify: `electron/preload.cjs`, `src/desktop.d.ts` (`host.release(runId: string): Promise<boolean>`)
- Test: `src/host/hold.check.ts`

**Interfaces:**
- Consumes: `HELD_READ_KEYS` (Task 1), `check()` (`permissions.ts`), `voiceDecision` (`protocol.ts`), `lease.holder()` (`screenLease.ts`).
- Produces:
  - `export interface Hold { readonly open: boolean; wait(signal: AbortSignal): Promise<"open" | "aborted">; release(): void }`
  - `export function createHold(): Hold`
  - `export function holdStep(o: { open: boolean; key: string; verdict: "allow" | "ask" | "deny"; level: ThreadAccess | undefined; chief: boolean; leaseHolder: string | null; runId: string }): "go" | "go-unleased" | "wait"`
  - `releaseHold(runId): boolean` returns false for an unknown run or a run that isn't held.
  - Renderer `window.desktop.host.release(runId)`.

**Rules for `holdStep`:**
- An open hold returns `go` (today's path, unchanged).
- Otherwise, `wait` unless all of these hold:
  - the key is in `HELD_READ_KEYS`;
  - `verdict !== "deny"`;
  - either `verdict === "allow"` or `voiceDecision(level, false, key, chief) === "allow"`.
- When those hold and the key is `computer.read`, return:
  - `wait` if `leaseHolder` is another run;
  - otherwise `go-unleased` (`guardStep` skips `screenLeaseFor`, `lease.begin/end/touch` and `screenOwner.used` for this step).
- Any other allowlisted key returns `go`.
- In `guardStep`, `wait` means `await run.hold.wait(signal)`:
  - on `aborted`, return `{ text: "Stopped.", stopped: true }`, with no audit line;
  - on `open`, continue down today's path, `permit` included.

- [ ] **Step 1: Write the failing check `hold.check.ts`.**

```ts
const h = createHold(); const ac = new AbortController();
const w = h.wait(ac.signal); assert.equal(h.open, false); h.release(); assert.equal(await w, "open"); assert.equal(await h.wait(ac.signal), "open");
const h2 = createHold(); const ac2 = new AbortController(); const w2 = h2.wait(ac2.signal); ac2.abort(); assert.equal(await w2, "aborted");
const o = { open: false, verdict: "allow" as const, level: undefined, chief: true, leaseHolder: null, runId: "r1" };
assert.equal(holdStep({ ...o, key: "files.read" }), "go");
assert.equal(holdStep({ ...o, key: "computer.read", verdict: "ask" }), "go-unleased"); // the Chief's voice thread: full by default
assert.equal(holdStep({ ...o, key: "computer.read", leaseHolder: "r2" }), "wait");
assert.equal(holdStep({ ...o, key: "computer.read", leaseHolder: "r1" }), "go-unleased");
assert.equal(holdStep({ ...o, key: "computer.act" }), "wait");
assert.equal(holdStep({ ...o, key: "memory.write" }), "wait");
assert.equal(holdStep({ ...o, key: "something.new" }), "wait");
assert.equal(holdStep({ ...o, key: "files.read", verdict: "deny" }), "wait");
assert.equal(holdStep({ ...o, key: "files.read", verdict: "ask", level: "ask", chief: true }), "wait"); // would show a card
assert.equal(holdStep({ ...o, key: "files.read", verdict: "ask", level: "none" }), "wait");
assert.equal(holdStep({ ...o, open: true, key: "computer.act" }), "go");
```

- [ ] **Step 2: Run it and confirm it fails.** Run `bash .superpowers/all.sh hold`. Expected: FAIL.
- [ ] **Step 3: Implement `hold.ts`, the protocol field, the engine wiring, `releaseHold`, IPC, preload and types.**
  - `releaseHold` also returns true for an already-open hold.
  - A held run that ends (done, error or abort) needs no hold cleanup beyond the abort race.
- [ ] **Step 4: Run it and confirm it passes.** Run `bash .superpowers/all.sh hold voicePermit screenLease && npx tsc -p tsconfig.json --noEmit && npm run build-host`. Expected: 3 passed, tsc clean, host builds.
- [ ] **Step 5: Commit.** Message: "Voice head start: hold acting steps of a held run until it's released".

### Task 4: Held runs in the page: start, commit, drop

**Files:**
- Modify: `src/state/actions.ts`
- Modify: `src/state/voiceBridge.ts`
- Modify: `src/lib/voiceTiming.ts` (`VoiceTiming.headStart?: "commit" | "drop"`, `headLeadMs?: number`: how long before the text was ready the held run started)
- Test: `src/state/voiceBridge.check.ts` (the real bridge, store and actions, with its fake host; add `release` and partial delivery to its fakes)

**Interfaces:**
- Consumes:
  - `heldStartDecision`, `sameWords` (Task 1);
  - `onPartial` (Task 2);
  - `host.release`, and `RunRequest.held` (Task 3).
- Produces, in `actions.ts`:
  - `export function startHeldVoice(threadId: string, text: string, turn: VoiceTurn): Promise<boolean>`: false when nothing started.
  - `export function heldWordsOf(threadId: string): string | null`
  - `export function commitHeldVoice(threadId: string, finalText: string, turn: VoiceTurn): boolean`: true when committed. The caller then must not call `sendVoiceMessage`.
  - `export async function dropHeldVoice(threadId: string): Promise<void>`: resolves once the host run has stopped, or after 5 s at most, polling like `steerVoice`.

**How a held run differs inside `actions.ts`** (one module-level `held: Map<threadId, Held>`):
- `Held` = `{ runId, words, user: Message, bot: Message | null, finished: (() => void) | null, startedAt }`.
- **Start:**
  - `runAgentOnce` gets an optional `held` argument. It builds `turns` from the thread plus `held.user`.
  - It sets the risk judge request to `held.words`.
  - It puts the bot message in `held.bot`, not `append`.
  - It doesn't call `setRunning` (the avatar may show "thinking").
  - It passes `held: true` and `meta.held: true` to `host.run`.
  - `patchMessage` updates `held.bot` when the id matches it.
- **A finish while still held:**
  - `finishRun` for that run stores `finished = () => finishRun(ctx, outcome)` and returns. Only the first call is stored.
  - Approval events for a held run can't happen (the host waits before cards).
- **Commit:**
  - set `held.user.body.text` to the final text and its `voiceTurn` to `turn`;
  - `append` the user message, then the bot message (keeping its accumulated text and tools);
  - `setRunning(true)` if the run is still going;
  - `host.release(runId)`;
  - call `finished?.()`;
  - `auditVoiceRequest` exactly as `sendVoiceMessage` would for `fresh`;
  - delete the entry.
- **Drop:**
  - `cancelledRuns.add(runId)` and `host.cancel(runId)`;
  - delete the entry;
  - make the later `finishRun` for that run do nothing but settle its waiter, with no message patch, no usage record and no avatar error;
  - set the avatar to idle.
- **`reattachRuns`:** a snapshot whose `meta.held` is true is cancelled and acked, never reattached.

**In `voiceBridge.ts`:**
- `api.onPartial(p)`:
  - set `pill.heard = p.text` and `showPill(true)`;
  - compute `heldStartDecision` for the Chief's voice thread:
    - `busy` = `isRunning`;
    - `queued` = a non-empty unpaused queue;
    - `awaitingAnswer` = `conv.awaiting !== "none"`;
    - `engineChief` = `!!chief.engine`;
    - `starts` per request is reset on wake, push and heard;
  - act on it, with `drop-and-start` meaning `await dropHeldVoice` then `startHeldVoice`.
- `run(a)` case `"send"` (act stage only), before `sendVoiceMessage`:
  - if `heldWordsOf(threadId)` and `sameWords(it, a.text)`, call `commitHeldVoice(...)` and return;
  - if held but not the same, `await dropHeldVoice(threadId)` first.
- Every path that ends a request without `send` drops a live held run:
  - `onMissed`;
  - a refusal, `notOwner`, `needsTap` or `sayAgain` in `heard`;
  - a stop command, Esc (`onKey`), and the bridge stopping.
- Timing: on commit `markTiming`, then set `headStart: "commit"` and `headLeadMs`; on drop, `headStart: "drop"`.

- [ ] **Step 1: Write failing checks in `voiceBridge.check.ts`.** Fake host: `run` records `held`, and `release` records the run id. Deliver `partial` through the fake engine:
  - "partial 'open my calendar.' → one host.run with held:true; voice thread messages unchanged; nothing spoken; no setRunning";
  - "heard 'open my calendar, thanks' → host.release(runId); user + bot messages now in the thread; sendVoiceMessage not used (one host.run total)";
  - "finished while held → nothing spoken before heard; reply spoken once after commit";
  - "heard 'open my calendar and move the 3pm' → held run cancelled, thread has no trace of it, a new normal host.run with the full words";
  - "cloud words differ → drop": a heard with 'Open my calendar now.' after partial 'open my calendar.' → drop and a normal run;
  - "missed after held start → dropped, thread unchanged";
  - "notOwner after held start → dropped";
  - "busy Chief → partial starts nothing";
  - "third different partial → no third held start (cap 2)";
  - `reattachRuns` with a snapshot `meta.held: true` → `host.cancel` called, nothing appended.
- [ ] **Step 2: Run the checks and confirm they fail.** Run `bash .superpowers/all.sh voiceBridge`. Expected: FAIL.
- [ ] **Step 3: Implement the held store in `actions.ts`, the bridge wiring and the timing fields.**
- [ ] **Step 4: Run the checks and confirm they pass.** Run `bash .superpowers/all.sh voiceBridge voiceTiming headStart hold && npx tsc -p tsconfig.json --noEmit`. Expected: all pass, tsc clean.
- [ ] **Step 5: Run the full suite.** Run `bash .superpowers/all.sh`. Expected: only `speechWorker` (and `keyWatch`, if the PC was in use) fail.
- [ ] **Step 6: Commit.** Message: "Voice head start: held runs start on a pause, commit on the same words, vanish otherwise". Also update `docs/todo.md` (Skydive item 5: "start acting before the user finishes speaking" → built 2026-12-22 on `feat/voice-head-start`, spec link, needs a live test) in the same commit.
