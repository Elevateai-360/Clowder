# Speech recognition for "Hey Chief" requests

Status: draft, waiting for approval (2026-12-18)

## Why

"Hey Chief" requests are often misheard live: "open Notepad" came back as "hope not pad", "op not bad",
"node pad" and "mood pad". A misheard request wastes a whole agent run, or does the wrong thing. The
user wants recognition good enough to trust. They also want to choose between keeping request audio on
the PC and getting the best accuracy from a cloud service, so both options ship and the user picks one.

## What we measured (2026-12-18, the user's 20 recordings)

The measuring scripts are throwaway and live in the git-ignored `.superpowers/asr/`.

- **Clipped word starts are the main cause.** The app hands the model only the VAD's speech pieces,
  joined end to end. Silero cuts each piece close to where it thinks speech starts, so the first
  sound of a word goes missing.
  - Same model, same recording: the whole clip gave "open invoice number seven three one nine", but
    the joined pieces gave "put in voice number 7319".
  - "close this window, then open my notes" lost "then".
  - "Hey Chief, what time is it?" came out as "Dame as it".
  - Adding 250 ms of the original audio before each piece and 150 ms after it fixed all three.
  - This matches the live symptoms, where "open" loses its start.
- **On this PC (Parakeet TDT 0.6b v2, whole clips):** 6.1% of request words wrong with greedy search,
  at 0.57 s a request.
  - With beam search and a list of names (agents, connected apps, the 193 Start-menu apps, "Chief") at
    hotword score 1.0 or 1.5, it falls to 4.8% at 0.64 to 0.75 s.
  - Adding action words, or score 2.5, made it much worse (up to 19%): the list starts inventing words.
- **Cloud (Groq):**
  - whisper-large-v3 with a short prompt of names got every request right apart from one spelling
    ("Catherine" for "Katherine"). It even got "twenty third", which Parakeet hears as "trady third".
    Round trip was 0.40 s median and 0.55 s at worst.
  - whisper-large-v3-turbo was worse than Parakeet, and the prompt made it worse still.
- **Both mishear "Hey Chief" on very short lines.** Parakeet gives "His stop", Whisper gives "Hey Ceef"
  or "I, Cheef".
- **Limits of the measurement:** the recordings are cleaner than live use, none says "Notepad", and
  live audio is never saved.

## Goals

- Requests arrive with their first word intact, whichever recognition is chosen.
- A Settings → Voice choice: **On this PC** (the default) or **Cloud (Groq)**.
- Cloud is accurate and adds no more than about half a second. If it's slow or fails, the request
  still goes through using the on-PC result.
- On this PC gets better at names: agents, connected apps and installed apps.

## Non-goals

- Changing how the end of a request is detected. That stays on the PC, using the on-PC transcript.
- Cloud through OpenAI or OpenRouter. Only Groq was measured; more can come later.
- A different on-PC model.
- Fixing "Hey Chief" being heard as "His" on two-word requests. The wake detector already confirmed the
  wake, and the request still carries the right command.
- Saving live audio.

## Anti-goals

- Wake-word listening must never leave the PC. Cloud receives only the audio of one request, after the
  wake.
- A cloud outage or a missing key must never stop a request from being heard.
- Words the user never said must not appear: keep the word list light.

## Approaches considered

- **A. Settings choice, both measured (chosen by the user).** On this PC stays the default and gains
  the fixes; Cloud is opt-in.
- **B. On this PC only, with the fixes.** No audio leaves the PC, but it's less accurate on numbers and
  unusual words.
- **C. Cloud first everywhere.** Best accuracy, but sends voice out by default and depends on a key and
  the network.

The user picked A: "give both the option for the users to pick", then "go with the Settings choice,
measure both first".

## Design

### 1. Padded speech pieces (both options)

- The VAD wrapper in `src/host/voice/sherpaEngines.ts` keeps a short rolling buffer of recent audio.
- Each piece it hands over includes 250 ms of audio before the VAD's start and 150 ms after its end,
  taken from that buffer. `front().start` gives the sample offset.
