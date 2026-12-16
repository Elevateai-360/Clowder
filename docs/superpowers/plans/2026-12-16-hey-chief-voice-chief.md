# Hey Chief: Voice Thread and Chief Conversation (Plan 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** What the user says after "Hey Chief" goes to the Chief of Staff in one voice thread. The Chief repeats the request back and acts only after "yes", its replies are spoken, and the user can answer within 8 s without saying the wake word again.

**Architecture:** A pure conversation state machine in `src/lib/voiceConversation.ts` decides what happens next. A page bridge, `src/state/voiceBridge.ts` (same shape as `mobileBridge.ts`), carries it out through existing actions: `newThread`, a new exported `sendVoiceMessage`, `stopThread`, and `speak`/`stopSpeaking`. The host gains a `missed` event plus `speaking` and `followUp` calls into the Plan 1 controller. A per-thread `voice` field adds a voice section to the system prompt and turns tools off for the repeat-back turn, so the Chief cannot act before "yes".

**Tech Stack:** Electron 38, React + TypeScript, the existing store and actions, browser `speechSynthesis` via `src/lib/voice.ts`.

**Spec:** `docs/superpowers/specs/2026-12-16-hey-chief-voice-design.md` (§3 A conversation, §4 Page, §5 Who does the work; build order item 2). Builds on Plan 1, `docs/superpowers/plans/2026-12-16-hey-chief-voice-engine.md`, which is implemented.

> **Changed after the final review (2026-12-16):** the repeat-back is no longer an agent run with tools off. `restateVoiceRequest` makes one plain completion (CLI-agent Chiefs get `You said: "…". Shall I go ahead?`). The stage travels on each message (`Message.voiceTurn`, `QueuedItem.voiceTurn`; `Thread.voice` is a marker), and act runs get an act or report prompt from the last message. `setVoiceStage` is gone. See the ledger for why.

## Global Constraints

- The Chief is `bots.find((b) => b.chief && !b.hidden)`. There is no other way to identify it.
- Each Chief has one voice thread. It is a normal chat thread (tools on), titled `Voice`, marked `voice` on the Thread, and created with `open: false` so it never steals the current tab.
- **Repeat-back.** Every new wake-word request first gets a turn with tools and delegation off. In that turn the Chief restates the request in one sentence ending in a question. It acts only after a yes-answer.
- **Follow-up window.** It opens only after a spoken reply ends naturally (not after Esc or "stop") and lasts 8 s. The 8 s comes from Plan 1's `followUpMs: 8000`, and the worker owns the timer.
- **Answers** (spec §6; Plan 3 reuses `classifyAnswer`):
  - Yes-answers: `yes`, `yeah`, `yep`, `sure`, `ok`, `okay`, `go ahead`, `do it`, `please do`, `yes send it`. A text counts as yes when its first words are one of these and it contains no no-word.
  - No-answers: `no`, `nope`, `stop`, `cancel`, `wait`, `don't`.
  - Anything else is a correction.
- **Stop command:** the whole request, normalised, is one of `stop`, `stop talking`, `be quiet`, `cancel`, `never mind`, `nevermind`. It stops speech and any voice-thread run.
- **Spoken copy, exactly:**
  - `Sorry, I didn't catch that.` when a wake gives no words. Not said when a follow-up window passes silently.
  - `Okay, I won't.` after a no-answer to a repeat-back.
  - `Sorry, something went wrong. The details are in the voice thread.` when a voice-thread reply ends in an error.
  - `I can't find your Chief of Staff. Pick one in Settings, You & your agents.` when there is no Chief.
