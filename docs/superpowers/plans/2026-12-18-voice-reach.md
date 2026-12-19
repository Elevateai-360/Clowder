# Voice Reach Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Shorter spoken lists, push-to-talk from any app, and spoken progress lines for "Hey Chief".

**Architecture:** The list cut is an option of the pure sentence splitter that only the voice thread turns on.
Push-to-talk is a global shortcut in the main process, a small always-ready PowerShell helper that reports
only when the shortcut's own keys go up, and two new worker messages that start and end a request in the
pipeline without the wake word; the page treats a press like a wake (or like an answer, when one is
awaited). Progress lines are fixed wording from the pill's step labels, timed by a pure rule on the page.

**Tech Stack:** Electron 38, TypeScript, React, sherpa-onnx worker (utility process), PowerShell helper.

**Spec:** `docs/superpowers/specs/2026-12-18-voice-reach-design.md` (builds on
`docs/superpowers/specs/2026-12-17-voice-feel-design.md`, Part 3).

## Global Constraints

- Windows only, as "Hey Chief" is today. No new cloud services; nothing new sent to a provider.
- Never record, log or send which keys are pressed: the helper reads only the shortcut's own keys, only between press and release, and prints only `up`.
- The microphone is open only while "Hey Chief" is on and listening, or during a push-to-talk press.
- Push-to-talk follows exactly the rules a "Hey Chief" request follows (voice check, Relaxed/Strict, approvals).
- Settings live in `voice-listen.json`, validated on load; old files keep working (defaults: `wakeWord: true`, `pushToTalk: false`, `pushToTalkKeys: "Control+Alt+Space"`, `sayProgress: true`).
- Exact copy: "The rest is in the chat." · "Another app is using {keys}. Pick a different shortcut." · "Hold isn't available; tap to talk." · "Push-to-talk only" · "Voice is on, but nothing starts it" · "Still working on it." · "I need your OK in Clowder." · "When the user asks for a list, put the most important items first: only the first three are read aloud."
- Existing UI patterns and Tailwind; no shadcn. Repo files are LF: never write files with Python text mode (use Edit, or `newline='\n'`).
- Checks run from the repo root with `bash .superpowers/all.sh <check basenames>`; check basenames must be unique.

## Review Focus

1. A press just as a queued sentence is about to start: the request must not be lost (the pipeline drops a collection when speaking turns on). Pinned in Task 6.
2. The shortcut already owned by another app, at start-up or after Change: a status message, no crash, nothing registered. Pinned in Task 5.
3. The helper dying or never starting, including mid-hold: the press ends like a tap (silence ends it), never a 20 s hang. Pinned in Task 5.
4. The PC locking, mute being turned on, or "Hey Chief" turned off during a press: the press is cancelled and the microphone closes. Pinned in Task 5.
5. A list still streaming whose fourth line has only its marker so far ("4. "): no fourth item and no "rest" line is ever spoken out of order, and the "rest" line comes exactly once. Pinned in Task 1.

---

### Task 1: Spoken lists stop after three items

**Files:**
- Modify: `src/lib/speakEarly.ts` (`readySentences`, `nextToSay`)
- Modify: `src/lib/voiceConversation.ts` (`voicePromptSection`)
- Modify: `src/state/voiceBridge.ts` (the two `nextToSay` calls, ~lines 534 and 577)
- Test: `src/lib/speakEarly.check.ts`, `src/lib/agentsVoice.check.ts`, `src/state/voiceBridge.check.ts`

**Interfaces:**
- Produces: `export interface SpeakOptions { short?: boolean }`; `export const LIST_SPOKEN = 3`; `export const REST_LINE = "The rest is in the chat."`;
  `readySentences(text: string, final: boolean, opts?: SpeakOptions): string[]`; `nextToSay(text: string, final: boolean, spoken: string[], opts?: SpeakOptions): string[]`.
  Without `short`, output is unchanged (natural voice `speechPieces` and read-aloud keep reading everything).

- [ ] **Step 1: Write the failing tests** in `speakEarly.check.ts`:

```ts
const S = { short: true };
const list = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. Item ${i + 1} here.`).join("\n");
assert.deepEqual(readySentences(`Top news:\n${list(10)}\nWant more?`, true, S),
  ["Top news:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", REST_LINE], "ten items: three, then the rest line, nothing after");
