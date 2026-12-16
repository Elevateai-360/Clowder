# Listen for "Hey Chief": hands-free voice for the Chief of Staff

Date: 2026-12-16 · Status: draft for review · To-do item: docs/todo.md, "Ideas from OpenAI Skydive" item 10

## 1. Goal

Let the user run Clowder by voice when they're away from the keyboard and mouse. They say
"Hey Chief, …" from across the room; the Chief of Staff (the agent with the `chief` flag, whatever
its name) checks it understood, does the job or hands it to a teammate, reads results aloud, and
**always asks out loud before anything that sends, deletes or pays**.

Not in scope for this design: a wake word on the phone, choosing your own wake word,
a wake word per agent, languages other than English (the speech model is English-only for now),
and dictation into other apps (Handy-style hold-to-talk).

## 2. What the spike proved (2026-12-16, a developer PC, USB headset)

| Question | Result |
|---|---|
| Wake word | sherpa-onnx keyword spotter (zipformer gigaspeech 3.3M, 13 MB). Caught 32 real wakes; near-misses ("Hey there… chef", "cheering") ignored. About 3% of one core. Needed `max_active_paths=16` (the default 4 missed real voices) and a second spelling, "Hey Chef". |
| Runs in Electron | sherpa-onnx-node 2.0.4 loads in Electron 38's main process on Windows (24 MB native). Pass `false` for "external buffers" (Electron's memory cage rejects them). |
| Speech to text | Parakeet TDT 0.6B v2 int8 (660 MB): 0.2–0.7 s per request vs 7.6 s for today's Whisper turbo, as good or better on all 20 real requests. Parakeet 110M is too error-prone. |
| Voice check | CAM++ voiceprint (29 MB). The owner's full requests scored 0.77–0.87. Clips under ~1 s (just "Hey Chief") scored 0.14–0.45, so the check needs the whole request. Synthetic guest: 0.15–0.19. |
| End of request | Ending at the first 0.6 s pause cut requests off. Ending after 1.5 s of quiet works. |

**Still untested (settings, not design):** a real guest's scores, a phone replay, false wakes over
a few minutes of normal talk and video, a room mic instead of a headset, Mac, and the packaged build.

## 3. The experience

### Turning it on
Settings → Voice gets a card:

> **Listen for "Hey Chief"** — off by default
> Your Chief listens for "Hey Chief" and does what you ask. Always asks before sending, deleting or paying. Audio never leaves this PC.

