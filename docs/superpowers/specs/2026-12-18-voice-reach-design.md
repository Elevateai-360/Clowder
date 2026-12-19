# Voice, part 3: Reach, and shorter spoken replies

Date: 2026-12-18. Status: design, awaiting the user's approval.
Builds on: [Voice that feels right](2026-12-17-voice-feel-design.md) (Part 3 there is the starting point),
[natural voice](2026-12-18-natural-voice-design.md), [key watch](2026-12-16-key-watch-design.md).

## Why

Parts 1 (Feel) and 2 (Speech) shipped in 0.29.0 and 0.30.0, and the user is happy with how the natural
voice sounds. Three things are still missing before voice feels finished:

1. Voice can only be started by saying "Hey Chief". There is no way to start it from the keyboard.
2. While agents work, voice is silent; only the pill shows the step.
3. When the user asks for a list, the Chief reads all of it. In the user's voice thread (113 replies),
   the median reply is 18 words, but 20 replies were over 40 words, up to 198, nearly all lists the user
   asked for ("top 10 headlines", "what can you do on my PC"), read out with their tip boxes.

## Goals

1. **Push-to-talk:** a shortcut starts a voice request from any app, without the wake word.
2. **Spoken progress:** during long work, a short line now and then says what is happening.
3. **Shorter spoken replies:** a list is spoken as its opening line and first three items, then
   "The rest is in the chat."

## Decided with the user

- Approach A and the three-part order (Feel, Speech, Reach) from the voice-feel design.
- Part 3 as written in the voice-feel design, sections 3.1 and 3.2, except where this document changes it.
- Lists: the opening line and the **first three items**, then "The rest is in the chat." (option A of three:
  B was a separate spoken summary from a second model call, C was the full list with markdown removed).
- "Your picks for the rest": everything marked *my call* below.

## Non-goals

Talking over the Chief to interrupt it; changing a running task by voice; instant commands without a model;
Mac; shortening call mode, dictation or the read-aloud buttons (they still read everything); a progress line
from a model call.

## Anti-goals (a failure even if it works)

- Recording, logging or sending which keys the user presses. The helper looks only at the shortcut's own keys,
  and only between its press and release.
- The microphone open when neither "Hey Chief" nor a push-to-talk press needs it.
- Sending, deleting, paying, posting or sharing without the approval required today. Push-to-talk follows
  exactly the rules a "Hey Chief" request follows.
- A progress line that reveals message content, file names, recipients or what is being typed.
- A cut-short list that leaves the user thinking that was everything: the rest is always announced.

## Approaches

Shorter replies:
- **A. Cut in the app (chosen by the user).** The sentence splitter that already decides what is spoken stops a
  list after three items and adds "The rest is in the chat." Predictable, free, no delay. The model's full
  answer stays in the thread.
- B. A second model call writes a spoken summary. More natural; rejected: extra cost and delay on every long reply.
- C. Speak the full list without markdown. Rejected: still too long.

Push-to-talk release detection (*my call*):
- **A. A small helper process, idle until a press, then checks only the shortcut's keys until release.**
  Kept running while push-to-talk is on, so a press doesn't wait for it to start (PowerShell takes about
  0.3–0.5 s to start, longer than the 0.4 s hold threshold).
- B. Electron's shortcut repeats while held, so a gap in repeats could mean release. Rejected: Windows key
  repeat starts only after about 0.5 s and its rate is a user setting, so tap and hold can't be told apart reliably.
- C. Reuse the take-over keyboard hook. Rejected: that hook sees every key; this must see only three.

Progress (*my call*): **reuse the pill's step labels** (`src/lib/stepLabels.ts`), as fixed wording. A model call
would cost money and time and could leak content, which the voice-feel design rules out.

---

## 1. Shorter spoken replies

Applies to everything spoken in the voice thread: the Chief's replies, results arriving, and teammates'
reports read aloud. Not to call mode, dictation or the read-aloud buttons.