assert.deepEqual(readySentences(`Top:\n${list(3)}\nAnything else?`, true, S),
  ["Top:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", "Anything else?"], "exactly three: all, no rest line, reply goes on");
assert.deepEqual(readySentences(`Top:\n${list(3)}\n4. `, false, S),
  ["Top:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", REST_LINE], "fourth marker seen while streaming: rest line once");
assert.deepEqual(readySentences(`Top:\n${list(3)}`, false, S).includes(REST_LINE), false, "three so far while streaming: no rest line yet");
assert.deepEqual(readySentences("- a.\n  - nested.\n- b.\n- c.\n- d.", true, S), ["- a.", "- b.", "- c.", REST_LINE], "nested items aren't items or spoken");
assert.deepEqual(readySentences("Two:\n- a.\n- b.\nThen:\n1. x.\n2. y.\n3. z.\n4. w.", true, S),
  ["Two:", "- a.", "- b.", "Then:", "1. x.", "2. y.", "3. z.", REST_LINE], "second list cut the same way");
assert.deepEqual(readySentences("Done.\n> [!TIP]\n> Windows blocks it.\n| a | b |\n|---|---|\n| 1 | 2 |\n![img](x.png)\nhttps://x.com", true, S), ["Done."], "callouts, tables, images, bare links skipped");
assert.deepEqual(readySentences(`Top:\n${list(10)}`, true), readySentences(`Top:\n${list(10)}`, true, {}), "default unchanged");
assert.equal(readySentences(`Top:\n${list(10)}`, true).length, 11, "without short every item is read");
// streaming then final gives no repeats and the same set
const spoken: string[] = [];
for (const cut of [20, 45, 70, 999]) spoken.push(...nextToSay(`Top:\n${list(6)}`.slice(0, cut), cut === 999, spoken, S));
assert.deepEqual(spoken, ["Top:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", REST_LINE]);
```

  How the item text is spoken (with or without its "1." marker) follows what `readySentences` does for list lines today; adjust the expected strings to today's marker handling, not the other way round.

- [ ] **Step 2: Run** `bash .superpowers/all.sh speakEarly` — Expected: FAIL (`REST_LINE` not exported).
- [ ] **Step 3: Implement** in `speakEarly.ts`. With `short`: a list is consecutive lines matching `/^(\d+[.)]|[-*•])\s/` at the list's indent (deeper-indented lines belong to the item before and are skipped); speak items 1–3; when a 4th item line exists (marker complete, even with no text yet) emit `REST_LINE` once and return immediately (nothing later in the text is spoken). Skip `>` lines (whole callouts), table lines (`/^\s*\|/`), image lines (`/^\s*!\[/`) and lines that are only a URL.
- [ ] **Step 4: Run** `bash .superpowers/all.sh speakEarly` — Expected: PASS.
- [ ] **Step 5: Prompt line.** In `agentsVoice.check.ts` add `assert.match(report, /only the first three are read aloud/)` for both modes and the report stage; run `bash .superpowers/all.sh agentsVoice` (FAIL), then append the exact Global Constraints sentence to the first line set in `voicePromptSection` (both modes), run again (PASS).
- [ ] **Step 6: Bridge.** In `voiceBridge.check.ts` add a case: a streaming Chief reply in the voice thread with an intro and 10 numbered items, then finished → spoken lines are the intro, three items and `REST_LINE`, in order, and nothing else of that reply. Run `bash .superpowers/all.sh voiceBridge` (FAIL), pass `{ short: true }` at both `nextToSay` calls in `voiceBridge.ts`, run again (PASS).
- [ ] **Step 7: Commit**

```bash
git add src/lib/speakEarly.ts src/lib/speakEarly.check.ts src/lib/voiceConversation.ts src/lib/agentsVoice.check.ts src/state/voiceBridge.ts src/state/voiceBridge.check.ts
git commit -m "Voice: spoken lists stop after three items, then 'The rest is in the chat.'"
```

### Task 2: Settings, phases and the shortcut rules

**Files:**
- Create: `src/lib/pushToTalk.ts`, `src/lib/pushToTalk.check.ts`
- Modify: `src/lib/voiceListen.ts` (settings type, defaults, phase, status), `src/host/voiceListen.ts` (`validVoiceSettings`, `listenPhase`, `messageFor`), `src/host/index.ts` (`voice-listen:set` handler), `src/desktop.d.ts` if it restates the types
- Test: `src/host/voiceListen.check.ts`

**Interfaces:**
- Produces in `src/lib/voiceListen.ts`: `VoiceListenSettings` gains `wakeWord: boolean; pushToTalk: boolean; pushToTalkKeys: string; sayProgress: boolean`;
  `VoiceListenPhase` gains `"push-only"` (engine running, mic closed between presses) and `"idle"` (main switch on, both ways off);
  `VoiceListenStatus` gains `pushError?: string; holdUnavailable?: true`.
- Produces in `src/lib/pushToTalk.ts`:
  - `export const DEFAULT_PUSH_KEYS = "Control+Alt+Space"`; `export const HOLD_MS = 400`; `export const RELEASE_TAIL_MS = 150`;
  - `pushKeysProblem(accel: string): string | null` — null when allowed; a short reason otherwise;
  - `acceleratorKeys(accel: string): number[] | null` — Windows virtual-key codes of every key in it (Control 0x11, Alt 0x12, Shift 0x10, Space 0x20, A–Z 0x41–0x5A, 0–9 0x30–0x39, F1–F24 0x70–0x87), null if any part is unknown;
  - `pressKind(downAt: number, upAt: number): "tap" | "hold"`;
  - `engineWanted(phase: VoiceListenPhase, s: VoiceListenSettings): boolean`; `micWanted(phase: VoiceListenPhase, pushing: boolean): boolean`;
  - `keysLabel(accel: string): string` ("Control+Alt+Space" → "Ctrl+Alt+Space").

- [ ] **Step 1: Write the failing tests** in `pushToTalk.check.ts`:

```ts
assert.equal(pushKeysProblem("Control+Alt+Space"), null);
assert.equal(pushKeysProblem("Alt+F9"), null);
for (const bad of ["Space", "Shift+A", "Control+Alt+M", "Control+Escape", "Alt+Tab", "Alt+F4", "Control+Alt+Delete", "Control+Shift+Escape", "Super+L", "Control+Alt", ""]) assert.notEqual(pushKeysProblem(bad), null, bad);
assert.deepEqual(acceleratorKeys("Control+Alt+Space"), [0x11, 0x12, 0x20]);
assert.deepEqual(acceleratorKeys("Alt+Shift+K"), [0x12, 0x10, 0x4b]);
assert.equal(acceleratorKeys("Control+Banana"), null);
assert.equal(pressKind(1000, 1399), "tap");
assert.equal(pressKind(1000, 1400), "hold");
assert.equal(keysLabel("Control+Alt+Space"), "Ctrl+Alt+Space");
const base = { ...DEFAULT_VOICE_SETTINGS, enabled: true };
assert.equal(engineWanted("listening", base), true);
assert.equal(engineWanted("muted", base), false);
assert.equal(engineWanted("muted", { ...base, pushToTalk: true }), true, "a press works while muted");
assert.equal(engineWanted("push-only", { ...base, wakeWord: false, pushToTalk: true }), true);
assert.equal(engineWanted("idle", { ...base, wakeWord: false }), false);
assert.equal(engineWanted("locked", { ...base, pushToTalk: true }), false);
assert.equal(micWanted("listening", false), true);
assert.equal(micWanted("push-only", false), false);
assert.equal(micWanted("push-only", true), true);
assert.equal(micWanted("muted", true), true);
```

  In `voiceListen.check.ts`: `validVoiceSettings({})` has `wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true`; a bad `pushToTalkKeys` (e.g. `"Alt+Tab"` or 200 chars) falls back to the default; `listenPhase` with `wakeWord: false, pushToTalk: true` (models ready, unlocked, unmuted) is `"push-only"`; with both off is `"idle"`; with `wakeWord: true` unchanged from today; locked still wins over both.
- [ ] **Step 2: Run** `bash .superpowers/all.sh pushToTalk voiceListen` — Expected: FAIL.
- [ ] **Step 3: Implement** the types, defaults, validation, `listenPhase` (order: off, error, downloading, needs-models, locked, then: `!wakeWord && !pushToTalk` → idle; `!wakeWord` → push-only; muted → muted; else starting/listening — `push-only` also needs the worker up, so return `"starting"` until running), `messageFor` ("Push-to-talk only" for push-only, "Voice is on, but nothing starts it" for idle), and `src/lib/pushToTalk.ts`. Add the four keys to the `voice-listen:set` whitelist in `index.ts` (booleans; `pushToTalkKeys` as string, validated by `validVoiceSettings`).
- [ ] **Step 4: Run** `bash .superpowers/all.sh pushToTalk voiceListen` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Voice: push-to-talk, Hey Chief and progress settings; phases and shortcut rules"` (the files above).

### Task 3: The pipeline and worker take a press

**Files:**
- Modify: `src/host/voice/pipeline.ts`, `src/host/voice/worker.ts`
- Test: `src/host/voice/pipeline.check.ts`

**Interfaces:**
- Consumes: `RELEASE_TAIL_MS` from Task 2.
- Produces:
  - `Pipeline.setWakeWord(on: boolean): void` — off: the spotter is never run while listening.
  - `Pipeline.startPush(): void` — like `openFollowUp` but `followUp: false`, `pushed: true`, `held: true`; works while `speaking` (the page silences itself).
  - `Pipeline.endPush(hold: boolean): void` — `held = false`; when `hold`, the request ends `RELEASE_TAIL_MS` of audio later (finish if anything was heard, else nothing). No-op if not collecting a push.
  - `PipelineEvent` "heard" and "nothing" gain `pushed: boolean`; a pushed heard has `wakeConfirmed: !cut`. A new event `{ kind: "push-listening" }` on the first frame after `startPush`.
  - `ToWorker` gains `{ type: "wake-word"; on: boolean } | { type: "push-start" } | { type: "push-end"; hold: boolean }`; `FromWorker` gains `{ type: "push-listening" }` and `pushed` on heard/nothing.

- [ ] **Step 1: Write the failing tests** in `pipeline.check.ts`, with the file's existing fake engines:
  - wake word off: frames the spotter would accept give no `wake` event;
  - `startPush()` then speech then 2 s of silence while held → no event (silence doesn't end a hold); then `endPush(true)` → `heard` within `RELEASE_TAIL_MS` of audio, with `pushed: true, followUp: false, wakeConfirmed: true` and no "Hey Chief" in the words;
  - tap: `startPush()`, `endPush(false)` at once, speech, then silence → `heard` by the normal quiet rule;
  - `endPush(true)` with nothing said → `nothing` with `pushed: true`;
  - a hold past `maxMs` → heard with `wakeConfirmed: false` (cut), as today;
  - the first frame after `startPush` yields `push-listening` once;
  - `setSpeaking(true)` during a push collection drops it (today's rule kept; the page prevents it).
- [ ] **Step 2: Run** `bash .superpowers/all.sh pipeline` — Expected: FAIL.
- [ ] **Step 3: Implement** in `pipeline.ts` (add `pushed`, `held`, `releaseAt` to the collecting state; skip the "only Hey Chief so far" and early-finish rules while `held`) and map the new messages in `worker.ts`.
- [ ] **Step 4: Run** `bash .superpowers/all.sh pipeline` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Voice pipeline: start and end a request by key press; wake word can be off"`.

### Task 4: The release helper

**Files:**
- Create: `src/host/pushKeys.ts`, `src/host/pushKeys.check.ts`
- Modify: `.superpowers/all.sh` only if the check needs a special case (local, git-ignored)

**Interfaces:**
- Consumes: `acceleratorKeys` from Task 2.
- Produces:
  - `export function pushKeysScript(): string` — PowerShell: `Add-Type` with `GetAsyncKeyState`; loop reading stdin lines; a line `watch 17,18,32` polls those keys every 30 ms until any is up, then writes `up`; a line `stop` ends a watch early. Reads no other key, writes nothing else.
  - `export class PushKeys { constructor(spawn?: typeof import("node:child_process").spawn); start(): boolean; watch(vks: number[], onUp: () => void): void; cancel(): void; dispose(): void; get alive(): boolean; onExit?: () => void }` — spawns `powershell -NoProfile -NonInteractive -Command -` once in `start()` (hidden window), keeps it idle.

- [ ] **Step 1: Write the failing check** `pushKeys.check.ts` (Windows, run by hand like `keyWatch.check.ts`; header comment with the run line): start `PushKeys`, open a small PowerShell window of its own that holds F23+F24 down via `keybd_event` for 600 ms then releases, call `watch([0x86, 0x87], onUp)`, expect exactly one `onUp` between 500 and 1200 ms; `dispose()` ends the process. Also a pure part: `pushKeysScript()` contains `GetAsyncKeyState` and no `GetKeyboardState`/`SetWindowsHookEx`.
- [ ] **Step 2: Run** `npx esbuild src/host/pushKeys.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/pushKeys.cjs && node node_modules/.cache/pushKeys.cjs` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `src/host/pushKeys.ts`.
- [ ] **Step 4: Run** the same command (don't type meanwhile) — Expected: `ok`.
- [ ] **Step 5: Commit** `git commit -m "Push-to-talk: a helper that tells when the shortcut's own keys are released"`.

### Task 5: The press in the main process

**Files:**
- Create: `src/host/voice/pushController.ts`, `src/host/voice/pushController.check.ts`
- Modify: `src/host/voiceListen.ts` (register/unregister, engine and mic by `engineWanted`/`micWanted`, wire the controller, `push-listening` → chime + pill wake, status fields), `electron/voice-capture.js` + `electron/voice-capture-preload.cjs` (pause/resume the mic on `voice:mic`), `src/host/index.ts` (`onPush: () => broadcast("voice-listen:push")`, warm the natural voice as on wake)

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: `export class PushController` with deps `{ now(): number; canPress(): boolean /* engine up, not locked, main switch on */; toWorker(m: ToWorker): void; setMic(on: boolean): void; keys: { alive: boolean; watch(vks: number[], onUp: () => void): void; cancel(): void }; vks: number[]; onPush(): void }` and methods `press(): void`, `heardOrNothing(): void` (the push request ended), `helperExited(): void`, `cancel(): void` (lock, mute on, Hey Chief/push turned off, stop), `get pushing(): boolean`.
  Page message: `"voice-listen:push"` (no payload).

- [ ] **Step 1: Write the failing tests** in `pushController.check.ts` with fakes:
  - `press()` when `canPress()` → `setMic(true)`, `toWorker({type:"push-start"})`, `onPush()` once, and `keys.watch(vks, …)`;
  - onUp after 300 ms → `toWorker({type:"push-end", hold:false})`; after 900 ms → `{hold:true}`;
  - `press()` again while pushing → nothing;
  - `press()` when `!canPress()` (locked/off) → nothing at all;
  - `keys.alive === false` → push-start then push-end `{hold:false}` at once (every press a tap);
  - `helperExited()` mid-hold → `push-end {hold:false}`;
  - `heardOrNothing()` → `setMic(false)`, `pushing` false;
  - `cancel()` during a push → `toWorker({type:"cancel"})`, `keys.cancel()`, `setMic(false)`.
  In `voiceListen.check.ts` (pure parts only): extract `pushStatus(registered: boolean, accel: string, helperAlive: boolean): Pick<VoiceListenStatus, "pushError" | "holdUnavailable">`; a failed registration gives `pushError` "Another app is using Ctrl+Alt+Space. Pick a different shortcut."; a dead helper gives `holdUnavailable: true`.
- [ ] **Step 2: Run** `bash .superpowers/all.sh pushController voiceListen` — Expected: FAIL.
- [ ] **Step 3: Implement** `pushController.ts`, `pushStatus`, and the wiring in `voiceListen.ts`:
  - register `pushToTalkKeys` with `globalShortcut` when `enabled && pushToTalk && engineWanted(...)`;
  - re-register on Change, unregister on off/quit;
  - start/dispose `PushKeys` with it;
  - `evaluate()` uses `engineWanted`;
  - the capture window's mic follows `micWanted(phase, controller.pushing)`; the host's `setMic(false)` only closes it when `micWanted` says so;
  - send `wake-word` to the worker on ready and on change;
  - on worker `push-listening`, play the wake chime and call the pill's wake, exactly as a wake does;
  - on heard/nothing with `pushed`, call `controller.heardOrNothing()`;
  - `cancel()` on lock, mute-on, settings off and `stopVoice`.
- [ ] **Step 4: Run** `bash .superpowers/all.sh pushController voiceListen voicePill` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Push-to-talk: the shortcut starts a request from any app; the mic opens only for the press"`.

### Task 6: The page treats a press like a wake or an answer

**Files:**
- Modify: `electron/preload.cjs` (`onPush`), `src/desktop.d.ts`, `src/lib/voiceListen.ts` (`VoiceHeard.pushed?: boolean`, `VoiceMissed.pushed?: boolean`), `src/state/voiceBridge.ts`
- Test: `src/state/voiceBridge.check.ts`

**Interfaces:**
- Consumes: `"voice-listen:push"` (Task 5), `pushed` on heard/missed (Task 3 via host).
- Produces: `voiceListen.onPush(cb: () => void): () => void` in the preload API.

- [ ] **Step 1: Write the failing tests** in `voiceBridge.check.ts` (extend its fake `voiceListen` API with `onPush`):
  - while a reply is being spoken with two more sentences queued, a push → the current sentence stops (`stopSpeaking` called), the queued two are never said, no reply window opens; running work is not cancelled;
  - a push, then a sentence that becomes ready before the heard → not said until after the heard (held by `pill.collecting`);
  - a pushed heard "what time is it" with nothing awaited → new request (`send`);
  - Strict: after a repeat-back "Shall I …?", a pushed heard "yes" → confirms (same as a reply-window "yes"), not a new request;
  - an approval question open, a pushed heard "yes" → answers it through the `answering` voice-check path;
  - a pending approval card whose question was cut by the push stays pending and is asked again after the new request's reply;
  - a pushed `missed` → no false-wake audit entry.
- [ ] **Step 2: Run** `bash .superpowers/all.sh voiceBridge` — Expected: FAIL.
- [ ] **Step 3: Implement** in `voiceBridge.ts`:
  - `onPush`: clear the flash, `sends++` (drops the rest of a reply being spoken, as a new send does), `interrupt("push-to-talk")`, `stopSpeaking()`, `pill.collecting = true`, `pill.replyWindow = false`, `showPill(true)`;
  - in `heard()`: `const followUp = h.followUp || (h.pushed === true && !quiet())`, used in place of `h.followUp` throughout (gate, `woken`, `again`, `feed`);
  - in `onMissed`: skip the audit when `m.pushed`.
- [ ] **Step 4: Run** `bash .superpowers/all.sh voiceBridge` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Push-to-talk in the page: a press silences the reply and listens, or answers what's asked"`.

### Task 7: The Voice card

**Files:**
- Modify: `src/components/VoiceSection.tsx`
- Test: `src/components/voiceSection.check.tsx`

**Interfaces:**
- Consumes: settings and status fields from Task 2/5; `keysLabel`, `pushKeysProblem` from Task 2.

- [ ] **Step 1: Write the failing tests** in `voiceSection.check.tsx` (render with the file's helpers):
  - with the main switch on: toggles labelled `"Hey Chief"` (on), `Push-to-talk` (off) and `Say what it's doing` (on) render, and the shortcut reads `Ctrl+Alt+Space` with a `Change` button;
  - turning Push-to-talk on calls `onChange({ pushToTalk: true })`;
  - `status.pushError` shows its text; `status.holdUnavailable` shows "Hold isn't available; tap to talk.";
  - with the main switch off none of the three render;
  - the consent text no longer contains "The microphone stays on while this is on." and says it is on while "Hey Chief" is on, otherwise only while the shortcut is pressed;
  - Change: the next key combination pressed in the card is sent as an accelerator (`Control+Alt+K`); one that `pushKeysProblem` rejects shows the reason and sends nothing; Esc cancels recording.
- [ ] **Step 2: Run** `bash .superpowers/all.sh voiceSection` — Expected: FAIL.
- [ ] **Step 3: Implement** inside the existing `on && …` block, above the Relaxed/Strict choice, in the card's existing toggle style; consent line: `The microphone is on while "Hey Chief" is on, and otherwise only while you hold the push-to-talk shortcut. Audio isn't kept. The first time, it downloads the speech model ({PARAKEET_MB} MB, once).`
- [ ] **Step 4: Run** `bash .superpowers/all.sh voiceSection` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Voice card: Hey Chief, push-to-talk with its shortcut, and say what it's doing"`.

### Task 8: Spoken progress

**Files:**
- Create: `src/lib/voiceProgress.ts`, `src/lib/voiceProgress.check.ts`
- Modify: `src/lib/stepLabels.ts` (`currentStepOf`), `src/state/voiceBridge.ts`
- Test: `src/state/voiceBridge.check.ts`

**Interfaces:**
- Produces:
  - `currentStepOf(threads: Thread[]): { label: string; threadId: string } | null` (`currentStep` becomes `currentStepOf(...)?.label ?? null`);
  - `progressWords(label: string, botName?: string): string` — "Searching the web…" → "Searching the web."; with "Mira" → "Mira is searching the web."; "Working…" → "Still working on it." / "Mira is still working on it."; `"Waiting for your OK in Clowder…"` → "I need your OK in Clowder." (never prefixed);
  - `export const PROGRESS = { firstMs: 4000, everyMs: 12000, max: 3 }`;
  - `nextProgress(o: { now: number; quietSince: number; lastAt: number | null; said: number; last: string | null; line: string | null; tapSaid: boolean }): string | null`.

- [ ] **Step 1: Write the failing tests** in `voiceProgress.check.ts`:

```ts
const o = { now: 10_000, quietSince: 5_000, lastAt: null, said: 0, last: null, line: "Searching the web.", tapSaid: false };
assert.equal(nextProgress({ ...o, now: 8_999 }), null, "under 4 s quiet");
assert.equal(nextProgress({ ...o, now: 9_000 }), "Searching the web.");
assert.equal(nextProgress({ ...o, said: 1, lastAt: 9_000, now: 20_000, quietSince: 9_500, line: "Reading a page." }), null, "under 12 s since the last line");
assert.equal(nextProgress({ ...o, said: 1, lastAt: 9_000, now: 21_000, quietSince: 9_500, line: "Reading a page." }), "Reading a page.");
assert.equal(nextProgress({ ...o, said: 3, lastAt: 0, now: 99_000 }), null, "three per request");
assert.equal(nextProgress({ ...o, said: 1, lastAt: 0, now: 99_000, last: "Searching the web." }), null, "not the same line twice in a row");
assert.equal(nextProgress({ ...o, line: null }), null, "no step, no line");
assert.equal(nextProgress({ ...o, line: "I need your OK in Clowder.", tapSaid: true }), null, "tap line once per request");
assert.equal(progressWords("Searching the web…"), "Searching the web.");
assert.equal(progressWords("Searching the web…", "Mira"), "Mira is searching the web.");
assert.equal(progressWords("Working…", "Mira"), "Mira is still working on it.");
assert.equal(progressWords("Waiting for your OK in Clowder…", "Mira"), "I need your OK in Clowder.");
```

  In `voiceBridge.check.ts` (fake timers as the file already uses): a voice request whose run sits in a `web_search` tool with nothing spoken → "Searching the web." is said once at ~4 s; a teammate's thread in `web_fetch` names the teammate; `sayProgress: false` → nothing; no line while an approval question is being asked, during the reply window, or while `pill.collecting`; at most three lines per request, and the count resets on the next request; a push or Esc stops a progress line like any speech.
- [ ] **Step 2: Run** `bash .superpowers/all.sh voiceProgress voiceBridge stepLabels` — Expected: FAIL.
- [ ] **Step 3: Implement** `voiceProgress.ts`, `currentStepOf`, and in `voiceBridge.ts`:
  - a progress check at least once a second while the pill shows work;
  - it speaks only when `!current && !asking && !cards.length && !pill.collecting && !pill.replyWindow && !pill.deciding && quiet()` and `sayProgress` is on (read with the other settings);
  - it uses the step from `currentStepOf` on the same `work` list the pill uses, with the bot's name when the thread isn't the voice thread;
  - before saying, it re-reads the step and drops the line if the step changed;
  - per-request counters reset where a new request is sent;
  - `pillBusy()` runs after a progress line, as after any speech.
- [ ] **Step 4: Run** `bash .superpowers/all.sh voiceProgress voiceBridge stepLabels` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Voice: say what it's doing during long work, from the pill's step"`.

### Task 9: Docs and the whole suite

**Files:**
- Modify: `docs/features.md` (voice rows: push-to-talk, spoken progress, three-item lists), `docs/todo.md` (tick the voice Parts 1–3 lines that shipped or are built)

- [ ] **Step 1: Update the docs.**
- [ ] **Step 2: Run the full suite** in the background (about 14 minutes):
  `bash .superpowers/all.sh $(git ls-files -co --exclude-standard | grep -E '\.check\.(ts|tsx|mjs|cjs)$' | xargs -n1 basename | sed -E 's/\.check\..*//' | grep -v '^keyWatch$' | grep -v '^pushKeys$' | sort -u)` — Expected: every check passes.
- [ ] **Step 3: Run** `npx tsc -p tsconfig.json --noEmit` then `npm run build` — Expected: no errors, build succeeds.
- [ ] **Step 4: Check line endings:** `git diff --stat origin/main` shows no whole-file churn.
- [ ] **Step 5: Commit** `git commit -m "Docs: push-to-talk, spoken progress and shorter spoken lists"`.
