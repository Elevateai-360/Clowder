# Voice Feel (Hey Chief step 1, part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Hey Chief" shows and sounds that it heard you, starts straight away in Relaxed or asks first in Strict, ends your request sooner, always asks before risky actions, and stops with one action from any app.

**Architecture:** The speech pipeline (`src/host/voice/pipeline.ts`) counts silence in audio time and can end early on a finished sentence. Conversation rules stay pure in `src/lib/` and the page bridge (`src/state/voiceBridge.ts`) carries them out. A voice mark travels with each request through every hand-off, so approvals, the pill and stop all see the same set of work. The pill is a second never-focused window like the take-over banner; the page computes its view, the host shows it.

**Tech Stack:** Electron 38, React + TypeScript, sherpa-onnx-node 2.0.4, the existing PowerShell input watcher.

**Spec:** [voice feel design](../specs/2026-12-17-voice-feel-design.md), Part 1 (§1.1–1.5), approved 2026-12-17. Parts 2 and 3 get their own plans.

## Global Constraints

- Windows only. Audio never leaves the PC and the app never writes it to disk.
- Only "a key" and "Esc" are ever noticed. Nothing about keys is stored.
- Sending, deleting, paying, posting and sharing never lose an approval they have today.
- **Order is a safety rule:** Tasks 4 and 5 (approval gaps) are complete before Task 6 makes Relaxed reachable.
- Old `voice-listen.json` files keep working. Stored voice-check values stay `relaxed` / `normal` / `strict`.
- Existing Tailwind patterns; no shadcn. Motion uses the take-over banner's transitions.dev values and respects `prefers-reduced-motion`. UI copy is verbatim where given.
- **Where to build:** a new worktree on branch `feat/voice-feel`, from `main` once `feat/screen-helper` has landed (both change `actions.ts`, `engine.ts`, `types.ts`, `protocol.ts`, `RightPanel.tsx`). Never touch `supabase/functions/contact/index.ts`.
- **Run a check:** `npx esbuild <file>.check.ts --bundle --platform=node --external:electron --external:sherpa-onnx-node --outfile=node_modules/.cache/<name>.cjs && node node_modules/.cache/<name>.cjs`. Expected: prints its "passed" line, exit 0.
- **Typecheck:** `npm run typecheck` (never a `tsc` that emits). **Host build:** `npm run build:host`.
- Commit steps apply only once the user has asked for commits.

### Rulings made while planning

- **Title-bar dot.** The spec says it "turns solid while in use", but it is already solid. It gets a ring and the label `Hey Chief is in use` instead.
- **A request cut off at the 20 s limit** is half a request, so in Relaxed it is treated like a doubtful wake: repeated back first.
- **"Hey Chief, yes" to an open question** is specified with push-to-talk and is built in Part 3.
- **Chimes play in the hidden microphone window**, which exists whenever listening is on, so they work with the pill off.

## Review Focus

- A second request while the first is still running: it queues, and the pill doesn't vanish when the first ends. (Task 9)
- Muting or turning off listening while work runs: the work continues and the pill keeps its Stop button. (Task 9)
- A cloud click whose description contains quotes, e.g. `x" "Bold`: it can't hide the real target from the word list. (Task 4)
- The page reloads mid-task: pill and stop still cover work started before the reload. (Task 5, `voiceWork` reads saved state only)
- The user's own queued messages in a teammate's thread survive a voice stop. (Task 8)

---

### Task 1: Timing

**Files:**
- Create: `src/lib/voiceTiming.ts`, `src/lib/voiceTiming.check.ts`, `src/host/voiceTimingLog.ts`, `src/host/voiceTimingLog.check.ts`
- Modify: `src/host/voice/pipeline.ts`, `src/host/voice/worker.ts`, `src/lib/voiceListen.ts`, `src/host/voiceListen.ts`, `src/lib/voice.ts`, `src/state/voiceBridge.ts`, `src/host/index.ts`, `electron/preload.cjs`, `src/desktop.d.ts`, `scripts/voice-report.mjs`, `scripts/voice-report.check.mjs`

**Interfaces:**
- Produces:
  - `interface VoiceTiming { at: number; mode: "relaxed" | "strict"; model: string; stage: "restate" | "act"; textMs: number; firstTextMs?: number; firstWordMs?: number; firstToolMs?: number; doneMs?: number; pillMs?: number }`. All are ms since the end of speech, except `pillMs` (wake → pill shown).
  - `class TimingRun { constructor(o: { at: number; textMs: number; mode; model; stage }, now: () => number); mark(stage: "firstText" | "firstWord" | "firstTool" | "done"): void; result(): VoiceTiming }`. The first mark of a stage wins.
  - `validTiming(raw: unknown): VoiceTiming | null`, `appendTiming(file: string, t: VoiceTiming, keep = 500): void`.
  - `heard` events, `VoiceHeard` and the worker message gain `endedMs: number`: wall-clock ms from end of speech to this event.
  - `speak(text, voiceName?, onStart?: () => void)`.
  - `voiceListen.timing(t: VoiceTiming): void` (IPC `voice-listen:timing`) and `lastFirstWordMs?: number` on `VoiceListenStatus`.
  - File: `<userData>/voice-timing.jsonl`.