- Spoken replies use the Chief's own voice (`bot.voice`) through `speak()`. The spoken text drops lines starting with `@ask(` or `@tell(` and is capped by `speakable()`.
- While Clowder speaks, the host is told (`speaking(true)` … `speaking(false)`) so the wake-word spotter ignores it (Plan 1).
- Nothing in this plan writes audio or sends it anywhere. Only text enters the thread, like a typed message.
- The existing auto-speak (`bot.speakReplies`, `actions.ts:500`) must not also speak voice-thread replies.
- **Tests:** pure logic only, in `*.check.ts` files run with `npx esbuild <file> --bundle --platform=node --outfile=node_modules/.cache/<name>.cjs && node node_modules/.cache/<name>.cjs`.
- **Typecheck and build:** typecheck with `npx tsc -p tsconfig.json --noEmit` (never emit). The app build is `npx vite build`.
- Use LF line endings. Don't touch the uncommitted take-over files or `supabase/functions/contact/index.ts`.

### Rulings made while planning (each with its cost if wrong)

- **"Hey Chief, stop" can't interrupt speech in Plan 2.**
  - Why: the spotter is deaf while Clowder speaks (spec §4), so barging in needs echo cancellation. That moves to Plan 6.
  - What works now: Esc stops speech, and "Hey Chief, stop" works between replies and stops a running request.
  - Cost if wrong: the user presses Esc to cut off a long reply.
- **A busy Chief hands off through its prompt; there is no real queue.**
  - When another Chief thread is running, the act turn's prompt says so. It tells the Chief to hand off with `@ask(Name):`, or else say it will do the job when free.
  - The voice thread may still run alongside the Chief's other thread. Real waiting comes with the screen lease (Plan 4).
  - Cost if wrong: with delegation off, a busy Chief does the job in parallel.
- **Follow-ups inside a conversation skip the repeat-back.**
  - Only a new wake-word request is repeated back. "Read it" or "make it shorter" said in the window go straight to the Chief with tools.
  - Risky actions are still confirmed by Plan 3's approval cards.
  - Cost if wrong: a misheard follow-up acts without a restatement, until Plan 3 covers risky ones.
- **Audit log entries for voice requests move to Plan 3**, together with spoken approvals. Cost if wrong: until then, voice requests are only visible in the voice thread.

## Review Focus

1. **A reply that finishes after the user has moved on.** A new wake request arrives while the previous reply is still running or speaking. Expect the old speech to stop, the new request to queue behind the run as a typed message would, and no stale follow-up window.
2. **A hand-off result that comes back minutes later.** The teammate's answer triggers a "Replies to…" run in the voice thread. Expect it to be spoken once, and old replies never to be spoken again after an app restart.
3. **A "yes" that arrives after the 8 s window.** It comes in as a fresh wake request. Expect it to be treated as a new request (restated), never as approval of the earlier one.
4. **The Chief is deleted, hidden, or changed while a voice thread exists.** Expect the bridge to use the current Chief, create that Chief's own voice thread, and never send to a hidden bot.
5. **Esc while nothing is speaking, or speech that ends with an error** (for example, no voices installed). Expect Esc to do nothing outside voice speech, and `speaking(false)` to always be sent so the spotter never stays deaf.

---

### Task 1: Conversation logic (pure)

**Files:**
- Create: `src/lib/voiceConversation.ts`
- Test: `src/lib/voiceConversation.check.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  export type Answer = "yes" | "no" | "other";
  export function classifyAnswer(text: string): Answer;
  export function isStopCommand(text: string): boolean;
  export function spokenText(reply: string): string;          // drops @ask(/@tell( lines, trims
  export type VoiceStage = "restate" | "act";
  export function voicePromptSection(stage: VoiceStage, busyWith: string[]): string;
  export type ConvState = { awaiting: "none" | "confirm" | "followup" };
  export type ConvEvent =
    | { kind: "heard"; text: string; followUp: boolean }
    | { kind: "missed"; followUp: boolean }
    | { kind: "reply"; stage: VoiceStage }                     // a voice-thread reply finished and was spoken to the end
    | { kind: "interrupted" };                                 // Esc during speech
  export type ConvAction =
    | { kind: "send"; text: string; stage: VoiceStage }
    | { kind: "say"; text: string }                            // speak a fixed line, no follow-up after
    | { kind: "stop" }                                         // stop speech and any voice-thread run
    | { kind: "followUp" };                                    // open the 8 s window
  export const INITIAL: ConvState;                             // { awaiting: "none" }
  export function nextStep(state: ConvState, ev: ConvEvent): { state: ConvState; actions: ConvAction[] };
  export const SAY: { missed: string; wont: string; failed: string; noChief: string }; // exact copy from Global Constraints
  ```

