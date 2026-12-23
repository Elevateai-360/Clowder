# Voice head start: the Chief starts thinking before you finish speaking

Date: 2026-12-22. Status: draft for review.
To-do: "Ideas from OpenAI Skydive", item 5, "start acting before the user finishes speaking (hardest item)".

## Why

Skydive starts working before the user finishes a sentence, and that raised the bar
for how voice should feel. In Clowder today nothing happens while you talk. After
"Hey Chief" it records until 1.1–1.5 s of quiet, transcribes the whole clip on this
PC (Parakeet), checks the voiceprint, and only then starts the Chief's run. That run
then spends more time reading the screen and thinking before the first visible step.
The goal is to overlap that work with the user's own speech, so the first step (or the
spoken answer) lands sooner, **without** acting on words the user hasn't finished
saying.

Where the time comes from (my estimate, to be measured with the timing marks below):
- the rest of the end-of-turn wait (a held run starts at a 400 ms pause, while the turn
  still ends at 1.1 s of quiet), about 0.7 s;
- the final transcription and the voice check, which now run while the model is already
  working, about 0.2–0.7 s;
- with the model's first turn and screen read under way by the time the user finishes,
  about **0.7–1.5 s** sooner in practice. The end-of-turn thresholds are not changed:
  shortening them was tuned against real clips before and risks cutting people off.

## Goals

- Transcribe as you go: the pill shows what was heard so far.
- At a natural pause where the words so far sound like a complete request, start the
  real Chief run on those words (a **held run**).
- A held run may think and use read-only tools (read the screen, files, memory, the
  web). Any step that changes something waits at a **gate** until the user finishes.
- When the user finishes, there are two cases:
  - **Same words:** the gate opens. Held steps go ahead at once, and held text and
    speech are released.
  - **Different words:** the held run is dropped without a trace in the chat, and a
    new run starts on the full sentence.
- At most 2 held starts per spoken request. After that, wait for the finish as today.

## Non-goals

- No acting on partial words. No click, key, typing, send, file write, shell, app
  action, hand-off or memory write before the user finishes and the voice check
  passes. (The user chose "head start, no actions" over "safe actions early" and
  "act like Skydive".)
- No new speech model or download. Partial transcripts re-decode the growing clip with
  the existing Parakeet recognizer.
- No change to typed chat, automations, push-to-talk holds, or Talk over Chief
  steering (see Scope).
- Phone voice through the relay is not part of this.

## Anti-goals (a failure even if it "works")

- Something on screen changes, a message is sent, or a teammate gets work before the
  user finished, or from a voice that failed the owner check.
- A dropped run leaves visible traces: a user message, a "Stopped." reply, tool cards,
  a spoken word, or a toast.
- An approval card shows up while the user is still talking.
- The Chief speaks an answer to the half-sentence.
- Wake-word or silence detection gets less reliable because decoding competes for CPU.

## Approaches considered

1. **Held run (chosen).** Start the real run at a pause; reads run, actions wait at a
   gate; same words open it, different words drop it and restart. This gives the
   biggest speed-up because the model's first turn and its screen read happen while
   the user is still talking. The cost is the tokens of dropped runs.
2. **Prep only.** Transcribe as you go, warm the model's prompt cache with a tiny
   request, and pre-read the screen, but start the run only at the finish. It is
   simpler and nearly free, but saves only about 0.5–1 s.
3. **Draft a plan first.** A small model drafts a plan from the partial words, and the
   real run starts at the end with that plan. It has more calls and more moving parts
   for a middle speed-up.

The user picked 1.

## How it works

### 1. Transcribe as you go (host, `src/host/voice/pipeline.ts`)

- While collecting a request, track quiet in 100 ms frames from the VAD's "speaking"
  state. When a pause of at least **`pauseMs` = 400 ms** follows new speech (at least
  0.5 s of speech since the last partial), decode the audio so far with the same
  `Transcriber` and emit a new event:

  ```
  { kind: "partial", text, at, seq }
  ```

  `seq` rises per request.
- One decode at a time, and never while one is running. If a decode is still busy when
  the next pause comes, skip that pause. The wake-word spotter and the VAD keep their
  frames; decoding runs off the frame path, as the `early` decode does today.
- The existing `early` decode at `earlyMs` and the `finish` decode stay. If no audio
  arrived since the last partial, `finish` reuses the partial's text (like `early`
  today) to save a decode.
- Partial events only flow when the head start is on (setting below), wake was
  confirmed or push-to-talk is in tap mode, and this isn't a barge-in.

### 2. When to start a held run (renderer, voice bridge)

On each `partial`, start a held run when all of these hold:

- the setting **Settings → Voice → "Start thinking while I talk"** is on (on by
  default);
- the text `looksFinished` (`src/lib/endOfSpeech.ts`) and isn't `justAnOpening`, and
  has at least 3 words;
- nothing would make `sendVoiceMessage` queue or steer: no run active on the voice
  thread, an empty queue, and the words don't match `steersTask`;
- it's not a stop command, and not an approval answer ("yes", "no") to a pending card;
- fewer than 2 held starts so far for this request;
- no held run is live for this request whose words still match (see "same words").

If a held run is live and a new partial no longer matches its words, drop it (section
4). Then, if the rules above still hold, start a new one on the new words. Each start
counts toward the cap of 2.

### 3. The held run

It is started through the normal voice path (`dispatchVoice` → `runAgentOnce`), with a
`held` mark:

- **Messages:** the user message and the bot message are appended with `held: true`.
  The chat doesn't render held messages, and voice TTS (`speakEarly`, `watchReplies`)
  skips them. Thread previews, unread counts, titles, search and the phone relay also
  skip held messages, as does anything else that lists messages.
- **Avatar and running state:** the avatar may show "thinking" (the user is talking to
  it), but nothing else announces the run: no tool cards, no queue changes.
- **The gate:** it lives in the host, in `guardStep` (`src/host/engine.ts`) before
  `permit`. A held run carries a per-run hold. A step goes ahead during the hold only if
  both are true:
  - its key is on a **read allowlist**: `files.list`, `files.read`, `computer.read`,
    `browser.read`, `data.query`, `memory.read`, `web.fetch`, `cloud.read`;
  - `permit` would allow it without showing a card.

  Every other step waits on the hold, raced against the run's abort signal. Unknown
  keys wait (fail-closed). A step that would need a card waits **before** the card is
  shown. The hold resolves as **open** (the step goes on through `permit` exactly as
  today) or **dropped** (the run is aborted).
- **Hand-offs** (`parseAsks` / `parseTells`) already happen after the run in
  `finishRun`. A held run that finishes before the gate opens doesn't hand off until
  it's released.
- **Text-only answers:** if the run finishes while still held (for example a question
  it answered from memory), the result is kept, unspoken, until the finish. On "same
  words" it's released and spoken at once. This is where the head start shows most.

### 4. The finish: commit or drop

When `heard` arrives and passes the owner voice check (`voiceGate`) and stop-command
detection, compare its text with the live held run's words.

**Same words** means equal after normalizing: lowercase, punctuation stripped, spaces
collapsed, and trailing filler and politeness dropped ("um", "uh", "please",
"thanks", "thank you", "okay"). A final text that only adds such filler counts as the
same. Anything else counts as different.

- **Same words → commit:**
  - clear `held` on both messages;
  - update the user message to the final text (its `voiceTurn` comes from `heard`);
  - open the host hold;
  - release held text to TTS;
  - if the run already finished, run the normal post-run steps that were held (speak
    the rest, hand-offs, reply feed into the conversation state).

  The risk judge already has the right request, because the words are the same.
- **Different words, or the voice check refuses / says "not the owner" / "needs a
  tap", or the request is cancelled → drop:**
  - abort the host run;
  - remove both held messages from the thread, with no "Stopped." marker;
  - then go on as today: `sendVoiceMessage` with the final words, or the refusal.
- **No `heard` comes** (`nothing`, a time limit, the user stops talking to it, or a
  max-length cut that ends without a request): drop.

Timing marks (`src/lib/voiceTiming.ts`): `heldStart`, `heldCommit`, `heldDrop`, so the
gain can be measured on real use, like the other voice timings.

## Calls made after the builder check (mine, not the user's)

- **CLI-engine Chiefs get no held run.** A CLI agent (Claude Code, Codex…) can act
  without asking, so no gate could hold it. Head start only applies when the Chief
  runs on a model connection.
- **The gate comes before the screen lease.** A step waiting at the gate never holds
  the shared screen lease. A held run's `computer.read` runs only when the screen is
  free (nobody in line) or already this run's: it takes the screen for that one step
  without queueing, marks itself as the last screen user like any read (so another
  agent's next click on old control numbers is refused, "read again"), and gives the
  screen back afterwards unless the run had it before the step. If another agent holds
  the screen or is waiting for it, the read waits at the gate like an action.
- **"Would `permit` allow it without a card" is a check-only test.** During the hold,
  a read runs only if `check()` and the thread access level allow it outright. The
  risk judge is never called and no audit line is written during the hold. A read that
  would ask waits at the gate, then goes through `permit` as normal.
- **Dropped runs are counted like Stop today.** An aborted run writes no usage record
  (the host doesn't report tokens on abort). The cap of 2 held starts per request
  bounds what isn't counted. This is a known gap, noted in Settings → Voice under the
  setting ("May use a little more of your AI allowance").

## Scope and constraints

- **Only the plain dispatch branch.** Voice on the Chief's voice thread when it's idle.
  Queued requests, steering, follow-ups to a running task, and Talk over Chief keep
  today's behaviour.
- **Voice approval modes are unchanged.** Relaxed and Strict asks are decided by
  `permit` after the gate opens, exactly as for any run.
- **Cost:** a dropped run costs the tokens of its first turns, which are not counted
  (see calls above). The cap of 2 held starts per request bounds it. The setting lets
  the user turn it off.
- **CPU:** a partial decode is about 0.2–0.7 s of Parakeet on a short clip. There is one
  at a time, at pauses only.
- **Platforms:** Windows and Mac (the pipeline is shared). Linux too where voice runs.
- **Checks:**
  - pure checks for the partial trigger, the same-words compare and the start rules;
  - a host check that a held run's acting step waits and its read step runs, open and
    drop both work, and an unknown key waits;
  - a renderer check that held messages are hidden and removed on drop and become
    normal on commit.

## Left to the builder

- Exact names, the IPC channel for `partial`, and where the hold is stored per run.
- How to hide held messages in each list view (one filter helper is preferred).
- Whether "screen read kept" can be done safely: a restarted run may reuse the dropped
  run's last `computer_read` of a window only if that window provably hasn't changed
  since. Otherwise it reads again. Never return a stale view.
- Tuning `pauseMs` (400) and the 0.5 s minimum new speech against recorded clips, as
  the voice-feel work did.