- Next pieces that overlap after padding are merged, so no audio is repeated.
- The pipeline's `join(parts)` is unchanged, and so are the voiceprint scoring and the enrolment input
  (both take the same pieces).
- Builder's call: the exact buffer size. It must cover the padding plus the VAD's 600 ms silence delay.

### 2. On this PC: word list

- Use `modified_beam_search` with `maxActivePaths: 4` and `hotwordsScore: 1.0`.
- The list holds "Hey Chief", "Chief", agent names, connected app names and Start-menu app names. No
  action words.
- Phrases are given as tokens from `tokens.txt`. The model folder has no `bpe.vocab`, so the
  tokenisation is greedy longest match, with "▁" starting each word, as in the measurement script.
  Phrases that can't be tokenised are skipped.
- The main process builds the list and sends it to the worker in `init`, plus a new
  `{ type: "hotwords"; list: string[] }` message when agents or apps change. Changing the list is cheap:
  it's per stream (`createStream(hotwords)`).
- The Start-menu names come from `Get-StartApps`, which `src/host/computer.ts` already runs for
  `computer_open`. Reuse that listing. Builder's call: how often to refresh it, and capping the list at
  about 300 phrases.

### 3. Cloud (Groq)

- The worker's `heard` message gains the request audio: the joined padded pieces as 16 kHz mono
  Float32, sent only when the setting is Cloud.
- On `heard`, the main process:
  - encodes the audio as WAV;
  - calls a new host function, `transcribeRequest(connection, wav, prompt, signal)`, next to the
    existing `transcribe` in `src/host/voice.ts`. It uses the same vault key swap, the model
    `whisper-large-v3`, language `en`, temperature 0 and the prompt;
  - waits at most **1500 ms**;
  - on success, runs `stripWake` on the cloud text and uses it as the request;
  - on timeout, an error or empty text, uses the on-PC text and logs why in the dev log.
- Dictation and call mode keep `whisper-large-v3-turbo`; they're unchanged.
- Builder's call: how the existing `transcribe` and the new function share code.
- The prompt is "Hey Chief." followed by the agent names and connected app names, kept under Groq's
  224-token prompt limit. Start-menu apps are left out because they're too many for the prompt.
- If the cloud text has no request after the wake phrase but the on-PC text does, use the on-PC text.
- The voiceprint check, `wakeConfirmed`, `seconds` and `endedMs` still come from the on-PC side.
- The pill keeps showing its "thinking" state while the cloud call is out. The voice timing log gets a
  `cloudMs` field and whether it fell back.

### 4. Settings → Voice

- A new `recognition: "local" | "cloud"` field in `VoiceListenSettings`, defaulting to `"local"` and
  saved in `voice-listen.json`. Reading an unknown value falls back to `"local"`, as `repeatBack` does.
- A row in `VoiceSection.tsx`, "Understand requests", using the same `Choice` control as "Before
  starting a request", with two options:
  - "On this PC": "Nothing you say leaves this computer."
  - "Cloud (Groq)": "Your request is sent to Groq after "Hey Chief". Listening for "Hey Chief" stays on
    this computer."
- Cloud is disabled when no Groq account is connected and on. The hint then says: "Connect Groq in
  Settings → AI to use this." If the account is removed later, requests use the on-PC result.
- No new motion. The `Choice` control already exists, so the UI skills don't add anything here.

## Testing

- Unit checks, test first:
  - padding and merging pieces;
  - the tokeniser (known words, unknown characters skipped);
  - the settings default and fallback;
  - choosing between cloud and on-PC text (timeout, error, empty, wake-only);
  - the prompt staying under its limit.
- The measurement scripts are re-run on the 20 recordings through the real pipeline
  (`scripts/voice-tune.mjs`). Every line must keep its first word, and "open invoice" must survive.
- Live test by the user: "Hey Chief, open Notepad" and a few name requests, once with each setting.

## Left to the builder

The buffer size, sharing code with `transcribe`, the Start-menu refresh and cap, and the dev-log wording.
