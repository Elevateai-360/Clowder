# Speech Recognition Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Hey Chief" requests arrive with their first word intact, name-aware on the PC, with an opt-in Groq cloud recognition that falls back to the PC.

**Architecture:**
- The VAD wrapper pads each speech piece from a rolling audio buffer.
- The on-PC transcriber switches to beam search with a per-stream word list, which the main process builds and sends to the voice worker.
- In Cloud mode, the worker attaches the request audio to `heard`. The main process sends it to Groq whisper-large-v3 with a 1500 ms limit, then delivers either the cloud text or the on-PC text.

**Tech Stack:** Electron 38 utility process, sherpa-onnx-node 2.0.4 (Parakeet TDT int8, Silero VAD), TypeScript, React, standalone `*.check.ts` tests bundled with esbuild.

**Spec:** `docs/superpowers/specs/2026-12-18-speech-recognition-design.md`

## Global Constraints

- **Padding:** 250 ms before each speech piece and 150 ms after it, at 16 kHz. That is 4000 and 2400 samples.
- **On-PC decoding:**
  - `decodingMethod: "modified_beam_search"`, `maxActivePaths: 4`, `hotwordsScore: 1.0`.
  - Word list: "Hey Chief", "Chief", agent names, connected app names, Start-menu app names. **No action words.** Cap of 300 phrases.
- **Cloud:**
  - Groq only. Model `whisper-large-v3`, `language=en`, `temperature=0`, prompt under 224 tokens. Wait at most **1500 ms**.
  - Dictation and call mode keep `whisper-large-v3-turbo`, unchanged.
- **Privacy:** wake-word listening never leaves the PC. Only one request's audio is sent, and only when the setting is Cloud. Audio is never saved.
- **Settings:** `recognition: "local" | "cloud"`, default `"local"`; an unknown value reads as `"local"`.
- **UI copy, verbatim:**
  - Row label "Understand requests".
  - Options "On this PC" / "Cloud (Groq)".
  - Hints: "Nothing you say leaves this computer." / "Your request is sent to Groq after "Hey Chief". Listening for "Hey Chief" stays on this computer." / "Connect Groq in Settings → AI to use this."
- **Repo rules:**
  - Typecheck with `npx tsc -p tsconfig.json --noEmit`, never an emitting tsc.
  - LF line endings, plain descriptive commit messages.
  - Run checks with `bash .superpowers/all.sh <name>` from `D:\personal-projects\tombot-openapp`. The output is in `.superpowers/chk/out/`.
  - Recordings stay in `%LOCALAPPDATA%\clowder-voice-tuning` and are never committed.

## Review Focus

1. **Esc or Stop during the 1500 ms cloud wait.** The request must not be delivered afterwards. Test in Task 5.
2. **Whisper's wake spellings.** "Hey Ceef, stop.", "I, Cheef, book a table…", "Hey Chish, go back." must come out as the request alone, not with the wake words. Test in Task 5.
3. **Follow-up replies.** They have no wake phrase, so the cloud text must be used as it is, never trimmed. Test in Task 5.
4. **Groq switched off or removed while the setting is Cloud.** The on-PC text is used, without an error. Test in Task 5.
5. **Padding at stream start and after `reset()`.** A piece starting earlier than 250 ms into the stream, or right after a reset, must not read before the buffer or from audio before the reset. Test in Task 1.

---

### Task 1: Padded speech pieces

**Files:**
- Create: `src/host/voice/padding.ts`
- Test: `src/host/voice/padding.check.ts`
- Modify: `src/host/voice/sherpaEngines.ts` (`makeVad`, about lines 82–122)

**Interfaces:**
- Produces: `class AudioHistory`:
  - `constructor(capacity: number)`
  - `push(frame: Float32Array): void`
  - `padded(start: number, length: number, before?: number, after?: number): Float32Array`, with `before` defaulting to `PAD_BEFORE` and `after` to `PAD_AFTER`
  - `reset(): void`
- Produces constants: `PAD_BEFORE = 4000`, `PAD_AFTER = 2400`.
- `start` is the absolute sample index since the last `reset()`, the same count as sherpa's `vad.front().start`.

