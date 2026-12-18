# A natural voice on this PC (voice Part 2)

Status: approved (2026-12-18); decisions after the builder check folded in

## Why

Clowder speaks with Windows' own voices (Chromium `speechSynthesis`). They start instantly but sound
robotic, and that is a big part of "voice feels like it was made by an intern". The user wants a natural
voice that keeps Clowder's promise: private, free, works offline. They chose an on-PC voice over a
cloud voice (option A of three; a cloud voice may come later as an optional choice).

## What we measured (2026-12-18, this PC, 16 real Chief replies)

Throwaway scripts in the git-ignored `.superpowers/tts/`. Each reply was spoken, then heard back with
the on-PC recognizer (Parakeet) to catch wrong or dropped words.

- **Supertonic 3 (int8, through sherpa-onnx, which Clowder already ships): chosen.**
  - Makes speech in about half the time it takes to play (0.3x to 0.8x), the same on 1, 2 or 4
    threads. A short first sentence is ready in about 1 to 1.4 s.
  - Reads numbers, money, times and names: "$142" as "one hundred and forty two dollars", "10 a.m.",
    Priya, Arjun, WhatsApp, Spotify, Outlook. Brand names come out close ("Groc" for Groq).
  - 10 fixed voices, 44.1 kHz. The user picked voice 4 (sid 3).
  - Code MIT; model OpenRAIL-M (commercial use allowed; its use restrictions must be passed on).
- **Rejected:**
  - Kokoro: slower than playback (1.3x to 2.4x) and silently drops every word missing from its word
    list, including all numbers and forms like "opened" and "emails".
  - Kitten: garbled without eSpeak NG.
  - Piper: needs eSpeak NG phonemes, and Piper itself is now GPL-3.
  - PocketTTS: fast enough but garbles numbers ("Fort Hundred Fort Voriwan") and drops words.
  - Chatterbox: not supported by sherpa-onnx; would need a Python/PyTorch runtime.
  - Kokoro on CUDA: the sherpa-onnx npm build is CPU-only and most users have no NVIDIA GPU.
- **Licence check done:** sherpa-onnx 2.x no longer contains eSpeak NG ("espeak-ng is no longer used"),
  and Supertonic doesn't need it. No GPL code is shipped.

## Goals