Turning it on the first time:
1. It explains what happens (mic stays on, only "Hey Chief" wakes it, audio isn't kept) and asks for
   the microphone (macOS prompt; Windows privacy setting if blocked).
2. It downloads the voice models once, about 720 MB, with progress and cancel. Clowder keeps working meanwhile.
3. It offers **Teach it your voice** (optional, 40 s of reading, the same as the spike's `enroll`). Skipping is
   fine; then anyone in the room can give commands, and the card says so.
4. A **Try it** button: say "Hey Chief, what time is it?" and see the result.

Other controls on the card: microphone picker, voice check strictness (Relaxed / Normal / Strict,
see §6), "Retrain my voice", "Delete my voiceprint", and the read-aloud voice.

### While it's on
- A small **listening dot** shows in the title bar and the tray icon, so the user always knows the mic is on.
  Clicking it gives **Mute for 1 hour / Mute until I unmute / Turn off**.
- Global mute shortcut (Ctrl+Alt+M by default).
- It stops listening while the PC is locked or asleep and starts again on unlock.
- A spoken reply can be cut off by saying "Hey Chief, stop" or pressing Esc.

### A conversation
```
You:    Hey Chief, draft an email to HR asking for my last three payslips.
Chief:  You'd like an email to HR asking for your payslips for the last three months. Shall I draft it?
You:    Yes.
Chief:  (opens Gmail, writes the draft) Done, it's in your drafts. Want me to read it?
You:    Read it.
Chief:  "Hi, could you please send me my payslips for September, October and November? Thanks, Sam."
You:    Looks good, send it.
Chief:  Should I send this email to hr@company.com?
You:    Yes, send it.
Chief:  Sent.
```
- **Repeat-back.** The Chief always restates the request in plain words first and waits for yes or a correction.
  This also fixes transcription slips ("last three play slip" → "your payslips for the last three months").
- **Follow-ups without the wake word.** For 8 s after the Chief stops speaking, the user can reply directly
  ("yes", "read it", "no, make it shorter"). After that it goes back to waiting for "Hey Chief".
- **Confirmations are an approval card read aloud.** The card also appears in the thread, so it can be
  answered by voice, click, or phone. See §6 for which answers count.
- If the Chief didn't catch anything after the wake word: "Sorry, I didn't catch that." It gives up after 8 s.

## 4. How it's built

```
 renderer (hidden "voice" window)          utility process "voice"                main process              page (main window)
 getUserMedia + AudioWorklet  ──PCM──▶  wake word → collect → voice check  ──▶  host/voiceListen.ts ──IPC──▶  state/voiceBridge.ts
 16 kHz mono, 100 ms frames  (MessagePort)  → Parakeet text                   (lifecycle, settings,          (Chief thread, routing,
                                                                               models, mute, overlay)          approvals, speaking)
```

**Mic capture in a hidden window.** A never-shown BrowserWindow with `backgroundThrottling: false`
records with `getUserMedia` and an AudioWorklet (not `requestAnimationFrame`, which stops when minimised,
the problem in today's `recordUntilSilence`). Chromium handles the device list, the macOS permission
and resampling to 16 kHz. Frames go straight to the utility process through a MessagePort.
No new native audio module is needed.

**Recognition in an Electron utility process.** sherpa-onnx-node runs there, not in the main process,
because a Parakeet decode takes up to 0.7 s of CPU and would freeze the window. Pipeline:
1. Keyword spotter always on (two spellings, 16 paths).
2. On a wake: collect the speech (Silero VAD) until 1.5 s of quiet or 20 s at most. Keep the
   ~1 s before the wake so "Hey Chief" itself is in the request audio.
3. Voice check on the whole request (if a voiceprint exists).
4. Parakeet turns it into text.
5. Send `{text, voice: "match"|"no-match"|"unknown", score, seconds}` to the main process. **No audio
   leaves the process, and none is written to disk.**

While Clowder is speaking, the spotter ignores audio, plus 300 ms after, so the Chief can't wake itself.
Follow-ups in the 8 s window skip step 1.

**Main process, `src/host/voiceListen.ts`.** Owns the utility process and hidden window (starts them only
when the setting is on and stops them when it's off or muted), the settings file
`voice-listen.json`, model download and checksums, the encrypted voiceprint
(`safeStorage`, file `voiceprint.bin`), and forwards results to the page. Same shape as
`takeover.ts`. Models live in `userData/voice-models/`.

**Page, `src/state/voiceBridge.ts`.** Same pattern as `mobileBridge.ts`: the page owns the state and acts
through the existing actions. It:
- keeps one **voice thread** with the Chief (a normal chat thread, not a meeting thread, so tools are on),
  marked `origin: voice` so the reply is spoken and the Chief knows it's a voice conversation;
- adds the request as a user message and calls `runAgent`;
- speaks the Chief's reply with the existing `speak()` (Windows/macOS system voices) for the first version;
- turns approval cards in that thread into spoken questions and maps spoken answers to `resolveApproval`.

## 5. Who does the work

- **The Chief is idle** (no run in any of its threads, the same "busy" test `mobileBridge.agentSets` uses):
  it does the job in the voice thread with full access for that request. Risky actions still need
  confirmation (§6).
- **The Chief is busy** (running an automation, writing, or answering teammates): it still answers
  straight away from a separate lightweight turn ("I'm in the middle of the weekly report; I'll ask
  Mira to draft that email"), then hands off with the existing `@ask(Name):` to a free agent whose role
  fits. If nobody fits or everyone is busy, it queues the job and says so.
- **The Chief always reports back itself.** The teammate's answer comes back to the voice thread as the
  usual hand-off card, and the Chief reads out a short summary. Confirmation questions from the
  teammate's thread are spoken through the voice thread too.
- The Chief's system prompt gets a voice section: keep spoken replies short (one or two sentences),
  restate the request before acting, never read out long lists unless asked, always confirm before
  send, delete, pay, post or share.

### One agent on the screen at a time
New **screen lease** in the host (next to the take-over gate in `engine.ts` `guard()`): the first run
that uses `computer.*` holds the screen until it ends or has made no screen action for 60 s. Other runs
that need the screen wait, and their thread shows "Waiting for the screen (Mira is using it)". The
Chief's voice thread gets priority when it's next in line. The user taking over (take-over and resume)
still pauses whoever holds the lease.

## 6. Safety

**Always confirm.** Sending, deleting, paying, posting, sharing, and changing account settings always
raise an approval card, whatever the thread's access level, when the request came by voice.
The Chief reads it as one clear question that names the recipient or target.

**Which spoken answers count:**
- "Yes", "yes send it", "go ahead", "do it" → approve; "no", "stop", "cancel", "wait" → deny. Anything
  else → the Chief asks again.
- The voice check can't judge a one-word "yes" (the spike showed under ~1 s is unreliable). So:
  - a confirmation is only accepted inside the 8 s follow-up window of the same conversation, and only
    when the original request passed the voice check;
  - with **Strict**, the riskiest actions (pay, delete, send to someone new) also need a tap on the
    card on screen or on the phone;
  - if a "yes" is long enough to score (over ~2 s) and clearly doesn't match, it is refused.
- **Strictness**, for requests with a voiceprint: Relaxed accepts anyone and only logs a mismatch;
  Normal (default) ignores non-matching requests with a short "Sorry, I only take requests from
  <account name>"; Strict also needs the tap above. The actual score cut-off is set from the guest test (§2).

**It's a filter, not a lock.** The settings text says plainly that a recording or a convincing voice
clone can fool it, which is why risky actions keep their confirmation.

**Privacy.**
- Off by default; nothing opens the mic until it's on. Clear dot while it's on.
- Audio stays in memory in the utility process and is dropped once transcribed. Only the text goes into
  the thread, like a typed message.
- The voiceprint is numbers only, encrypted with the OS key store, never uploaded or synced, deletable
  any time. That keeps us clear of storing biometric data on our servers (GDPR, BIPA).
- Every voice request and spoken approval goes in the audit log (`audit.jsonl`) with
  `source: "voice"` and the voice result, never the audio.

## 7. Packaging

- Add `sherpa-onnx-node` and its platform package. They can't go through the esbuild host bundle
  (native), so mark them external in `scripts/build-host.mjs`, add them to `files`, and `asarUnpack`
  them. The build currently ships no `node_modules`, so this is the first native dependency to ship;
  check the Windows NSIS build, the portable build and both Mac builds.
- About 24 MB extra per platform in the installer. The models are downloaded on first use, not shipped.
- macOS: `NSMicrophoneUsageDescription` already exists. Reword it to mention "Hey Chief".

## 8. Later (not in this build)

- **Phone voice.** Hold-to-talk in the mobile app, sending text through the existing relay as a new
  `agent.message` command, with spoken replies on the phone. Needs a decision on relaying full replies.
- **Better voices.** Kokoro or Piper through sherpa's text to speech instead of the system voices.
- **Meetings.** Swap Meetings' local Whisper for Parakeet (about 40× faster); separate change.

## 9. Build order

1. Voice engine: utility process, hidden mic window, models download, settings file, mute, dot. Test by
   showing transcripts only.
2. Voice thread and Chief routing, spoken replies, follow-up window, repeat-back. Plan: `docs/superpowers/plans/2026-12-16-hey-chief-voice-chief.md`.
3. Spoken approvals and the always-confirm list. Plan: `docs/superpowers/plans/2026-12-16-hey-chief-voice-approvals.md`.
4. Screen lease. Plan: `docs/superpowers/plans/2026-12-16-screen-lease.md`.
5. Voiceprint: enrol, check, strictness, delete. Plan: `docs/superpowers/plans/2026-12-16-voiceprint.md`.
6. Packaging on Windows and Mac, then the untested items from §2 to set the thresholds.

## 10. Testing

- Unit: the conversation state machine (wake → repeat-back → working → confirm → done, timeouts,
  "stop"), answer phrase matching, routing (idle vs busy Chief), screen lease ordering, strictness rules.
- Engine: recorded clips from the spike (owner, synthetic guest, near-misses, pauses) run through
  the utility process in a check script, so detection and transcription don't regress.
- In the app: the HR payslip conversation end to end on Gmail, a busy-Chief hand-off, a guest refused,
  muting, locking the PC.

## 11. Open questions

1. Real guest and phone-replay scores, which set the Normal cut-off.
2. False wakes per hour with TV or YouTube playing; may need a higher keyword threshold.
3. Room mic accuracy; may need a "speak a bit louder" hint when the voice level is low.
4. Should a refused guest get a spoken reply, or silence? (Proposed: a short reply.)