- [ ] **Step 1: Write the failing test** in `padding.check.ts`. Feed a ramp (`sample i = i`), so the values show which samples came back. Assertions:
  - `padded(10000, 3000)` returns samples 6000 to 15399 (length 9400).
  - A piece at `start = 1000` starts at sample 0, so nothing is read before the stream.
  - Two pieces where the second's padded start falls inside the first's padded end: the second begins at the first's padded end, so no sample appears twice.
  - `after` is clipped to what has been pushed.
  - After `reset()`, counting restarts at 0 and no earlier audio is returned.
  - With capacity 32000, asking for audio older than the buffer returns only what is still held.
- [ ] **Step 2:** Run `bash .superpowers/all.sh padding`. Expected: FAIL, because `./padding` doesn't exist.
- [ ] **Step 3: Implement `AudioHistory`** as a ring buffer of the last `capacity` samples, tracking a total pushed count and the last returned padded end, so overlapping pieces merge.
- [ ] **Step 4:** Run `bash .superpowers/all.sh padding`. Expected: PASS.
- [ ] **Step 5: Wire it into `makeVad`.**
  - Push every incoming frame into an `AudioHistory(SAMPLE_RATE * 4)`.
  - Build each segment with `history.padded(seg.start, seg.samples.length)` instead of copying `seg.samples`.
  - `reset()` also resets the history.
  - First confirm by logging that sherpa's `start` counter restarts after `vad.reset()`. If it does not, keep an offset so `start` stays relative to the reset, and record that as a ruling.
- [ ] **Step 6: Verify end to end on the recordings.** Run `node scripts/voice-tune.mjs --dir "$LOCALAPPDATA/clowder-voice-tuning" --models "$APPDATA/Clowder/voice-models/parakeet-tdt-0.6b-v2-int8" | grep " full "`. Expected:
  - 15.wav: "open invoice number…"
  - 12.wav contains "then open my notes".
  - No line is cut off.
  - Run `bash .superpowers/all.sh sherpaEngines pipeline worker`. Expected: all pass.
- [ ] **Step 7: Commit** with "Voice: pad each speech piece so word starts aren't clipped".

### Task 2: On-PC word list in the engine and worker

**Files:**
- Create: `src/host/voice/hotwords.ts`
- Test: `src/host/voice/hotwords.check.ts`
- Modify: `src/host/voice/sherpaEngines.ts` (`makeTranscriber`), `src/host/voice/pipeline.ts` (`Transcriber`), `src/host/voice/worker.ts`

**Interfaces:**
- Produces in `hotwords.ts`:
  - `toPieces(phrase: string, vocab: Set<string>): string | null`: greedy longest match. Each word starts with "▁"; returns null if any character has no piece.
  - `hotwordString(phrases: string[], vocab: Set<string>, cap = 300): string`: dedupes, skips nulls, keeps the first `cap` phrases, joins with "/".
- Produces: `Transcriber` gains `setHotwords(phrases: string[]): void`.
- Produces: `ToWorker` gains `{ type: "hotwords"; list: string[] }`.

- [ ] **Step 1: Write the failing test** in `hotwords.check.ts`. Use a small vocab `{"▁N","ot","ep","ad","▁Chief","▁C","hief","▁Hey"}`. Assertions:
  - `toPieces("Notepad")` returns `"▁N ot ep ad"`.
  - `toPieces("Hey Chief")` returns `"▁Hey ▁Chief"`.
  - `toPieces("Café")` returns null.
  - `hotwordString(["Notepad","Notepad","Café","Hey Chief"])` returns `"▁N ot ep ad/▁Hey ▁Chief"`.
  - `hotwordString` with 400 phrases yields 300 entries.
- [ ] **Step 2:** Run `bash .superpowers/all.sh hotwords`. Expected: FAIL, because the module is missing.
- [ ] **Step 3: Implement `hotwords.ts`.**
- [ ] **Step 4:** Run `bash .superpowers/all.sh hotwords`. Expected: PASS.
- [ ] **Step 5: Engine.**
  - `makeTranscriber` reads `tokens.txt` into a vocab set and uses the Global Constraints decoding settings.
  - `setHotwords` stores `hotwordString(list, vocab)`.
  - `transcribe` calls `createStream(hotwords)` when the string is non-empty, and `createStream()` otherwise.