Transition table (the code must match it exactly):

| state.awaiting | event | actions | next awaiting |
|---|---|---|---|
| any | heard, `isStopCommand` | `stop` | none |
| any | heard, followUp=false | `send(text,"restate")` | confirm |
| confirm | heard, followUp, `yes` | `send(text,"act")` | none |
| confirm | heard, followUp, `no` | `say(SAY.wont)` | none |
| confirm | heard, followUp, `other` | `send(text,"restate")` | confirm |
| followup | heard, followUp | `send(text,"act")` | none |
| none | heard, followUp | `send(text,"restate")` | confirm |
| any | missed, followUp=false | `say(SAY.missed)` | unchanged |
| any | missed, followUp=true | none | none |
| any | reply, stage restate | `followUp` | confirm |
| any | reply, stage act | `followUp` | followup |
| any | interrupted | none | none |

- [ ] **Step 1: Write the failing test.** Create `src/lib/voiceConversation.check.ts` with `node:assert/strict` and at least these asserts:
  ```ts
  assert.equal(classifyAnswer("Yes."), "yes");
  assert.equal(classifyAnswer("yes, send it"), "yes");
  assert.equal(classifyAnswer("Go ahead please"), "yes");
  assert.equal(classifyAnswer("Okay."), "yes");
  assert.equal(classifyAnswer("No, make it shorter"), "no");
  assert.equal(classifyAnswer("yes but don't send it"), "other");   // a no-word inside a yes is not a yes
  assert.equal(classifyAnswer("wait"), "no");
  assert.equal(classifyAnswer("make it shorter"), "other");
  assert.equal(classifyAnswer("yesterday's email"), "other");      // word boundary
  assert.equal(isStopCommand("Stop."), true);
  assert.equal(isStopCommand("never mind"), true);
  assert.equal(isStopCommand("stop the music on YouTube"), false);
  assert.equal(spokenText("On it.\n@ask(Mira): draft the email\nI'll tell you."), "On it.\nI'll tell you.");
  assert.match(voicePromptSection("restate", []), /restate/i);
  assert.match(voicePromptSection("restate", []), /Shall I/);
  assert.doesNotMatch(voicePromptSection("act", []), /busy/i);
  assert.match(voicePromptSection("act", ["Weekly report"]), /Weekly report/);
  assert.match(voicePromptSection("act", ["Weekly report"]), /@ask\(/);
  // table rows
  let r = nextStep(INITIAL, { kind: "heard", text: "draft an email", followUp: false });
  assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "send", text: "draft an email", stage: "restate" }] });
  r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "yes", followUp: true });
  assert.deepEqual(r.actions, [{ kind: "send", text: "yes", stage: "act" }]);
  r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "no", followUp: true });
  assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "Okay, I won't." }] });
  r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "yes", followUp: false });   // late yes = new request
  assert.deepEqual(r.actions, [{ kind: "send", text: "yes", stage: "restate" }]);
  r = nextStep({ awaiting: "confirm" }, { kind: "missed", followUp: true });
  assert.deepEqual(r, { state: { awaiting: "none" }, actions: [] });
  r = nextStep({ awaiting: "none" }, { kind: "missed", followUp: false });
  assert.deepEqual(r.actions, [{ kind: "say", text: "Sorry, I didn't catch that." }]);
  r = nextStep({ awaiting: "followup" }, { kind: "heard", text: "Stop", followUp: true });
  assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "stop" }] });
  r = nextStep({ awaiting: "none" }, { kind: "reply", stage: "act" });
  assert.deepEqual(r, { state: { awaiting: "followup" }, actions: [{ kind: "followUp" }] });
  r = nextStep({ awaiting: "followup" }, { kind: "interrupted" });
  assert.deepEqual(r, { state: { awaiting: "none" }, actions: [] });
  ```
