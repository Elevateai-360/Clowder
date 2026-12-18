# Voice that feels right: "Hey Chief", step 1

Date: 2026-12-17. Status: Part 1 (Feel) built on `feat/voice-feel`, waiting for the live test. Parts 2 (Speech) and 3 (Reach) not started.
Builds on: [Hey Chief](2026-12-16-hey-chief-voice-design.md), [key watch](2026-12-16-key-watch-design.md).

## Why

The user tested voice and said it "feels like it's made by an intern". Recognition is decent; the
conversation around it isn't. Today:

- Nothing shows or sounds when it hears "Hey Chief": the wake event only reaches a developer log.
- Every new request is repeated back ("Shall I…?"), even "what time is it?".
- It waits too long after the user stops. `pipeline.ts` is meant to wait 1.5 s, but it restarts the
  wait when the VAD delivers the finished segment, about 0.6 s after speech ended (about 2.1 s in all,
  from reading the code; to be confirmed by part 1's timing).
- It speaks only once the whole reply is finished, in a basic Windows voice.
- It can't be stopped by voice while talking, and Esc only silences it when Clowder is focused.
- It is silent while it works.

## Goals

1. The user always knows what voice is doing: heard you, thinking, working, speaking.
2. Simple requests just happen (Relaxed), or are always repeated back (Strict): the user's choice.
3. The first spoken word comes much sooner, and the voice is pleasant.
4. One action stops speech and work, from any app.
5. Voice can be started from any app with a shortcut.

**Targets** (measured by part 1's timing, on the user's PC, with a fast cloud model):

| Stage | Target (median) |
| --- | --- |
| Wake or shortcut → pill and chime | 0.2 s |
| End of speech → text ready | 1.2 s |
| End of speech → first spoken word, question needing no tools | 3 s |
| Stop → silence | 0.2 s |

An earlier message in the conversation suggested under 1 s to the first spoken word. That isn't
realistic with approach A: the pause that ends a request, the model and the voice each take time.

**Non-goals:** talking over the Chief to interrupt it; live words while speaking; starting before the
user finishes; changing a running task by voice; instant commands without a model; knowing the active
window; other languages; Mac; moving call mode, dictation or the read-aloud buttons to the new voice.
These are later steps of the agreed list.

**Anti-goals (a failure even if it works):**
- Sending, deleting, paying, posting or sharing without the approval that is required today.
- Audio leaving the PC, or being written to disk.
- Recording which keys the user presses.
- TV or a conversation in the room starting work because Relaxed no longer asks.
- The pill stealing focus, or covering the take-over banner.

## Approaches

- **A. Improve the local voice (chosen by the user).** Keep the wake word and Parakeet; replace the
  conversation around them and the speaking voice. Audio stays local, no per-minute voice cost, any
  provider whose replies stream. Trade-off: speed still depends on the Chief's model; the voice is
  another download.
- B. A cloud realtime voice model. Most natural, with interruption mostly solved. Rejected: audio leaves
  the PC, extra cost, few providers, and approvals, memory and hand-offs would need connecting to it.
- C. Behaviour only, Windows voice kept. Smallest. Rejected: still sounds cheap.

## Decided with the user

- A Relaxed and a Strict mode control the repeat-back: Relaxed doesn't ask, Strict does.
- Approach A, built in three parts: Feel, Speech, Reach.

Everything marked *my call* below was proposed, not decided by the user.

---

## Part 1: Feel

### 1.1 Relaxed and Strict

New setting `repeatBack: "relaxed" | "strict"` in `voice-listen.json`, on the Voice card:

```
Before starting a request
( Relaxed )  Strict
Relaxed starts straight away. Strict repeats your request and waits for "yes".
Sending, deleting, paying, posting and sharing always ask.
```

- **Strict** is today's behaviour, unchanged: a new request gets the repeat-back; follow-ups don't.
- **Relaxed**: a new request goes straight to the "act" stage. No repeat-back model call.
- *My call:* Relaxed is the default, including for people already using Hey Chief. The release notes say so.
- Spoken approvals work the same in both modes. The always-confirm rules get stricter (below), never looser.
- The voice prompt for "act" is reworded for Relaxed only; Strict keeps today's wording, including "always
  confirm" (one line shared by every stage today, so it must be split). In Relaxed it says: start
  at once; don't ask permission in words, because the app itself asks before sending, deleting, paying,
  posting or sharing; ask one short question only when something essential is missing ("Which Sam?").
- The "Voice request: …" audit entry is written today only on the repeat-back path. Relaxed requests
  must write it too, with the same voice-check note.
- A busy Chief still hands off as today.

**Close the approval gaps first.** Relaxed relies on the app asking before anything risky. Today some cases
slip past `alwaysConfirm` and are caught only by the repeat-back or the model's own manners. These are fixed,
in both modes, before Relaxed can be switched on:

| Gap today | Fix |
| --- | --- |
| Clicks on a cloud or private desktop never ask, even on a Send button (they are coordinates, with no name) | `cloud_click` takes a required short description of what is being clicked; it is judged by the same word list, and a missing or vague one asks |
| A named click asks only if the name has a listed word, so "Confirm", "Book", "Place order" or "OK" passes | Add commit words (confirm, book, reserve, order, ok, yes, apply, agree…) for clicks in voice requests |
| Teammates reached with `@tell` aren't treated as voice work | The voice mark travels with the request, not the thread |
| A teammate's teammate isn't either (the mark goes one level deep) | The mark is passed down every hand-off |

Known limit: a cloud click's description comes from the model, so it is weaker than a real control name.

**Voice check with "Only me".** Speech under about 1.5 s can't be judged and is accepted today at every
level. *My call:* with a voiceprint and "Only me", a new request that can't be judged isn't started; the
Chief says "Say that again in a full sentence?" The other levels stay as they are.

**False-wake guard (*my call*).** Today the repeat-back is also what stops a false wake from doing
anything. In Relaxed, the transcript of a woken request must contain the wake phrase ("hey chief",
"hey chef" and close mishearings). If it doesn't, that one request gets the repeat-back instead of
starting, and **the doubt lasts until a clear "yes"**: anything else heard in that window is not started and
not repeated back again, and the conversation ends quietly. The pipeline reports this as
`wakeConfirmed: boolean` on `heard`. Push-to-talk counts as confirmed. Reply windows after a confirmed
request act on what they hear, as today; after an unconfirmed one they don't open. The list of mishearings comes from the recordings below and real use.

**Accepted trade-off:** a misheard harmless request will sometimes run. The pill shows what was heard,
and stop is one action away.

**Rename.** The voice check (whose voice counts) also says Relaxed / Normal / Strict. Its labels become
**Anyone / Mostly me / Only me**. Stored values (`relaxed`, `normal`, `strict`) don't change. When there is
no voiceprint and the mode is Relaxed, the existing "Anyone in the room can give commands" line stays visible.

### 1.2 The pill and the chime

A small always-on-top pill, bottom centre of the screen with the mouse pointer. Same kind of window as the
take-over banner (`takeoverOverlay.ts`): never takes focus, no taskbar entry, no page access. When the
take-over banner is showing, the pill sits above it.

```
( ● Listening…                                  )
( ◌ "What's on my calendar tomorrow?"    Stop   )   thinking: shows what was heard
( ◌ Reading your calendar…               Stop   )   working: current step
( ▮▮▮ You have three meetings…           Stop   )   speaking
( ? Send this to Sam?            Say yes or no  )   waiting for an answer
( ● Your turn…                                  )   the 8 s reply window
( ! Didn't catch that                           )   2 s, then gone
```

- Appears on wake and stays until the **voice conversation is over**: nothing is being heard or spoken, no
  reply window or question is open, and the voice request, its queue and every teammate working on it have
  finished. (The engine itself goes back to waiting for the wake word much earlier; that isn't the end.)
- After 10 s of quiet work it shrinks to the step and Stop, so a long task isn't in the way.
- After a page reload it is rebuilt from the voice thread's real state: shown if work is still running.
- It follows one state, produced by the voice bridge and the host's wake event. It must never be left
  on screen with nothing behind it. It hides while the PC is locked.
- The step text comes from a new table of present-tense labels ("Reading a page…"); the chat's existing list
  is short and past tense. Unlisted tools show the app's name ("Using Gmail…") or "Working…". Never message
  content or recipient names.
- The wake reaches the pill from the main process directly, not through the page, so it shows at once.
- **Sounds:** a soft chime on wake (under 200 ms), a lower one when the reply window opens, none for
  anything else. They must not trigger the wake word or count as speech.
- Two switches on the Voice card, on by default: **Show on screen** and **Sounds**. With the pill off,
  the chime is the only sign of a wake; with both off, the title-bar dot turns solid while in use.
- Motion uses the take-over banner's existing transitions.dev values, and respects reduced motion.
- The user sees a static mockup of every state and approves the look before it is wired up.

### 1.3 A shorter wait at the end

- **Fix the count:** silence is measured from when speech ended, not from when the segment arrived.
  Use audio time (frames received), not the clock, so a slow transcription can't distort it.
- **Finish early when the sentence is complete:** after 0.7 s of silence, transcribe what there is. If
  the text looks finished, end there. Otherwise keep listening until 1.5 s, as designed originally.
  If the user speaks again, drop that text and carry on collecting. The text is reused, not redone.
- "Looks finished" is a pure function: ends with sentence punctuation, and its last word isn't one that
  expects more (and, or, but, to, the, a, for, with, um…). Complete short answers (yes, no, stop) count.
- The 0.6 s cut-off was tried in the spike and cut people off; that is why the text must look finished.
- These numbers are starting values, tuned with the recorded clips and the timing below. Cutting the
  user off is worse than waiting: if in doubt, wait.

### 1.4 One stop

- **Esc twice, in any app**, stops the voice conversation: speech, the voice thread's run, its queue and
  the teammates it asked. Any agents on This PC stop too, as today. This changes the key-watch decision
  that Esc twice leaves speech alone.
- The key watcher runs from the wake until the voice conversation is over (1.2), as well as while agents use This PC.
  It still notices only "a key" and "Esc". Voice activity alone must not trigger take-over pauses.
- The setting's text becomes: "Watch the keyboard while agents use this PC or Hey Chief is active".
  With it off, Esc twice isn't available and the pill's Stop button is.
- **Stop on the pill** does the same as Esc twice, for the voice conversation only.
- "Hey Chief, stop" keeps working whenever it isn't speaking. Single Esc with Clowder focused still only
  silences speech.
- A stopped request is marked cancelled across its hand-offs. Results that still arrive are kept in the thread
  but don't start a new run and aren't spoken (today a stopped teammate reports back and the Chief talks about it).
- After a stop the pill shows "Stopped" for 1 s. Nothing is said aloud. An open approval card in the
  conversation is answered "no", as "stop" does today.

### 1.5 Timing

- Each request records milliseconds from end of speech to: text ready, model's first text, first spoken
  word, first tool, done. Also wake → pill. Kept in a local file, last 500 requests, with the mode and
  model name. **No words, no audio**, never uploaded.
- `scripts/voice-report.mjs` prints medians and the slowest 10% per stage.
- The Voice card shows one line: "Last reply started in 2.4 s".
- This is built first, so the "before" numbers are real.

---

## Part 2: Speech

### 2.1 Speak while it's being written

- In the voice thread, each complete sentence of the streaming reply is spoken as soon as it's ready, in
  order, with the next one prepared while the current one plays.
- A pure splitter decides what is ready: handles abbreviations, decimals, times, links and lists; skips
  code blocks; never speaks an `@ask(…)`/`@tell(…)` line, including one only half received.
- Text the model writes before using a tool is spoken too, and serves as the first progress update.
- When the reply ends, only what hasn't been spoken is read. If the final text differs from what was
  already spoken, nothing is repeated; the thread has the full text.
- "Check before done" doesn't run in the voice thread today, and still doesn't.
- **Listening beats speaking.** Once the user has started talking (after a wake, or push-to-talk), the next
  sentence waits. If a request is heard, the rest of the old reply is dropped (it stays in the thread). If
  nothing is heard, it carries on.
- If the run fails partway, the current sentence finishes, then the existing "something went wrong" line.
- An approval question waits for the sentence being spoken, then is asked; the rest of the reply follows it.
- The mic ignores the wake word only while sound is playing (plus the echo tail). In longer gaps, such as
  during a tool, "Hey Chief, stop" must work.
- The reply window opens only after the last sentence.

### 2.2 A natural local voice

- Runs in its own utility process, so it can't delay listening. Sound plays through a window that isn't
  throttled when Clowder is minimised.
- **Choosing it is a spike with the user.** Candidates: Kokoro, Kitten and Supertonic (and Piper for
  comparison), through the speech library already in the app or their own runtime. The same six lines are
  generated for each, on the user's PC, and the user picks by ear.
- A candidate qualifies only if: the first sentence starts within 0.5 s on the user's PC; it stays
  comfortably faster than real time while Parakeet is loaded; it runs in the packaged app; and its
  licence allows use in a paid, closed-source app.
- **Licence check comes first.** Kokoro and Piper, as packaged for our speech library, use eSpeak NG,
  which is GPL-3. Our installed `sherpa-onnx-c-api.dll` contains eSpeak strings, so this question may
  already apply to the shipped 0.28.0, whatever voice is chosen. The outcome is reported to the user
  before any voice is adopted.
- If nothing qualifies, sentence-by-sentence speech ships with the Windows voice and we go back to the user.
- Download: once, pinned with checksums, progress and cancel, using the existing model downloader. Offered
  on the Voice card; never downloaded without the user pressing the button.
- Voice card: **Voice** (Natural / Windows voice), two or three natural voices to choose from, **Speed**
  (0.8× to 1.4×), and **Play a sample**.
- If the natural voice is missing, fails or is too slow to start (1.5 s), that line uses the Windows
  voice. The user is never left in silence.

---

## Part 3: Reach

### 3.1 Push-to-talk

- A global shortcut that starts listening from any app, with no wake word. Off until turned on, on the
  Voice card. *My call:* default **Ctrl+Alt+Space**; Ctrl+Space is taken by code editors and
  language switching. The user can change it; if another app owns it, the card says so.
- **Hold** to talk and release to send, or **tap** once and it ends by itself when you stop speaking.
  Held longer than 0.4 s counts as a hold.
- Pressing it while the Chief is speaking silences it and listens: the way to interrupt until talking
  over it is built. A running task carries on; the new request follows the usual rules.
- Pressing it while an approval question is open answers that question: yes or no counts, with the same voice
  checks as today. Anything else is a new request, and the card stays on screen. "Hey Chief, yes" to an open
  question works the same way.
- Release detection: Electron reports only the press. After a press, and only until release, a helper
  checks whether the shortcut's own keys are still down. No other key is looked at.
- Works with "Hey Chief" off: the speech engine stays loaded, but the microphone opens only for the press.
  The chime means it is really listening, so early words aren't lost.
- Works while muted, for that one request, because the press is deliberate. Not while the PC is locked.
- The same rules apply as for a spoken request: voice check, Relaxed/Strict, approvals.

### 3.2 Spoken progress

- If nothing has been said for 4 s while work is going on, say one short line for the current step:
  "Reading your calendar." Then at most one every 12 s, and no more than three per request.
- Fixed wording from the tool's label: no model call, no message content or recipient names.
- Never over a sentence, a question or the reply window. A line that is no longer true is dropped.
- A hand-off says who has it: "I've asked Mira."
- Switch on the Voice card, **Say what it's doing**, on by default. The pill always shows the step.

---

## Constraints

- Windows only, as Hey Chief is today.
- No new cloud services. Nothing new is sent to a provider.
- Settings are validated on load like the rest of `voice-listen.json`; old files keep working.
- Existing UI patterns and Tailwind; no shadcn in this repo.
- The screen helper is being built at the same time on `feat/screen-helper` and touches
  `src/state/actions.ts` and `src/host/engine.ts`. Build this in its own worktree, after that lands or
  rebased onto it.

## Order and size

A project, in three parts, each with its own plan and its own test with the user before the next:

1. **Feel:** timing → end-of-speech wait → approval gaps → Relaxed/Strict and rename → pill and chime → one stop.
2. **Speech:** sentence by sentence (Windows voice) → licence check and voice spike → natural voice.
3. **Reach:** push-to-talk → spoken progress.

## Testing

- Pure checks: both modes through the conversation rules; the false-wake guard; the end-of-sentence
  rule; silence counted in audio time; the sentence splitter; progress timing; the pill's state, including
  every way back to hidden.
- Recordings through the pipeline: no request cut off that isn't today, and end of speech → text improves.
  The repo has only four synthetic clips and none with pauses, so about 20 real requests from the user are
  needed, several with mid-sentence pauses. **Needs the user's agreement:** made by a separate test script, kept
  on this PC outside the repo, never committed, deleted when tuning is done. The app itself still never
  records. Without them, the early finish stays off and only the double-counted wait is fixed.
- Safety: in Relaxed, each always-confirm category and each gap in 1.1 raises a card and nothing runs before
  the answer, for the Chief, a teammate asked, a teammate told, and a teammate's teammate.
- In the app, for each part, with before and after timing:
  - "What time is it?" in Relaxed and Strict.
  - "Email Sam the report": one question before sending in Relaxed, two in Strict.
  - Ten minutes of TV nearby in Relaxed: nothing starts.
  - Esc twice from another app: while speaking, while working and while asking.
  - Pill with take-over banner, two monitors, full-screen app, PC lock, page reload.
  - Push-to-talk hold and tap, while speaking, muted, and with Hey Chief off.

## Left to the builder

- File and message names, where the pill's state lives, and which window plays sound.
- The exact chime, within the limits above.
- How the voice process streams audio.
- The wording of progress lines.