- **What counts as a list:** consecutive lines starting with `1.`/`1)`, `-`, `*` or `•` (nested items count as
  part of their parent item and aren't spoken).
- **What is spoken:** text before the list as today; the first three items, each as its own piece (the existing
  piece cutting keeps long items to size); then once, "The rest is in the chat." The list's remaining items are
  not spoken.
- **After a cut list:** nothing more of that reply is spoken (*my call*: a closing line after a long list is
  usually "Want more detail on any of these?", and the chat shows it). A list of three items or fewer is spoken
  in full and the reply carries on as today.
- **A second list** in the same reply, after a short one, follows the same rule.
- **Never spoken** (*my call*): callouts (`> [!TIP]` and the `>` lines under it; today their text is read),
  tables, code blocks (already skipped), images and bare links. Bold and other markdown are already not read.
- **Only where asked for:** the same splitter also cuts all natural-voice speech into pieces (`speechPieces` in
  `src/lib/naturalVoice.ts`), including the read-aloud buttons, so the cut is an option the voice thread turns on,
  never the splitter's default.
- **Decided by the text alone:** the rule lives in the pure splitter (`src/lib/speakEarly.ts`), so a reply
  that is still streaming and the same reply once done give the same spoken pieces, and "nothing is said twice"
  still holds. While a list is still being written, nothing past the third item is ever spoken, even before
  the app knows how long the list will be: if it turns out to be exactly three, the "rest" line isn't added.
- **The prompt:** the voice section (`voicePromptSection` in `src/lib/voiceConversation.ts`) adds: "When the user
  asks for a list, put the most important items first: only the first three are read aloud." The model keeps
  writing the full answer for the chat.
- The natural voice's fallback ("speak the rest in the remembered voice") uses the same cut.

## 2. Push-to-talk

As voice-feel 3.1, with these specifics:

- **Where it sits** (*my call*): under the Voice card's existing main switch, which keeps its consent text, model
  download and every shared setting (Relaxed/Strict, Understand requests, microphone, voiceprint, pill, sounds).
  Inside it, two ways to start a request: **"Hey Chief"** (a new toggle, on by default, so nothing changes for
  existing users) and **Push-to-talk**. "Hey Chief off" in this document means that new toggle off with the main
  switch on. With the main switch off, neither works. Stored as `wakeWord: boolean` (default true) next to the
  push-to-talk fields. The main switch's consent line changes from "The microphone stays on while this is on."
  to say the microphone is on while "Hey Chief" is on, and otherwise only while the shortcut is pressed.
- **Setting:** on the Voice card, **Push-to-talk** (off by default) with the shortcut shown and **Change**.
  Default **Ctrl+Alt+Space** (*my call*, from voice-feel). Change records the next key combination pressed in
  the card; it must include Ctrl or Alt plus one other key, and can't be Esc, Ctrl+Alt+M (already the mute
  toggle) or a combination Windows reserves. If registering fails, the card says "Another app is using
  Ctrl+Alt+Space. Pick a different shortcut." and push-to-talk stays off.
- **Stored** with the other listen settings in `voice-listen.json` (validated on load; old files keep working):
  `pushToTalk: boolean`, `pushToTalkKeys: string` (an Electron accelerator).
- **Press:** the pill shows listening and the chime plays as soon as audio is really arriving. When no answer is
  awaited, it starts collecting a request exactly like a confirmed wake (`wakeConfirmed: true`), so Relaxed/Strict,
  the voice check and approvals behave as for "Hey Chief".
- **Hold or tap:** released within 0.4 s is a tap: the request ends by itself when the user stops speaking, as
  after a wake. Held longer is a hold: the request ends 150 ms after release (*my call*, so the last word isn't
  clipped), without waiting for silence. A hold over 20 s ends like any request at its 20 s limit.
- **The page is told at once** that a press started, before any audio is collected, so it holds every sentence,
  question and progress line until the request is heard or nothing was said (today the pipeline drops what it is
  collecting as soon as speech starts, so a line starting mid-press would lose the request).
- **While the Chief is speaking** (*my call* on what goes): the press stops the current sentence and drops the rest
  of that reply's speech and any waiting progress line; it opens no reply window for the cut reply. A pending
  approval is never dropped: its card stays, and its question is asked again once the new request has been
  answered. Running work carries on. This is a new "silence only" path; `stopVoice` (Esc twice) still stops work too.