- [ ] **Step 1: Failing tests**

```ts
// voiceTiming.check.ts
let now = 5000;
const r = new TimingRun({ at: 5000, textMs: 2300, mode: "strict", model: "m", stage: "act" }, () => now);
now = 5900; r.mark("firstText"); now = 6200; r.mark("firstWord"); now = 9000; r.mark("firstWord"); r.mark("done");
assert.deepEqual(r.result(), { at: 5000, mode: "strict", model: "m", stage: "act", textMs: 2300, firstTextMs: 3200, firstWordMs: 3500, doneMs: 6300 });
assert.equal(validTiming({ at: 1, textMs: "x" }), null);
assert.equal("text" in validTiming({ ...r.result(), text: "secret words" })!, false); // unknown fields are dropped: no words ever reach the file
// voiceTimingLog.check.ts
for (let i = 0; i < 505; i++) appendTiming(file, { ...t, at: i });
assert.equal(lines(file).length, 500); assert.equal(JSON.parse(lines(file)[0]!).at, 5);
// voice-report.check.mjs: textMs 1000/1200/5000 → a "text ready" row with median 1.2 s and slowest 10% 5.0 s; no timings → "No timings yet."
```

- [ ] **Step 2: Run the three checks.** Expected: missing exports.
- [ ] **Step 3: Implement the types, log and report.** `summariseTimings(lines: string[]): string` is added to the report and printed under the existing output.
- [ ] **Step 4: Wire it.** `endedMs` in the pipeline: remember the wall time of the last speech, minus 600 ms when it came from a finished segment. The bridge opens a `TimingRun` per heard request and marks first text (reply text first non-empty), first tool, first word (`onStart`) and done. The host adds `pillMs` in Task 10.
- [ ] **Step 5: Run the three checks, the pipeline check (its exact `heard` events gain `endedMs`), typecheck and build:host.** Expected: all pass.
- [ ] **Step 6: Baseline with the user.** In the dev app (from Windows Terminal): ten requests of their choice, at least five that need no tools. Run `node scripts/voice-report.mjs` and save the medians in this plan's progress notes. These are the "before" numbers; do this before Task 2.
- [ ] **Step 7: Commit** `feat(voice): time each stage of a request`

---

### Task 2: A shorter wait at the end

**Files:**
- Create: `src/lib/endOfSpeech.ts`, `src/lib/endOfSpeech.check.ts`
- Modify: `src/host/voice/pipeline.ts`, `src/host/voice/pipeline.check.ts`, `src/host/voice/sherpaEngines.ts`, `src/host/voice/worker.ts`, `src/lib/voiceListen.ts`, `src/host/voiceListen.ts`

**Interfaces:**
- Consumes: `endedMs` (Task 1).
- Produces:
  - `looksFinished(text: string): boolean`
  - `export const VAD_SILENCE_MS = 600` in `pipeline.ts`, used by `sherpaEngines.ts` for `minSilenceDuration`.
  - `PipelineTimes.earlyMs: number | null`; `DEFAULT_TIMES.earlyMs = null` until Task 3.
  - `hasWake(text: string): boolean`, and `wakeConfirmed: boolean` on `heard`, the worker message and `VoiceHeard`. False for a woken request without the wake phrase, or one cut at `maxMs`. True for follow-ups that weren't cut.

- [ ] **Step 1: Failing tests**

```ts
// endOfSpeech.check.ts
for (const t of ["What time is it?", "Open my calendar.", "Yes.", "Stop"]) assert.equal(looksFinished(t), true, t);
for (const t of ["", "Open my calendar", "Send it to.", "Email Sam and.", "Book a table for.", "Draft an email to the.", "Um."]) assert.equal(looksFinished(t), false, t);
```

```ts
// pipeline.check.ts: make() also accepts times. A segment arrives 600 ms after speech ended.
// "1.5 s": wake, seg 30, quiet(8) → no heard; quiet(1) → heard (0.6 + 0.9 = 1.5 s)
// "early": earlyMs 700, text "Hey Chief, what time is it?" → heard on the first quiet frame
// "not finished": earlyMs 700, "Hey Chief, email Sam and" → heard only at 1.5 s, transcriber called exactly once
// "speaks again": unfinished early text, second segment → one heard, transcribed from both segments
// "slow transcriber": wall clock jumps 5 s inside transcribe → the follow-up window still lasts 80 frames
// wakeConfirmed: "Hey Chief, hi" true; "the news at ten" false; same text as a follow-up true; request cut at 20 s false
```