- [ ] **Step 6: Worker.** On `hotwords`, call `engines.transcriber.setHotwords(list)`. Keep a reference to the engines in the worker, or add a `Pipeline.setHotwords(list)` pass-through.
- [ ] **Step 7: Add a case to `sherpaEngines.check.ts`** (it needs `PARAKEET_DIR`): after `setHotwords(["Notepad","Chief"])`, transcribing `fixtures/owner.wav` still returns non-empty text, and decoding does not throw. Run `bash .superpowers/all.sh sherpaEngines worker`. Expected: PASS.
- [ ] **Step 8: Commit** with "Voice: beam search with a word list of names on this PC".

### Task 3: The main process builds and sends the word list

**Files:**
- Create: `src/lib/voiceWords.ts`
- Test: `src/lib/voiceWords.check.ts`
- Modify: `src/host/computer.ts` (export `startAppNames`), `src/host/voiceListen.ts` (send on ready and on wake)

**Interfaces:**
- Produces:
  - `voiceWordList(o: { bots: string[]; apps: string[]; startApps: string[] }): string[]`: "Hey Chief" and "Chief" first, then bots, apps and start apps.
    - Each name is cleaned: drop "(…)", keep `[A-Za-z0-9 '+.-]`, collapse spaces.
    - Names over 4 words are dropped, and duplicates are removed case-insensitively.
  - `cloudPrompt(o: { bots: string[]; apps: string[] }): string`: "Hey Chief. Agents: … Apps: …." Cut whole names until it is at most 600 characters (well under 224 tokens).
  - `startAppNames(): Promise<string[]>` in `computer.ts`: the names from the existing `call("apps")`. Returns [] when the computer helper isn't supported or fails.

- [ ] **Step 1: Write the failing test** `voiceWords.check.ts`. Assertions:
  - The list starts with `["Hey Chief","Chief"]`.
  - "Microsoft Edge (Beta)" becomes "Microsoft Edge".
  - A 5-word name is dropped.
  - "notepad" and "Notepad" keep one entry.
  - No action words appear: "open", "close", "type", "pause", "stop".
  - `cloudPrompt` with 200 long names is ≤ 600 characters, starts with "Hey Chief.", and contains no cut-off name.
- [ ] **Step 2:** Run `bash .superpowers/all.sh voiceWords`. Expected: FAIL.
- [ ] **Step 3: Implement `voiceWords.ts`.**
- [ ] **Step 4:** Run `bash .superpowers/all.sh voiceWords`. Expected: PASS.
- [ ] **Step 5: Wire it into `voiceListen.ts`.**
  - Read bot and app names from `loadSnapshot()` (`bots[].name`, `apps[].name`), the same source `index.ts` uses for connections. Pass a `words: () => { bots: string[]; apps: string[] }` dependency in `initVoiceListen` from `index.ts`.
  - Cache `startAppNames()` and refresh it at most every 10 minutes.
  - On `ready`, and on each `wake`, send `{ type: "hotwords", list }`, but only when the list changed since the last send. On a wake it arrives before the request finishes.
- [ ] **Step 6:** Run `bash .superpowers/all.sh voiceListen voiceWords` and `npx tsc -p tsconfig.json --noEmit`. Expected: pass, with no type errors.
- [ ] **Step 7: Commit** with "Voice: send agent, app and Start-menu names to the recogniser".

### Task 4: The "Understand requests" setting

**Files:**
- Modify:
  - `src/lib/voiceListen.ts` (`VoiceListenSettings`, `DEFAULT_VOICE_SETTINGS`)
  - `src/host/voiceListen.ts` (`validVoiceSettings`)
  - `src/host/index.ts` (`voice-listen:set` patch, about line 676)
  - `src/components/VoiceSection.tsx` (`Choice`, new row next to "Before starting a request")
- Test: `src/host/voiceListen.check.ts`, `src/components/voiceSection.check.tsx`