- Clowder can speak with a natural voice made on this PC, free and offline.
- It is used everywhere Clowder speaks: "Hey Chief" replies, "Speak replies" in chat, the speaker
  button on a message, call mode and the voice preview (the user's pick).
- Each agent can have its own voice: the 10 natural voices sit in the same voice list as Windows' voices.
- First spoken word no more than about 1.5 s later than with Windows' voice for a short first sentence,
  and replies keep flowing without gaps between sentences.
- "Hey Chief" never misses a word because speech is being made.

## Non-goals

- A cloud voice (maybe later, as its own choice).
- Voice cloning, emotion or speed controls.
- Languages other than English (Supertonic 3 has 31; English only for now).
- Changing how listening, wake word or recognition work.

## Anti-goals (would make this a failure even if it works)

- Downloading 122 MB without the user asking.
- A reply that goes silent: any failure must fall back to the Windows voice.
- Clowder's window or the "Hey Chief" listener freezing while speech is made.
- Shipping eSpeak NG or anything GPL.

## Approaches considered

1. **Supertonic 3 on this PC (chosen).** Natural, private, free, fast enough; one-time download.
2. **Cloud voice with the user's own key** (Groq Orpheus, Inworld TTS-2 Flash). Natural and fast, but
   reply text leaves the PC, it costs money and needs a network. OpenAI's speech models are reported to
   shut down on 2027-01-06. Kept for later.
3. **Both, as a Settings choice.** More to build and explain now for little gain over 1.

## The design

### What the user sees

- **Settings → Voice** (Windows only, like the rest of that section), a new "Natural voice" row:
  "Speak with a natural voice made on this computer. Free and private; a one-time 122 MB download."
  States: Download button → progress with Cancel → "Ready" with Remove; a failed download says why
  with Try again. (The speech model has no Download or Remove button today: this row is new, styled
  like the speech-model progress.) Under it, a credit: "Uses Supertonic 3 by Supertone" with a link to
  its licence.
- **When the download finishes** (started from Settings or from any agent's voice list), the Chief of
  Staff's voice switches to Natural voice 4, whatever it was (the user's pick). Its previous voice is
  remembered: used if the natural voice fails, and restored by Remove. Done once, by the page, when it
  sees the status turn Ready; a flag in prefs stops a reload doing it again. No visible Chief: no switch.
  Other agents keep their voices.
- **Each agent's voice list** (agent settings, `AgentVoice`) gets a "Natural (on this computer)" group:
  "Natural voice 1" … "Natural voice 10", above the Windows voices. Picking one before the download
  shows the Download button in place. "Hear it" works for natural voices too.
- **Remove** deletes the files and gives the Chief back its remembered voice. Any other agent on a
  natural voice uses the Windows default voice until it is downloaded again; its choice is kept.
- **Windows only for now** (the user's pick), like "Hey Chief" and Settings → Voice. On Mac, Linux and
  in the browser build the natural group is hidden and a stored `natural:<n>` (e.g. an agent shared from
  Windows) is spoken with the default voice; the stored value is kept.

### How it works

- **One switch point.** `speak()` in `src/lib/voice.ts` stays the only way Clowder speaks. A voice value
  of `natural:<n>` (n = 1..10) goes to the natural voice; anything else goes to `speechSynthesis` as
  today. `stopSpeaking()` and `isSpeaking()` cover both. `speak()` always settles (resolves) on finish,
  stop, error and fallback, never rejects: `say()` in `voiceBridge.ts` cleans up the speaking flag and
  the pill in its `finally`, and call mode and `ListenButton` wait on it.
- **A speech worker of its own.** A new Electron utility process (like the voice worker) loads
  sherpa-onnx `OfflineTts` with the Supertonic files, on 1 thread. It is separate from the "Hey Chief"
  listener so making speech never delays listening. It loads on first use and closes after 10 minutes
  unused.
- **Made ahead, so there are no gaps.** "Hey Chief" calls `speak()` once per sentence and each call
  stops the previous one, so `speak()` alone can never see the next sentence. A new
  `prepareSpeech(text, voice)` in `voice.ts` starts making a sentence as soon as `queueSay` queues it;
  `speak()` uses the ready (or in-progress) audio for the same voice and text; `stopSpeaking()` drops
  everything prepared. Inside one `speak()` call (long chat replies) the text is split into pieces and
  the next piece is made while the current one plays.
- **Pieces of at most about 200 characters**, split at sentence ends, then commas, then spaces: long
  run-on text never takes long enough to hit the fallback.
- **Playback in the page** with Web Audio (PCM float, 44.1 kHz from the worker). `onStart` fires when the
  first sound plays, so the first-word timing stays honest.
- **Stopping** cancels any sentence being made and stops playback at once (Esc, Stop on the pill,
  "Hey Chief, stop", a new reply).
- **Falling back:** model not downloaded, worker failed to start, a piece that fails or isn't ready
  5 s after it was asked for → that reply continues with the Chief's remembered voice (other agents:
  the Windows default). Logged once, never shown as an error mid-reply.
- **Download:** the same pinned, checksummed download as the speech model (`downloadModels` in
  `src/host/voice/models.ts`: a part-done file restarts, finished and checked files are kept), into
  `userData/voice-models/supertonic-3-int8/`.

### Files to fetch

Supertonic is only published as a `.tar.bz2` (GitHub, k2-fsa `tts-models` release); Node can't unpack
bz2 without a new dependency, and it isn't on Hugging Face as separate files. **My call:** host the
9 extracted files (`duration_predictor.int8.onnx`, `text_encoder.int8.onnx`, `vector_estimator.int8.onnx`,
`vocoder.int8.onnx`, `tts.json`, `unicode_indexer.bin`, `voice.bin`, `LICENSE`, `README.md`) as assets on
a release of a **new public repo just for model files** (`Barry-Anil/clowder-models`, the user's pick),
each pinned by size and SHA-256. Not the app's own download repo (`Barry-Anil/tombot`): a model release
there could become "latest" and break the share link (`ShareAgent.tsx`) or the updater.

### Licence duties

- OpenRAIL-M (the user's pick of where):
  - the model's `LICENSE` is downloaded with it;
  - the credit and licence link under the Natural voice row in Settings;
  - a short section on the website's terms page (repo `Barry-Anil/clowder-website`) passing on the
    use restrictions.

## Constraints

- No new npm dependencies; sherpa-onnx-node 2.0.4 as shipped.
- Windows only for now (see above).
- Pure rules in `src/lib`, checks as `*.check.ts`, as elsewhere.

## Left to the builder

- Exact IPC names and message shapes; how audio is passed (transferable buffers).
- How pieces are split (reuse `endsSentence` from `src/lib/speakEarly.ts` if it fits).
- Whether speech work also waits while "Hey Chief" is hearing a request (`pill.collecting` /
  `pill.deciding`, the checks `turnToSpeak` already makes). Builder's call: yes.
- `chiefOf` is private to `voiceBridge.ts`; export it or share it.
- The agent "Try" button keeps its fixed sentence and works for natural voices too.