- [ ] **Step 2: Run both checks.** Expected: FAIL.
- [ ] **Step 3: Implement `looksFinished`.** Complete answers count without punctuation: yes, no, stop, cancel, okay, sure. Everything else must end in `.`, `?` or `!`, and its last word must not be one of: and, or, but, so, because, to, the, a, an, my, your, for, with, of, in, on, at, from, about, that, is, um, uh, er.
- [ ] **Step 4: Implement the pipeline.** Every duration uses audio time (frames × 100 ms); the constructor's `now` is used only for `endedMs`. A finished segment sets last speech to `t - VAD_SILENCE_MS`. At `earlyMs`, transcribe once per new segment and keep the text; end if `looksFinished(stripWake(text))`, else reuse it at `quietMs`.
- [ ] **Step 5: Update the older expectations** in `pipeline.check.ts` (15 quiet frames become 9) and run both checks, typecheck, build:host, and `node src/host/voice/worker.check.cjs` as its header says. Expected: pass.
- [ ] **Step 6: Commit** `fix(voice): stop counting the end-of-speech wait twice`

---

### Task 3: Tune with the user's recordings

**Files:**
- Create: `scripts/voice-record.cjs`, `scripts/voice-tune.mjs`, `scripts/voice-tune-lines.json`
- Modify: `src/host/voice/pipeline.ts` (`earlyMs`, wake spellings), `src/host/voice/pipeline.check.ts`

**Interfaces:**
- Consumes: `Pipeline`, `createEngines`, `looksFinished`, `hasWake`.
- Produces: the final `DEFAULT_TIMES.earlyMs` and wake spellings.
- Recordings folder: `%LOCALAPPDATA%\clowder-voice-tuning`. The scripts refuse a folder inside a git repository.