**Interfaces:**
- Produces: `export type Recognition = "local" | "cloud"`, and `VoiceListenSettings.recognition: Recognition`.
- Produces: `groqReady(connections: ProviderConnection[]): ProviderConnection | undefined` in `src/lib/voiceListen.ts`: the first connection with `kind === "groq"`, enabled and with a key.
- Produces: `Choice` gains an optional `disabled?: T[]` prop. A disabled option can't be picked and has `aria-disabled`.

- [ ] **Step 1: Write the failing tests.**
  - In `voiceListen.check.ts`:
    - `validVoiceSettings({}).recognition === "local"`.
    - `validVoiceSettings({recognition:"cloud"}).recognition === "cloud"`.
    - `validVoiceSettings({recognition:"x"}).recognition === "local"`.
    - `groqReady` returns the enabled Groq connection with a key, and `undefined` for one that is disabled, has no key, or isn't Groq.
  - In `voiceSection.check.tsx`:
    - The row "Understand requests" renders both options with the verbatim hints.
    - Without a ready Groq connection, "Cloud (Groq)" is disabled and the connect hint shows.
    - With one, picking it calls `onChange({ recognition: "cloud" })`.
- [ ] **Step 2:** Run `bash .superpowers/all.sh voiceListen voiceSection`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The field and its validation.
  - `index.ts` accepts `p.recognition === "local" || p.recognition === "cloud"`.
  - `VoiceSection` reads connections with `useApp` from `src/state/store`, as `TranscriptTab.tsx` does.
  - The hint under the row follows the selected option, or shows the connect hint when Cloud is unavailable.
  - No new motion: the existing `Choice` styles only.
- [ ] **Step 4:** Run `bash .superpowers/all.sh voiceListen voiceSection` and the typecheck. Expected: PASS.
- [ ] **Step 5: Commit** with "Voice settings: choose where requests are understood".

### Task 5: Cloud recognition with fallback

**Files:**
- Create: `src/host/voice/wav.ts`, `src/lib/cloudRequest.ts`
- Test: `src/host/voice/wav.check.ts`, `src/lib/cloudRequest.check.ts`, `src/host/voice.check.ts`, `src/host/voice/pipeline.check.ts`
- Modify:
  - `src/host/voice/pipeline.ts` (`heard` carries `audio`)
  - `src/host/voice/worker.ts` (`ToWorker` `{ type: "send-audio"; on: boolean }`, `heard.audio?`)
  - `src/host/voice.ts` (`transcribeRequest`)
  - `src/host/voiceListen.ts` (heard handler, timing)
  - `src/lib/voiceTiming.ts` (`cloudMs?`, `cloudFellBack?`)

**Interfaces:**
- Consumes: `Recognition` and `groqReady` (Task 4), `cloudPrompt` (Task 3), `stripWake` and `hasWake` from `pipeline.ts`.
- Produces:
  - `wavBytes(samples: Float32Array, rate = 16000): Buffer`: 16-bit PCM mono with a RIFF header.
  - `transcribeRequest(connection: ProviderConnection, wav: Buffer, prompt: string, signal: AbortSignal): Promise<string>`: the same URL, vault secret, https and redirect rules as `transcribe`. Fields: `model=whisper-large-v3`, `language=en`, `temperature=0`, `prompt`, `file` named `request.wav`, type `audio/wav`. Share the request code with `transcribe`; leave `transcribe`'s behaviour unchanged.
  - `requestText(local: string, cloud: { text?: string; error?: string }, followUp: boolean): { text: string; used: "cloud" | "local"; why?: string }` in `cloudRequest.ts`.
  - `stripCloudWake(text: string): string`: `stripWake`, and if that found no wake phrase, also removes one leading sound-alike. The first word matches `/^(?:h\w{0,3}|i)$/i` and the second `/^(?:ch|sh|c)(?:ee|ie|ei|e|i)(?:f+|sh|ef)?$/i`, followed by punctuation or a space.
  - `PipelineEvent` heard and `FromWorker` heard gain `audio?: Float32Array`. The worker includes it only while `send-audio` is on.