- **While any answer is awaited** (*my call*: an approval question, a Strict "Shall I…?" or the reply window after
  a reply): the press counts as the answer, exactly like a reply said in that window, through the same voice check
  ("answering", not "woken"). "Yes" confirms, "no" declines, anything else follows today's rules for that window.
  Otherwise it is a new request.
- **"Hey Chief" off or muted:** with push-to-talk on, the speech engine stays loaded but the microphone opens only
  for a press and closes when the request ends. The wake word is never listened for. While muted, a press works
  for that one request. Locked PC: the shortcut does nothing.
- **Pressed again while collecting:** ignored (a second request doesn't start on top).
- **Release helper:** started when push-to-talk is turned on, stopped when it's turned off or Clowder quits.
  Between a press and its release it checks the shortcut's own keys every 30 ms (*my call*) and reports one word,
  "up". It never looks at other keys and writes nothing anywhere. If it fails to start, every press is a tap,
  and the card says "Hold isn't available; tap to talk."
- **Not listening between presses:** with "Hey Chief" off and push-to-talk on, the status line on the card reads "Push-to-talk only"; with both off, "Voice is on, but nothing starts it" and a pointer to the two toggles.

## 3. Spoken progress

As voice-feel 3.2, with these specifics:

- **When:** work for the voice thread is going on (the same work the pill counts), nothing has been spoken or
  asked for 4 s, the reply window isn't open and the user isn't talking. Then one line for the current step.
  After that, at most one every 12 s, and no more than three per request.
- **Wording:** the step label with its "…" replaced by "." ("Searching the web."). For a teammate's work, the
  teammate's name first with the label in lower case ("Mira is searching the web."). The generic "Working…"
  becomes "Still working on it." The waiting-for-a-tap step becomes "I need your OK in Clowder." and is said at
  most once per request.
- **The hand-off line** ("I've asked Mira.") is dropped (*my call*): the voice prompt already makes the Chief
  say who it's handing to before it does, so a second line would repeat it.
- **Never over speech:** a line waits for any sentence or question being spoken; if the step it describes has
  changed by then, it is dropped, not said late. The same line isn't said twice in a row.
- **Stopped** by Esc twice, "Hey Chief, stop" or a push-to-talk press, like any speech.
- **Setting:** on the Voice card, **Say what it's doing**, on by default. The pill always shows the step.
- **Timing rule is pure** (a function from the time since the last spoken line, lines said so far, current step and
  last line said, to the line to say or nothing), so it can be checked without the app.

---

## Constraints

- Windows only, as "Hey Chief" is today.
- No new cloud services and nothing new sent to a provider.
- Existing UI patterns and Tailwind; no shadcn in this repo.
- Built in `D:\personal-projects\tombot-openapp` on `feat/voice-reach`.

## Order and size

A project, one plan, built in this order with a commit per part, then one pull request and the user's live test:

1. Shorter replies (smallest, helps at once).
2. Push-to-talk.
3. Spoken progress.

## Testing

- Pure checks:
  - the list rule on streaming and finished text: three items, four, exactly three, two lists, nested items,
    callouts, tables, a list still being written;
  - shortcut validation;
  - hold vs tap from press/release times;
  - the progress timing rule and wording, including teammates and a step that changed.
- The host's push-to-talk flow with a fake helper and a fake pipeline: hold, tap, a press while speaking,
  with "Hey Chief" off, muted, and locked.
- The release helper on Windows: a script like `keyWatch.check.ts` that presses and releases the shortcut's
  keys in its own window and expects "up" once.
- In the app, with the user: "top 10 headlines" (three items, then the rest line); push-to-talk hold and tap from
  another app, while speaking, with "Hey Chief" off; a long web task (a progress line by about 4 s, at most three).

## Left to the builder

- File and message names; where the progress timer lives (page side, next to the pill logic, is the natural place).
- How the helper is written (PowerShell with `GetAsyncKeyState`, like the take-over watcher, is fine).
- The exact recording UI for Change, within the rules above.