- [ ] **Step 1: Write the 20 lines** in `voice-tune-lines.json` as `{ "say": string, "pause": boolean }`. All start with "Hey Chief". Eight have a marked mid-sentence pause ("Hey Chief, email Sam … and tell him I'm late"), four are under 1.5 s, four contain names or numbers.
- [ ] **Step 2: Write `voice-record.cjs`** (run with the repo's Electron): shows one line at a time with Record, Redo and Next; records 16 kHz mono through `electron/voice-worklet.js`; saves `01.wav` to `20.wav`. It says where files go and that they will be deleted.
- [ ] **Step 3: Write `voice-tune.mjs --dir <folder> --models <parakeet dir>`.** It adds 2.5 s of silence to each clip and runs the real pipeline with `earlyMs` null, 700, 900 and 1100. Per clip: heard text, wait in ms, cut off or not (cut off = it ended before the clip's last speech), and whether the wake phrase was found. Then totals.
- [ ] **Step 4: Dry run** on `src/host/voice/fixtures/owner.wav`. Expected: one row, not cut off.
- [ ] **Step 5: The user records the 20 lines.** Show the exact command and wait for them.
- [ ] **Step 6: Choose by this rule.** Use the smallest `earlyMs` that cuts off no clip that null doesn't. If all three cut one off, leave it null. Add a wake spelling only if it was heard in a real clip and neither near-miss fixture matches it. Goal: wake phrase found in at least 19 of 20. Report the table to the user.
- [ ] **Step 7: Pin it.** Assert the chosen `DEFAULT_TIMES.earlyMs` and each added spelling in `pipeline.check.ts`. Run it. Expected: pass.
- [ ] **Step 8: Delete the recordings** after showing the user the folder and its file count and getting their OK. Confirm `git status` shows no audio.
- [ ] **Step 9: Commit** `feat(voice): end a finished sentence sooner` (scripts and lines only, no audio)

---

### Task 4: Clicks that commit always ask

**Files:**
- Modify: `src/lib/voiceRisk.ts`, `src/lib/voiceRisk.check.ts`, `src/host/tools.ts` (`cloud_click`)

**Interfaces:**
- Produces: `alwaysConfirm` (same signature) returns `"click"` for commit-word, vague and undescribed clicks. `cloud_click` requires `target: string`; it describes as `click "Send button" at 100, 200` (or `double-click …`), and its preview names the target.

- [ ] **Step 1: Failing tests** (these replace the two lines expecting `null` for an undescribed `cloud_click`)

```ts
const cloud = (d: string) => alwaysConfirm("cloud.act", "cloud_click " + d, "");
assert.equal(cloud('click "Send button" at 100, 200'), "send");
assert.equal(cloud('click "Place order" at 1, 2'), "pay");
assert.equal(cloud('click "Confirm booking" at 1, 2'), "click");
assert.equal(cloud('click "Search box" at 1, 2'), null);
assert.equal(cloud("click 100, 200"), "click");
assert.equal(cloud('click "the button" at 1, 2'), "click");
for (const n of ["Confirm", "Book now", "Reserve", "Order", "OK", "Yes", "Apply", "I agree", "Accept", "Subscribe"])
  assert.equal(alwaysConfirm("computer.act", `computer_click control [1] "${n}"`), "click", n);
assert.equal(alwaysConfirm("computer.act", 'computer_click control [3] "Bold"'), null);
// in a tools check: describe({ x: 1, y: 2, target: 'x" "Send' }) has exactly two quote marks, and alwaysConfirm on it returns "send"
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Commit words: confirm, book, reserve, order, ok, okay, yes, apply, agree, accept, proceed, subscribe, sign, finish. A target is vague when nothing is left after removing the, a, this, that, button, link, icon, element, control, here, it, item, screen. `describe` strips quotes and newlines from `target` and keeps 80 characters. The tool text says: "target: what you are clicking, in its own words, e.g. Send button".
- [ ] **Step 4: Run the voiceRisk, voicePermit and engine-related checks, typecheck and build:host.** Expected: pass.
- [ ] **Step 5: Commit** `fix(voice): cloud and confirm-style clicks ask in voice requests`

---

### Task 5: The voice mark travels with the request

**Files:**
- Create: `src/lib/voiceWork.ts`, `src/lib/voiceWork.check.ts`
- Modify: `src/types.ts`, `src/state/actions.ts`, `src/state/voiceBridge.ts` (`watchApprovals`)

**Interfaces:**
- Produces:
  - `voiceFrom?: string` (the voice thread's id) on `Thread`, `Message`, `QueuedItem` and `RunCtx`. Saved with state and sent in the run's `meta`.
  - `voiceFromOf(thread: Thread, item?: { voiceFrom?: string }): string | undefined`: the item's mark, else the thread's mark, else the thread's own id when `thread.voice`.
  - `voiceRunKind(thread: Thread, voiceFrom?: string): "chief" | "teammate" | undefined` (moves here from `actions.ts`).
  - `voiceWork(threads: Record<string, Thread>, running: (threadId: string) => boolean, voiceId: string): string[]`: ids of threads with running or queued work for that voice thread.
  - `isVoiceCard(thread: Thread, m: Message, voiceId: string): boolean`.

- [ ] **Step 1: Failing tests**

```ts
assert.equal(voiceRunKind(voiceThread), "chief");
assert.equal(voiceRunKind(askedThread /* voiceFrom: "v" */), "teammate");
assert.equal(voiceRunKind(plainThread), undefined);
assert.equal(voiceRunKind(plainThread, "v"), "teammate");          // reached with @tell: this run only
assert.equal(voiceFromOf(askedThread), "v");                        // passed on to its own asks and tells
assert.deepEqual(voiceWork(threads, isRunning, "v").sort(), ["asked", "asked-again", "told", "v"]);
assert.deepEqual(voiceWork(threads, () => false, "v"), []);
// a told thread running the user's own message (its latest reply has no mark) is not in voiceWork
assert.equal(isVoiceCard(told, { ...card, voiceFrom: "v" }, "v"), true);
assert.equal(isVoiceCard(told, card, "v"), false);
```

- [ ] **Step 2: Run.** Expected: module missing.
- [ ] **Step 3: Implement the module.** `voiceWork` reads only thread state and `running`, so it is right after a page reload.
- [ ] **Step 4: Thread it through `actions.ts`.**
  - `runAgent` takes an optional `voiceFrom`, keeps it in `RunCtx`, stamps the reply message and uses it for `RunRequest.voice`.
  - `finishRun` passes it to `startAsks` (sets the new thread's `voiceFrom`) and `deliverTell` (sets the queued item's).
  - `deliver` passes the item's mark to `runAgent`.
  - `reportToParent` puts the child's mark on the notice it queues.
  - Approval cards get the mark of the run that raised them.
  - Reattached runs restore it from `meta`.
- [ ] **Step 5: `watchApprovals` uses `isVoiceCard`** in place of its one-level `origin` test.
- [ ] **Step 6: Run the new check, voicePermit, agentsVoice, typecheck and build:host.** Expected: pass.
- [ ] **Step 7: Commit** `fix(voice): every hand-off keeps the voice approval rules`

---

### Task 6: Relaxed and Strict rules

**Files:**
- Modify: `src/lib/voiceListen.ts`, `src/host/voiceListen.ts`, `src/host/index.ts`, `src/desktop.d.ts`, `src/lib/voiceConversation.ts`, `src/lib/voiceCheck.ts`, `src/lib/agents.ts`, `src/types.ts`, `src/state/actions.ts`, `src/state/voiceBridge.ts`
- Test: the `.check.ts` of `voiceConversation`, `voiceCheck`, `agentsVoice`, `voiceListen`

**Interfaces:**
- Consumes: `wakeConfirmed` (Task 2).
- Produces:
  - `type RepeatBack = "relaxed" | "strict"`; `VoiceListenSettings.repeatBack`, default and fallback `"relaxed"`.
  - `ConvState` adds `{ awaiting: "confirm"; doubt?: true }` and `{ awaiting: "again"; confirmed: boolean }`.
  - `ConvEvent` `heard` adds `mode: RepeatBack; wakeConfirmed: boolean`; new `{ kind: "sayAgain"; confirmed: boolean }`.
  - `ConvAction` `send` adds `fresh?: true`: the first act of a request that had no repeat-back, so it writes the audit entry.
  - `voiceGate` input adds `woken: boolean; again: boolean`; result adds kind `"sayAgain"`.
  - `VoiceTurn.mode?: RepeatBack`; `voicePromptSection(stage, busyWith, mode: RepeatBack)`.
  - `sendVoiceMessage(threadId, text, o: { busyWith?: string[]; mode: RepeatBack; fresh?: boolean; note?: string })`.
  - `SAY.again = "Say that again in a full sentence?"`

- [ ] **Step 1: Failing tests**

```ts
const heard = (text: string, o = {}) => ({ kind: "heard" as const, text, followUp: false, mode: "relaxed" as const, wakeConfirmed: true, ...o });
assert.deepEqual(nextStep(INITIAL, heard("open my calendar")), { state: { awaiting: "none" }, actions: [{ kind: "send", text: "open my calendar", stage: "act", fresh: true }] });
assert.deepEqual(nextStep(INITIAL, heard("open my calendar", { mode: "strict" })).actions, [{ kind: "send", text: "open my calendar", stage: "restate" }]);
// a doubtful wake is repeated back, and only a clear yes starts it
const d = nextStep(INITIAL, heard("the news at ten", { wakeConfirmed: false }));
assert.deepEqual(d, { state: { awaiting: "confirm", doubt: true }, actions: [{ kind: "send", text: "the news at ten", stage: "restate" }] });
assert.deepEqual(nextStep(d.state, heard("and now the weather", { followUp: true })), { state: { awaiting: "none" }, actions: [] });
assert.equal(nextStep(d.state, heard("yes", { followUp: true })).actions[0]!.kind, "send");
// the spoken repeat-back (a "reply" event) keeps the doubt
assert.deepEqual(nextStep(d.state, { kind: "reply", stage: "restate" }).state, { awaiting: "confirm", doubt: true });
// "Only me", too short to judge: ask once, then refuse
assert.deepEqual(nextStep(INITIAL, { kind: "sayAgain", confirmed: true }), { state: { awaiting: "again", confirmed: true }, actions: [{ kind: "say", text: SAY.again }, { kind: "followUp" }] });
assert.equal(nextStep({ awaiting: "again", confirmed: true }, heard("what time is it in Tokyo", { followUp: true })).actions[0]!.kind, "send");
// voiceGate, hasPrint and "strict", voice "unknown", woken: "sayAgain"; with again: true → "refuse"
// not woken (a follow-up), said "stop", or "normal" → as today
// prompts
assert.match(voicePromptSection("act", [], "strict"), /always confirm before sending/);
assert.doesNotMatch(voicePromptSection("act", [], "relaxed"), /always confirm|The user said yes/);
assert.match(voicePromptSection("act", [], "relaxed"), /Don't ask permission in words/);
// settings: validVoiceSettings({}).repeatBack and ({ repeatBack: "x" }).repeatBack are "relaxed"; "strict" is kept
```

  Every existing Strict case in `voiceConversation.check.ts` keeps its expected result with `mode: "strict"` added to the event.

- [ ] **Step 2: Run the four checks.** Expected: FAIL.
- [ ] **Step 3: Implement the pure rules.** Relaxed prompt copy, exactly:
  - Opening: `The user is talking to you out loud and your replies are spoken aloud. Keep each reply to one or two sentences and never read out long lists unless asked.`
  - Act: `Start at once, then reply in one or two sentences. Don't ask permission in words: the app itself asks the user before anything is sent, deleted, paid for, posted or shared. Ask one short question only when something essential is missing, such as which Sam.`
  - Busy and report lines as today. A `report` run uses the mode of the thread's latest voice turn.
- [ ] **Step 4: Wire the bridge and actions.** The mode is read with the other settings on each heard request. A `fresh` act writes `Voice request: <text> <note>` once; an act after a repeat-back doesn't write it again.
- [ ] **Step 5: Run the four checks, typecheck and build:host.** Expected: pass.
- [ ] **Step 6: Commit** `feat(voice): Relaxed starts straight away, Strict repeats back`

---

### Task 7: The Voice card

**Files:**
- Modify: `src/components/VoiceSection.tsx`, `src/components/voiceSection.check.tsx`, `src/lib/voiceListen.ts`, `src/host/voiceListen.ts`, `src/host/index.ts`, `src/desktop.d.ts`

**Interfaces:**
- Consumes: `repeatBack`, `lastFirstWordMs`.
- Produces: `VoiceListenSettings.showPill: boolean` and `sounds: boolean`, both default true.

- [ ] **Step 1: Failing tests** on the rendered card:
  - `Before starting a request`, with a radio group `Relaxed` / `Strict` and Relaxed checked by default.
  - The help text `Relaxed starts straight away. Strict repeats your request and waits for "yes".` and `Sending, deleting, paying, posting and sharing always ask.`
  - Switches `Show on screen` and `Sounds`.
  - Voice check options `Anyone`, `Mostly me`, `Only me`; the word `Normal` is gone; choosing `Only me` still saves `strict`.
  - `Last reply started in 2.4 s` for `lastFirstWordMs: 2400`, and no line without it.
  - The "Anyone in the room can give commands" line without a voiceprint.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement,** reusing the card's existing radio-pill and `Switch` patterns. The card's description drops "Always asks before sending, deleting or paying", now said once under the mode. The old "Strict" wording in the voice-check comments becomes "Only me".
- [ ] **Step 4: Run the check, typecheck and build:host.** Expected: pass.
- [ ] **Step 5: Commit** `feat(voice): choose Relaxed or Strict on the Voice card`

---

### Task 8: Cancelled work stays quiet

**Files:**
- Modify: `src/types.ts`, `src/lib/voiceWork.ts`, `src/lib/voiceWork.check.ts`, `src/state/actions.ts`, `src/state/voiceBridge.ts`

**Interfaces:**
- Consumes: `voiceWork` (Task 5).
- Produces:
  - `Thread.voiceCancelled?: true`.
  - `planVoiceStop(threads, running, voiceId): { stop: string[]; cancel: string[]; queues: Record<string, QueuedItem[]> }`: threads to stop, hand-off threads to mark cancelled, and what stays in each affected queue.
  - `cancelVoiceWork(voiceId: string): void` in `actions.ts`.

- [ ] **Step 1: Failing tests**

```ts
const p = planVoiceStop(threads, isRunning, "v");
assert.deepEqual(p.stop.sort(), ["asked", "asked-again", "told", "v"]);
assert.deepEqual(p.cancel.sort(), ["asked", "asked-again"]);             // have an open hand-off card
assert.deepEqual(p.queues.told!.map((q) => q.text), ["my own question"]); // the user's own message stays
assert.deepEqual(p.queues.v, []);
// a thread running only the user's own work is in none of the three
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `cancelVoiceWork` denies live approval cards in that work, marks `cancel`, sets the queues with `queuePaused: false`, then stops the threads. `reportToParent` still updates the hand-off card but queues no notice when the child is `voiceCancelled`, so no new run starts and nothing is spoken.
- [ ] **Step 4: The bridge's `stop` action calls it,** replacing its own stop loop and `clearVoiceQueue` (delete that if nothing else uses it).
- [ ] **Step 5: Run the voiceWork and voiceConversation checks, typecheck and build:host.** Expected: pass.
- [ ] **Step 6: Commit** `fix(voice): stopping a request stops its hand-offs too`

---

### Task 9: What the pill says, and how it looks

**Files:**
- Create: `src/lib/voicePill.ts`, `src/lib/voicePill.check.ts`, `src/lib/stepLabels.ts`, `src/lib/stepLabels.check.ts`, `src/host/voicePillHtml.ts`, `scripts/voice-pill-mock.mjs`

**Interfaces:**
- Produces:
  - `type PillView = { kind: "listening" | "yourTurn" | "missed" | "stopped" } | { kind: "thinking" | "speaking" | "asking"; text: string } | { kind: "working"; text: string; compact: boolean }`
  - `pillView(i: { flash: "missed" | "stopped" | null; asking: string | null; speaking: string | null; collecting: boolean; replyWindow: boolean; heard: string; step: string | null; working: boolean; quietMs: number }): PillView | null`
  - `stepLabel(t: ToolActivity): string`
  - `PILL_HTML: string`, with `window.show(view)` and `window.hidePill()`; its Stop is a `clowder-voice:stop` link.

- [ ] **Step 1: Failing tests**

```ts
const base = { flash: null, asking: null, speaking: null, collecting: false, replyWindow: false, heard: "", step: null, working: false, quietMs: 0 };
assert.equal(pillView(base), null);
assert.deepEqual(pillView({ ...base, collecting: true, working: true }), { kind: "listening" });
assert.deepEqual(pillView({ ...base, working: true, heard: "what's on tomorrow?" }), { kind: "thinking", text: "what's on tomorrow?" });
assert.deepEqual(pillView({ ...base, working: true, heard: "x", step: "Reading a page…" }), { kind: "working", text: "Reading a page…", compact: false });
assert.deepEqual(pillView({ ...base, working: true, heard: "x", quietMs: 10_000 }), { kind: "working", text: "Working…", compact: true });
assert.deepEqual(pillView({ ...base, asking: "Send this to Sam?", speaking: "Send this to Sam?" }), { kind: "asking", text: "Send this to Sam?" });
assert.deepEqual(pillView({ ...base, flash: "stopped", working: true }), { kind: "stopped" });
// Review Focus: first request done, second queued → working is still true → not null
// Review Focus: muted mid-task → nothing collected, working true → "working", not null
// stepLabel
assert.equal(stepLabel({ id: "1", name: "web_fetch", status: "running" }), "Reading a page…");
assert.equal(stepLabel({ id: "1", name: "mcp_composio_X", detail: "Gmail · GMAIL_SEND to sam@x.com", status: "running" }), "Using Gmail…");
assert.equal(stepLabel({ id: "1", name: "something_new", detail: "private words", status: "running" }), "Working…");
```

- [ ] **Step 2: Run.** Expected: modules missing.
- [ ] **Step 3: Implement both pure modules.** Priority, highest first: flash, asking, speaking, collecting, reply window, working. Text is one line, at most 120 characters. Labels cover every name in `MessageList.tsx`'s `TOOL_LABELS` plus the `computer_`, `cloud_`, `browser_` and screen-helper tools. An app name is used only from the part of `detail` before ` · `.
- [ ] **Step 4: Build `PILL_HTML` and the mock.** Read `awwwards`, `transitions-dev` and `emil-design-eng` first, as the user's UI rules require; if they disagree on a duration or easing, ask the user. Start from the take-over banner's styles and toast values. Text is set with `textContent` only, under the banner's CSP. `voice-pill-mock.mjs` writes one page with every state on light and dark backgrounds, with a 120-character text and with reduced motion. Copy: `Listening…`, `Your turn…`, `Didn't catch that`, `Stopped`, and the hint `Say yes or no` when asking.
- [ ] **Step 5: Run both checks, then show the user the mock and wait for approval of the look.** Change it until approved.
- [ ] **Step 6: Commit** `feat(voice): pill states and look`

---

### Task 10: The pill and chime in the app

**Files:**
- Create: `src/host/voicePill.ts`, `src/host/voicePill.check.ts`, `src/lib/chime.ts`, `src/lib/chime.check.ts`
- Modify: `src/host/voiceListen.ts`, `src/host/takeoverOverlay.ts`, `src/host/index.ts`, `src/host/acp.ts`, `src/host/mcpLocal.ts`, `electron/voice-capture.js`, `electron/voice-capture-preload.cjs`, `electron/preload.cjs`, `src/desktop.d.ts`, `src/state/voiceBridge.ts`, `src/components/ListeningDot.tsx`

**Interfaces:**
- Consumes: `PillView`, `pillView`, `stepLabel`, `PILL_HTML`, `voiceWork`, `showPill`, `sounds`.
- Produces:
  - `class PillState { wake(); page(v: PillView | null); ended(); locked(on: boolean); readonly active: boolean; readonly shown: PillView | null }`, taking `{ now, setTimer, onShow }`.
  - `isVoicePillWindow(w)`, `destroyVoicePill()`, `takeoverBarVisible(): boolean`, `onTakeoverBar(cb: (visible: boolean) => void)`.
  - `pillBounds(area: Rect, bannerVisible: boolean): Rect`.
  - `chime(kind: "wake" | "turn"): Float32Array` (16 kHz).
  - Page API: `voiceListen.onWake(cb)`, `voiceListen.pill(view: PillView | null)`.

- [ ] **Step 1: Failing tests**
  - `PillState`: `wake()` shows `listening` at once, before any page message. `ended()` (heard or nothing) with no page message within 3 s hides it. `page(null)` hides. `locked(true)` hides and `locked(false)` shows the latest view again. `active` stays true while locked with work running.
  - `pillBounds`: centred, 16 px above the work area's bottom; with the banner visible, its bottom edge is at least 8 px above the banner's top.
  - `chime`: under 200 ms, peak at most 0.2, starts and ends at 0; "turn" is lower in pitch than "wake".
  - With the real engines (as in `sherpaEngines.check.ts`): silence + chime + silence gives no wake and no speech segment; a chime mixed into `owner.wav` right after the wake phrase still gives the same text.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement the host side.**
  - The window is created like the banner's: not focusable, off the taskbar, no preload, `showInactive`, placed on the pointer's screen each time it appears.
  - Exclude the pill window everywhere `isTakeoverWindow` or `isVoiceCaptureWindow` is excluded today (`index.ts`, `acp.ts`, `mcpLocal.ts`). The banner's "destroy when another window closes" loop must skip it, or hiding the pill would close the banner.
  - With `showPill` off, `PillState` still runs (Task 11 needs `active`) but no window opens.
  - The worker's `wake` calls `PillState.wake()`, plays the chime and broadcasts `voice-listen:wake`. `pillMs` is measured here and added to the next timing.
  - The chime's samples go to the hidden mic window, which plays them in their own `AudioContext`.
- [ ] **Step 4: Implement the page side.** The bridge keeps the `pillView` inputs current: wake, heard, missed, `say` start and end, follow-up window, open card, the latest running tool in `voiceWork`, and `working = voiceWork(…).length > 0`. It sends a view only when it changes, and one on mount (rebuilt from `voiceWork`, or null). `missed` flashes for 2 s, `stopped` for 1 s. `quietMs` counts from the last speech or user action. The "turn" chime plays when the follow-up window opens.
- [ ] **Step 5: `ListeningDot`** gets a ring and the label `Hey Chief is in use` while a view is active.
- [ ] **Step 6: Run the new checks, `takeover.check.ts`, voiceListen, typecheck and build:host.** Expected: pass.
- [ ] **Step 7: Commit** `feat(voice): show and sound when Hey Chief hears you`

---

### Task 11: One stop

**Files:**
- Modify: `src/host/takeover.ts`, `src/host/takeover.check.ts`, `src/host/keyWatch.check.ts`, `src/host/voice/pipeline.ts`, `src/host/voice/pipeline.check.ts`, `src/host/voice/worker.ts`, `src/host/voiceListen.ts`, `src/host/voicePill.ts`, `src/host/index.ts`, `electron/preload.cjs`, `src/desktop.d.ts`, `src/state/voiceBridge.ts`, `src/components/RightPanel.tsx`

**Interfaces:**
- Consumes: `PillState.active`, `cancelVoiceWork`.
- Produces:
  - `watchPlan(o: { screen: boolean; voice: boolean; watchKeys: boolean; rawBroken: boolean }): "raw" | "poll" | null`
  - `watchForVoice(on: boolean): void`
  - `Pipeline.cancel(): void` and worker message `{ type: "cancel" }`: drop what is being collected.
  - `stopVoice(): void` in the host and `voiceListen.onStop(cb)` in the page.

- [ ] **Step 1: Failing tests**

```ts
const w = (o: object) => watchPlan({ screen: false, voice: false, watchKeys: true, rawBroken: false, ...o });
assert.equal(w({}), null);
assert.equal(w({ voice: true }), "raw");
assert.equal(w({ voice: true, watchKeys: false }), null);   // the setting is off: the pill's Stop only
assert.equal(w({ voice: true, rawBroken: true }), null);    // the poll can't see Esc
assert.equal(w({ screen: true, watchKeys: false }), "poll"); // as today
assert.equal(w({ screen: true, voice: true }), "raw");
// voice only: "k" and "m" lines don't pause an agent that starts using the screen afterwards; "e","e" still gives "esc-twice"
// the screen's idle timeout doesn't stop the watcher while voice is active; voice ending stops it when the screen isn't in use
// Pipeline.cancel() while collecting → no "heard" and no "nothing"; the next wake works
```

- [ ] **Step 2: Run the three checks.** Expected: FAIL.
- [ ] **Step 3: Implement the watcher.** In voice-only use, lines reach only `EscTwice`, never the take-over core. A raw watcher that fails in voice-only use doesn't fall back to the poll. `PillState.active` drives `watchForVoice`.
- [ ] **Step 4: Implement the stop.** `stopVoice` silences the worker (`cancel`) and broadcasts the stop. The page interrupts speech, calls `cancelVoiceWork`, resets the conversation to `INITIAL`, clears waiting cards and flashes `stopped`. It says nothing. The pill's Stop link calls `stopVoice`. Esc twice runs today's `escStop`, then `stopVoice` if `PillState.active`. A page that is still handling a heard request when the stop arrives must not start it.
- [ ] **Step 5: Setting copy.** Title and switch label: `Watch the keyboard while agents use this PC or Hey Chief is active`. Text: `Clowder only notices that a key was pressed, never which one, so typing pauses the agent at once and Esc twice stops it, or stops Hey Chief.`
- [ ] **Step 6: Run the three checks, escStop, typecheck and build:host.** Expected: pass.
- [ ] **Step 7: Commit** `feat(voice): Esc twice or the pill stops Hey Chief anywhere`

---

### Task 12: Prove it, then document it

**Files:**
- Modify: `docs/features.md`, `docs/todo.md`, the spec's status line

- [ ] **Step 1: Run every `.check.ts`, `.check.tsx`, `.check.mjs` and `.check.cjs` in the repo as its header says, then typecheck and `npm run build`.** Expected: all pass. Report any that can't run here.
- [ ] **Step 2: In the app, with the user** (dev app from Windows Terminal). Record pass or fail for each:
  1. "What time is it?" in Relaxed answers; in Strict it repeats back first.
  2. "Email <a test address of the user's> the report": one question before sending in Relaxed, two in Strict. Nothing is sent before the answer.
  3. "Click Confirm" on a cloud or private desktop, and an email sent by a teammate reached with `@tell`: both ask.
  4. Ten minutes of TV nearby in Relaxed: nothing starts.
  5. Esc twice from another app while speaking, while working and while asking. Speech stops within 0.2 s; late results aren't spoken.
  6. The pill with the take-over banner, on a second monitor, over a full-screen app, after locking the PC, and after a page reload mid-task. It never takes focus from the app being typed in.
  7. Typing in Notepad while Hey Chief works away from the screen: no pause banner.
- [ ] **Step 3: Timing.** Repeat Task 1's ten requests and show before and after medians against the spec's targets: wake → pill 0.2 s, text ready 1.2 s, first word 3 s, stop → silence 0.2 s. First word may miss until Part 2; say so plainly.
- [ ] **Step 4: Polish.** Run the `transitions-polish` pass on the pill and card, and a `break-ui` pass on long text and 125–200% display scaling.
- [ ] **Step 5: Docs.** Update the "Hey Chief" row in `features.md`. In `todo.md`, mark this part done and list Parts 2 and 3. Draft the release note, including: "Hey Chief now starts straight away. To have it repeat your request first, choose Strict in Settings → Voice."
- [ ] **Step 6: Commit** `docs: Hey Chief feel`