- [ ] **Step 1: Write the failing tests.**
  - `cloudRequest.check.ts`, for `stripCloudWake`:
    - "Hey Ceef, stop." → "stop."
    - "I, Cheef, book a table for 4 people on Friday." → "book a table for 4 people on Friday."
    - "Hey Chish, go back." → "go back."
    - "Hey Chief, open Gmail." → "open Gmail."
    - "Hi Charlie, call me" is unchanged.
  - `cloudRequest.check.ts`, for `requestText`:
    - It uses the cloud text when present: `used: "cloud"`.
    - It falls back with `why` when there is an error, empty text, or cloud text that is only the wake phrase while the local text has a request.
    - On a follow-up, "Hey Ceef sounds good" is kept whole, because no wake stripping happens on follow-ups.
  - `wav.check.ts`: the header reads "RIFF"/"WAVE", the rate is 16000, there is 1 channel at 16 bits, the data length is 2 × samples, and 1.0 is clamped to 32767.
  - `voice.check.ts`: `transcribeRequest` posts to `…/audio/transcriptions` with `model` "whisper-large-v3", `language` "en", `temperature` "0", the prompt and `file.name` "request.wav". The existing `transcribe` cases still expect "whisper-large-v3-turbo".
  - `pipeline.check.ts`: the `heard` event carries the same audio that was transcribed.
- [ ] **Step 2:** Run `bash .superpowers/all.sh cloudRequest wav voice pipeline`. Expected: FAIL.
- [ ] **Step 3: Implement** `wav.ts`, `cloudRequest.ts`, `transcribeRequest`, the pipeline `audio` field, and the worker's `send-audio` flag.
- [ ] **Step 4:** Run `bash .superpowers/all.sh cloudRequest wav voice pipeline worker`. Expected: PASS.
- [ ] **Step 5: Wire it into the host heard handler in `voiceListen.ts`.**
  - Send `send-audio` on `ready` and whenever `recognition` changes. It is on only when `recognition === "cloud"` and a Groq connection is ready.
  - On `heard` with `audio` present:
    1. Capture the current `gen` and a stop counter.
    2. Call `transcribeRequest(groq, wavBytes(audio), cloudPrompt(words()), AbortSignal.timeout(1500))`.
    3. Run the cloud text through `stripCloudWake`.
    4. Use `requestText(m.text, …, m.followUp)` to choose the text.
    5. If `stopVoice` ran or `gen` changed meanwhile, deliver nothing.
    6. Otherwise call `deps.onHeard` with the chosen text.
  - Call `pillEnded()` only once the text is chosen, so the pill keeps its "thinking" state while the cloud call is out.
  - Keep `{ ms, fellBack }` in a variable that `recordVoiceTiming` merges as `cloudMs` and `cloudFellBack`, the same way `takePillMs()` works.
  - The dev log notes `cloud` or `local (<why>)`.
  - The Groq connection comes from `loadSnapshot()` connections through `groqReady`.
  - Without audio, or in local mode, the current path is unchanged.
- [ ] **Step 6: Add a `voiceListen.check.ts` case** using an injectable transcribe function. Cover:
  - A stop during a pending cloud call delivers nothing.
  - A cloud error delivers the local text.
  - Groq disabled delivers the local text without calling transcribe.
- [ ] **Step 7:** Run the full suite (the command from the speech-recognition notes), then `npx tsc -p tsconfig.json --noEmit` and `npm run build`. Expected: all checks pass, no type errors, and the build succeeds.
- [ ] **Step 8: Commit** with "Voice: optional Groq recognition for requests, falling back to this PC".

### Task 6: Docs and measurement

**Files:** Modify `docs/features.md` (the voice section).

- [ ] **Step 1: Docs.** Add the "Understand requests" choice to `docs/features.md`: what each option sends, and the fallback.
- [ ] **Step 2: Re-measure.**
  - Re-run `node .superpowers/asr/measure.mjs` with the engine settings now in the code. Expected: request words wrong ≤ 4.8%.
  - Re-run `scripts/voice-tune.mjs`. Expected: every line keeps its first word.
- [ ] **Step 3: Commit** with "Docs: speech recognition choice". The PR body lists what was measured, and states that the live test ("Hey Chief, open Notepad" and name requests, with each setting) is left to the user.