- [ ] **Step 2: Run it and see it fail** (module not found).
- [ ] **Step 3: Implement `src/lib/voiceConversation.ts`.**
  - Normalise answers by lowercasing, stripping punctuation and matching whole words.
  - `voicePromptSection` returns a `## Voice conversation` section. It always says: replies are spoken aloud, so keep them to one or two sentences; never read out long lists unless asked; always confirm before sending, deleting, paying, posting or sharing. Then, by case:
    - `restate`: "This turn, only restate what the user wants in one plain sentence and end with a question such as 'Shall I …?'. Don't use tools or hand off yet. If the words look misheard, restate your best guess."
    - `act` with `busyWith` non-empty: "You're busy with: <titles joined by ', '>. Don't do this yourself. Say so in one sentence, then on its own line hand it off with @ask(Name): to the free teammate whose role fits best. If no teammate fits, say you'll do it when you're free."
    - `act` with nothing busy: "The user said yes or asked a follow-up. Do it now, then reply in one or two sentences."
- [ ] **Step 4: Run the check (it must pass)**, then `npx tsc -p tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** `feat(voice): conversation state machine for Hey Chief` (skip if the user hasn't authorised commits).

### Task 2: Host channels: missed, speaking, followUp

**Files:**
- Modify: `src/host/voiceListen.ts` (deps gain `onMissed`; a worker `nothing` message calls `onMissed`)
- Modify: `src/host/index.ts` (broadcast `voice-listen:missed`; IPC `voice-listen:speaking` and `voice-listen:follow-up`)
- Modify: `electron/preload.cjs`, `src/desktop.d.ts`, `src/lib/voiceListen.ts` (type `VoiceMissed`)
- Test: `src/host/voiceListen.check.ts` (only if the forwarding is a pure helper); re-run `src/host/voice/worker.check.cjs` (expectations unchanged)

**Interfaces:**
- Consumes: Plan 1's `setVoiceSpeaking(on: boolean)`, `openVoiceFollowUp()`, and the worker message `{ type: "nothing"; followUp: boolean }`.
- Produces, on `window.desktop.voiceListen`:
  ```ts
  onMissed(cb: (m: VoiceMissed) => void): () => void;   // VoiceMissed = { followUp: boolean; at: number }
  speaking(on: boolean): void;                          // ipcRenderer.send("voice-listen:speaking", on)
  followUp(): void;                                     // ipcRenderer.send("voice-listen:follow-up")
  ```

- [ ] **Step 1: Forward and wire the events.**
  - In `voiceListen.ts`, forward worker `nothing` messages to `deps.onMissed({ followUp, at: Date.now() })`, with the same generation guard as `heard`.
  - In `index.ts`, add `onMissed: (m) => broadcast("voice-listen:missed", m)`.
  - Add `ipcMain.on("voice-listen:speaking", (_e, on) => setVoiceSpeaking(on === true))` and `ipcMain.on("voice-listen:follow-up", () => openVoiceFollowUp())`.
  - Both handlers accept messages only from the main window's webContents, using the same check as the other `voice-listen:*` handlers.
- [ ] **Step 2: Add the preload entries and types.** Add the three preload entries and their `desktop.d.ts` types. `VoiceMissed` goes in `src/lib/voiceListen.ts` (Plan 1 ruling R1: shared types live there).
- [ ] **Step 3: Confirm Plan 1 behaviour by reading the code.**
  - `setVoiceSpeaking(false)` also starts the 300 ms echo tail.
  - `openVoiceFollowUp()` is ignored while muted, locked or off.
  - A follow-up that arrives before the worker is ready is dropped; that's fine.
- [ ] **Step 4: Run the checks:** `npm run build:host`, the worker harness (the Plan 1 command; it must PASS), the voiceListen check and `tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(voice): missed event and speaking/follow-up channels` (skip if not authorised).

### Task 3: Voice threads in the run path

**Files:**
- Modify: `src/types.ts` (Thread `voice?: { stage: VoiceStage; busyWith?: string[] }`; Message `voice?: true`)
- Modify: `src/state/actions.ts` (newThread opt `voice`; restate turn has tools off; skip auto-speak; export `sendVoiceMessage`)
- Modify: `src/lib/agents.ts` (`buildSystemPrompt` appends `voicePromptSection`)

**Interfaces:**
- Consumes: Task 1's `VoiceStage` and `voicePromptSection`.
- Produces:
  ```ts
  // actions.ts
  export function newThread(botId: string, opts: { …existing; voice?: Thread["voice"] }): string;
  export function setVoiceStage(threadId: string, stage: VoiceStage, busyWith: string[]): void;
  export async function sendVoiceMessage(threadId: string, text: string): Promise<void>;
  ```

- [ ] **Step 1: Add the voice section to the prompt.** In `buildSystemPrompt`, if `thread.voice` is set, push `voicePromptSection(thread.voice.stage, thread.voice.busyWith ?? [])` just before the final `return parts.join("\n\n")`.
- [ ] **Step 2: Turn tools off for the restate turn.**
  - In `runAgentOnce`, define `const toolsOff = thread.toolsOff || thread.voice?.stage === "restate"`.
  - Use it wherever `thread.toolsOff` gates tools or delegation today: `allowDelegation` (~:516), the host tool config (~:582), and the browser-preview tool path if it reads `toolsOff`.
  - Skip `checkBeforeDone` for a restate turn.
- [ ] **Step 3: Keep auto-speak off voice threads.** On the auto-speak line (`actions.ts:500`), add `&& !thread2.voice` so the bridge is the only thing that speaks voice-thread replies.
- [ ] **Step 4: Add `sendVoiceMessage` and `setVoiceStage`.**
  - `sendVoiceMessage(threadId, text)` appends a user message with `voice: true` and runs the Chief.
  - When the thread is busy, it does exactly what `sendUserMessage` does for a busy thread: it queues the message behind the run.
  - It does not parse `@Name` mentions; text from speech is sent as if typed.
  - `setVoiceStage` patches `thread.voice`.
- [ ] **Step 5: Run the checks:** `tsc --noEmit`, `npx vite build`, and any existing check that imports `agents.ts` (grep for `agents.check` and run it if it exists).
- [ ] **Step 6: Commit** `feat(voice): voice threads, repeat-back turn without tools` (skip if not authorised).

### Task 4: The voice bridge

**Files:**
- Create: `src/state/voiceBridge.ts`
- Modify: `src/App.tsx` (mount `useEffect(() => answerVoice(), [])` next to `answerMobile`)
- Modify: `src/state/mobileBridge.ts` (export `agentSets` unchanged)
- Modify: `docs/features.md`, `docs/code-map.md`, `docs/todo.md` (item 10: Plan 2 implemented)

**Interfaces:**
- Consumes:
  - Task 1: `nextStep`, `INITIAL`, `SAY`, `spokenText`.
  - Task 2: `onHeard`, `onMissed`, `speaking`, `followUp`.
  - Task 3: `newThread({voice})`, `setVoiceStage`, `sendVoiceMessage`.
  - Existing: `stopThread`, `isRunning`, `agentSets`, and `speak`/`stopSpeaking` from `src/lib/voice.ts`.
- Produces: `export function answerVoice(): () => void`. It returns a no-op straight away if `window.desktop?.voiceListen` is missing or `window.desktop.worker` is set (the same guard as `answerMobile`).

Behaviour:
- **Chief and thread.**
  - On every heard event, look up the current Chief. If there is none, `say(SAY.noChief)`.
  - The voice thread is the newest thread with `botId === chief.id && voice`.
  - If there is none, create it with `newThread(chief.id, { title: "Voice", open: false, voice: { stage: "restate" } })`.
- **Acting on `send`:**
  1. Compute `busyWith`: the titles of the Chief's other running threads (`isRunning` or a streaming last message), not counting the voice thread.
  2. Call `setVoiceStage(threadId, stage, stage === "act" ? busyWith : [])`.
  3. Stop any voice speech first.
  4. Call `sendVoiceMessage(threadId, text)`.
- **`stop`:** call `stopSpeaking()`, and call `stopThread(voiceThreadId)` if the thread is running.
- **`say`:** speak the line, with no follow-up afterwards.
- **Speaking.** Every utterance goes through one `say(text, followUpAfter)` helper:
  - It calls `voiceListen.speaking(true)`, then `await speak(text, chief.voice || undefined)`.
  - It **always** calls `speaking(false)` in a `finally`.
  - It calls `voiceListen.followUp()` only if `followUpAfter` is set and the speech wasn't interrupted.
- **Interrupting.**
  - A module-level `interrupted` flag is set by Esc and by `stop`, and cleared when a new utterance starts.
  - Esc is a `keydown` listener on `window`, active only while a bridge utterance is playing. It calls `stopSpeaking()` and feeds `{kind:"interrupted"}`.
- **Speaking replies.**
  - Subscribe to the store and watch the voice thread for bot messages that meet all of:
    - `runDone`;
    - `completion === "finished"` and `body.kind === "text"`;
    - `at` after the bridge started;
    - not yet in a `spoken` Set of message ids.
  - Mark each message as spoken before speaking it.
  - Speak `spokenText(body.text)`. When the speech ends naturally, feed `{kind:"reply", stage: thread.voice.stage}` and apply the resulting `followUp` action.
  - A finished message with `body.kind === "error"` speaks `SAY.failed` once.
  - This also covers "Replies to your question…" runs after a hand-off (Review Focus 2).
- **Unmount.** The returned function unsubscribes the store and both IPC listeners, and removes the Esc listener.

- [ ] **Step 1: Share the busy test.** Export `agentSets` from `mobileBridge.ts`, or a smaller `isAgentBusy` if the bridge only needs the running-threads test. Reuse it rather than copying it.
- [ ] **Step 2: Write `src/state/voiceBridge.ts`** as described. Keep the decisions in `nextStep`; the bridge only carries out actions.
- [ ] **Step 3: Mount it in `App.tsx`.**
- [ ] **Step 4: Update the docs.**
  - `features.md`: what a voice conversation does now.
  - `code-map.md`: add `voiceConversation.ts` and `voiceBridge.ts`.
  - `todo.md` item 10: "Plan 2 (Chief conversation) implemented, awaiting the in-app test".
- [ ] **Step 5: Run the checks:** `tsc --noEmit`, `npx vite build` and the Task 1 check.
- [ ] **Step 6: In-app test.** The user runs it from Windows Terminal with `npm run desktop`:
  1. Say "Hey Chief, what time is it?". The Chief restates it (e.g. "You'd like to know the time. Shall I check?"). Say "yes" within 8 s, and it says the time.
  2. Say "Hey Chief, open Notepad", then answer "no". It says "Okay, I won't." and does nothing.
  3. Say "Hey Chief" and then nothing. It says "Sorry, I didn't catch that."
  4. Press Esc during a long reply. The speech stops and no follow-up window opens.
  5. Open the Chief's `Voice` thread. It shows the requests, the restatements and the answers.
  6. While another Chief thread is running (for example a long automation), ask for something. The Chief says it's busy and hands off to a teammate, then later speaks the teammate's result.
- [ ] **Step 7: Commit** `feat(voice): Hey Chief talks to the Chief of Staff` (skip if not authorised).
