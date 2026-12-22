/**
 * The "Hey Chief" request pipeline: pure logic, no Electron or native code.
 * Real engines (keyword spotter, VAD, speech-to-text) plug in through the
 * interfaces below; a utility process feeds push() with 100 ms frames.
 */

import { justAnOpening, looksFinished } from "../../lib/endOfSpeech";
import { BARGE_MIN_SECONDS, bargeVerdict, rememberSpoken } from "../../lib/bargeIn";
import { RELEASE_TAIL_MS } from "../../lib/pushToTalk";
import { cosine, ENROLL_MIN_SECONDS, ENROLL_SECONDS, MIN_CHECK_SECONDS, VOICE_MATCH, voiceResult, type VoiceResult } from "../../lib/voiceCheck";

export const SAMPLE_RATE = 16000;
export const FRAME = 1600; // 100 ms
/** The VAD hands over a segment only after this much silence, so the speech in it ended this long ago. */
export const VAD_SILENCE_MS = 600;
/** The worker's one-time report when a frame isn't a 1600-sample Float32Array. */
export const AUDIO_FORMAT_ERROR = "Audio frames arrived in an unexpected format.";

export interface Spotter {
  accept(frame: Float32Array): boolean;
  reset(): void;
}
export interface Vad {
  /** Completed speech segments (a segment appears only after speech ends). */
  accept(frame: Float32Array): Float32Array[];
  speaking(): boolean;
  reset(): void;
}
export interface Transcriber {
  transcribe(audio: Float32Array): string;
  /** Names to lean towards (agents, apps, "Chief"); replaces the last list. */
  setHotwords?(phrases: string[]): void;
}
/** Turns speech into a voice fingerprint (L2-normalised), for the voice check. */
export interface Speaker {
  embed(audio: Float32Array): Float32Array;
}
export interface Engines {
  spotter: Spotter;
  vad: Vad;
  transcriber: Transcriber;
  speaker?: Speaker;
}

export type PipelineEvent =
  | { kind: "wake" }
  /** the first audio frame after a push-to-talk press: it is really listening now */
  | { kind: "push-listening" }
  /** the user talked over the Chief: stop speaking, a request is being collected */
  | { kind: "barge" }
  | { kind: "heard"; text: string; seconds: number; followUp: boolean; voice: VoiceResult; score: number | null; endedMs: number; wakeConfirmed: boolean; /** the request audio, only while cloud recognition is on */ audio?: Float32Array; /** started by push-to-talk */ pushed?: true; /** started by talking over the Chief */ barged?: true }
  /** heard: the words after a wake, when there were any. Only ever the wake phrase itself: more would be a request */
  | { kind: "nothing"; followUp: boolean; heard?: string; pushed?: true; barged?: true }
  | { kind: "enrolled"; vector: number[]; seconds: number }
  | { kind: "enroll-failed"; message: string };

export interface PipelineTimes {
  /** Silence after the last speech that ends a request. */
  quietMs: number;
  /** Silence after which a sentence that sounds finished ends the request already; null = always wait quietMs. */
  earlyMs: number | null;
  /** the wait after only "can you tell me": the rest is still coming */
  openingMs: number;
  /** Hard cap on one request. */
  maxMs: number;
  /** Give up when nothing is said after the wake. */
  noSpeechMs: number;
  /** Same, for the follow-up window. */
  followUpMs: number;
  /** Ignore the wake word this long after Chief stops talking. */
  echoTailMs: number;
}

export const DEFAULT_TIMES: PipelineTimes = { quietMs: 1500, openingMs: 3000, earlyMs: 1100, maxMs: 20000, noSpeechMs: 8000, followUpMs: 8000, echoTailMs: 300 };

const FILLER = String.raw`(?:um+|uh+|er+|ah+|hmm+)`;
const WAKE_RE = new RegExp(String.raw`(?:(?:\bh[ea]y|^\s*hi)[\s,.]+(?:${FILLER}[\s,.]+)?(?:chief|chef|chaif)\b[\s,.!?;:-]*)+`, "i");
const LEADING_FILLER = new RegExp(String.raw`^(?:${FILLER}\b[\s,.!?;:-]*)+`, "i");

/** Drop everything up to and including the first "hey (uh) chief" (speech caught before the wake
 *  word is noise), then any leading fillers. Text without a wake phrase is kept as it is. */
export function stripWake(text: string): string {
  const m = WAKE_RE.exec(text);
  const rest = m ? text.slice(m.index + m[0].length) : text;
  return rest.replace(LEADING_FILLER, "").trim();
}

/** Was the wake phrase really said? False for a false wake (a TV, a conversation). */
export function hasWake(text: string): boolean {
  return WAKE_RE.test(text);
}

type State =
  | { mode: "listening" }
  | {
      mode: "collecting";
      since: number;
      parts: Float32Array[];
      lastSpeech: number;
      endedAt: number;
      followUp: boolean;
      early: { parts: number; text: string } | null;
      /** push-to-talk: started by a press; held while the keys are down; ends at releaseAt (audio ms) after a hold */
      push?: { held: boolean; releaseAt: number | null; announced: boolean };
      /** started by talking over the Chief: its own voice starting again must not drop it */
      barge?: true;
    };

export class Pipeline {
  private state: State = { mode: "listening" };
  /** ms of audio received: every wait is counted in it, so a slow transcription can't distort one */
  private audioMs = 0;
  private speaking = false;
  private echoUntil = 0;
  private voiceprint: Float32Array | null = null;
  private enrolling: { since: number; parts: Float32Array[] } | null = null;
  private sendAudio = false;
  private wakeWord = true;
  private bargeIn = false;
  /** the tail of what the Chief has been saying, so its own voice coming back isn't taken for the user */
  private spoken = "";

  constructor(
    private readonly engines: Engines,
    /** the real clock, only to tell how long the user has been waiting (endedMs) */
    private readonly now: () => number,
    private readonly times: PipelineTimes = DEFAULT_TIMES,
  ) {}

  /** Chief is talking (or has stopped): the wake word is not heard meanwhile. `text`: what it is saying, for the echo check. */
  setSpeaking(on: boolean, text?: string): void {
    this.speaking = on;
    if (on && text) this.spoken = rememberSpoken(this.spoken, text);
    // a request or follow-up being collected now would pick up Clowder's own voice: drop it. Not a press: the
    // user is holding the shortcut to be heard (a line already on its way is cut by the page; echo cancellation is on).
    // Not a talk-over either: the user already cut in, and the page stops that line.
    if (on && this.state.mode === "collecting" && !this.state.push && !this.state.barge) this.back();
    if (!on) this.echoUntil = this.audioMs + this.times.echoTailMs;
    this.engines.spotter.reset();
  }

  /** "Hey Chief" off: the spotter isn't asked while listening (only push-to-talk starts a request). */
  setWakeWord(on: boolean): void {
    this.wakeWord = on;
    this.engines.spotter.reset();
  }

  /** Talk over the Chief: speech heard while it talks (and isn't its own voice) stops it and becomes a request. */
  setBargeIn(on: boolean): void {
    this.bargeIn = on;
  }

  /** Push-to-talk pressed: collect a request now, without a wake word, until the release (a hold) or silence (a tap). */
  startPush(): void {
    if (this.enrolling) return;
    this.engines.vad.reset();
    this.start(false);
    if (this.state.mode === "collecting") this.state.push = { held: true, releaseAt: null, announced: false };
  }

  /** Push-to-talk released. A hold ends the request a moment later; a tap leaves it to end on silence. */
  endPush(hold: boolean): void {
    const s = this.state;
    if (s.mode !== "collecting" || !s.push) return;
    s.push.held = false;
    if (hold) s.push.releaseAt = this.audioMs + RELEASE_TAIL_MS;
  }

  /** Listen for a reply without a wake word. */
  openFollowUp(): void {
    this.engines.vad.reset();
    this.start(true);
  }

  /** Stopped by the user: forget what is being said right now, without reporting it. */
  cancel(): void {
    if (this.state.mode !== "collecting") return;
    this.engines.vad.reset();
    this.back();
  }

  /** The owner's voiceprint, or null when there is none (or it was deleted): applies from the next request. */
  setVoiceprint(v: Float32Array | null): void {
    this.voiceprint = v;
  }

  /** Collect speech for a voiceprint. The wake word is off meanwhile (the sentences may say "Hey Chief"). */
  startEnroll(): void {
    this.back();
    this.engines.vad.reset();
    this.enrolling = { since: this.audioMs, parts: [] };
  }

  /** End enrolment: a voiceprint from the speech heard, or why there isn't one. */
  stopEnroll(): PipelineEvent {
    const e = this.enrolling;
    this.enrolling = null;
    this.back(); // a follow-up opened meanwhile would have heard the sentences
    this.engines.vad.reset();
    this.engines.spotter.reset();
    if (!e) return { kind: "enroll-failed", message: "Voice training wasn't running." };
    const audio = join(e.parts);
    const seconds = audio.length / SAMPLE_RATE;
    if (seconds < ENROLL_MIN_SECONDS) {
      return { kind: "enroll-failed", message: `Only ${Math.round(seconds)} s of speech heard. Move closer or speak up, and try again.` };
    }
    if (!this.engines.speaker) return { kind: "enroll-failed", message: "The voice check model isn't available." };
    const vector = Array.from(this.engines.speaker.embed(audio));
    return { kind: "enrolled", vector, seconds: Math.round(seconds * 10) / 10 };
  }

  /** Cloud recognition on: each heard carries the request audio (the same audio this PC transcribed). */
  setSendAudio(on: boolean): void {
    this.sendAudio = on;
  }

  push(frame: Float32Array): PipelineEvent[] {
    this.audioMs += (FRAME / SAMPLE_RATE) * 1000;
    const t = this.audioMs;
    const segments = this.engines.vad.accept(frame);
    if (this.enrolling) {
      // the Chief's own voice (a card or reply read aloud meanwhile) must not become part of the voiceprint
      if (!this.speaking && t > this.echoUntil) this.enrolling.parts.push(...segments);
      if (t - this.enrolling.since >= ENROLL_SECONDS * 1000) return [this.stopEnroll()];
      return [];
    }
    const s = this.state;

    if (s.mode === "listening") {
      if (this.speaking || t <= this.echoUntil) return this.bargeRules(segments, t);
      // segments here ended before the wake: not part of the request
      if (!this.wakeWord) return [];
      if (!this.engines.spotter.accept(frame)) return [];
      this.start(false);
      return [{ kind: "wake" }];
    }

    for (const seg of segments) {
      s.parts.push(seg);
      s.lastSpeech = t - VAD_SILENCE_MS;
      s.endedAt = this.now() - VAD_SILENCE_MS;
    }
    if (this.engines.vad.speaking()) {
      s.lastSpeech = t;
      s.endedAt = this.now();
    }

    const heard = s.parts.length > 0;
    const out: PipelineEvent[] = [];
    if (s.push && !s.push.announced) {
      s.push.announced = true;
      out.push({ kind: "push-listening" });
    }
    if (t - s.since >= this.times.maxMs) return [...out, heard ? this.finish(s, true) : this.giveUp(s)];
    if (s.push) {
      if (s.push.releaseAt !== null && t >= s.push.releaseAt) return [...out, heard ? this.finish(s) : this.giveUp(s)];
      // held: only the release (or the time limit) ends it
      if (s.push.held || s.push.releaseAt !== null) return out;
    }
    return [...out, ...this.quietRules(s, t, heard)];
  }

  /** While the Chief talks: is any finished stretch of speech the user cutting in? Then that speech starts a request. */
  private bargeRules(segments: Float32Array[], t: number): PipelineEvent[] {
    if (!this.bargeIn) return [];
    for (const seg of segments) {
      const seconds = seg.length / SAMPLE_RATE;
      if (seconds < BARGE_MIN_SECONDS) continue;
      // clearly another voice (the Chief's own, coming back through the speakers): not the owner cutting in
      if (this.voiceprint && this.engines.speaker && seconds >= MIN_CHECK_SECONDS && cosine(this.engines.speaker.embed(seg), this.voiceprint) < VOICE_MATCH) continue;
      const text = this.engines.transcriber.transcribe(seg);
      if (bargeVerdict(text, this.spoken) !== "barge") continue;
      this.start(false);
      const c = this.state as Extract<State, { mode: "collecting" }>;
      c.barge = true;
      c.parts.push(seg);
      c.lastSpeech = t - VAD_SILENCE_MS;
      c.endedAt = this.now() - VAD_SILENCE_MS;
      c.early = { parts: 1, text };
      return [{ kind: "barge" }];
    }
    return [];
  }

  /** A request being collected ends when the user has stopped speaking long enough. */
  private quietRules(s: Extract<State, { mode: "collecting" }>, t: number, heard: boolean): PipelineEvent[] {
    if (heard) {
      if (this.engines.vad.speaking()) return [];
      const quiet = t - s.lastSpeech;
      if (quiet < Math.min(this.times.quietMs, this.times.earlyMs ?? Infinity)) return [];
      const fresh = s.early?.parts !== s.parts.length;
      if (fresh) s.early = { parts: s.parts.length, text: this.engines.transcriber.transcribe(join(s.parts)) };
      const said = s.early!.text;
      const rest = stripWake(said);
      // only "Hey Chief" so far: the user is drawing breath, or waiting for the chime
      // (in a reply window too: calling it again is starting over)
      if (!rest && hasWake(said)) return quiet >= this.times.noSpeechMs ? [this.giveUp(s)] : [];
      return quiet >= (justAnOpening(rest) ? this.times.openingMs : this.times.quietMs) || (fresh && looksFinished(rest)) ? [this.finish(s)] : [];
    }
    const wait = s.followUp ? this.times.followUpMs : this.times.noSpeechMs;
    if (t - s.lastSpeech >= wait) return [this.giveUp(s)];
    return [];
  }

  private start(followUp: boolean): void {
    const t = this.audioMs;
    this.state = { mode: "collecting", since: t, parts: [], lastSpeech: t, endedAt: this.now(), followUp, early: null };
    this.engines.spotter.reset();
  }

  private back(): void {
    this.state = { mode: "listening" };
    this.engines.spotter.reset();
  }

  /** `cut`: the user was still talking at the time limit. */
  private finish(s: Extract<State, { mode: "collecting" }>, cut = false): PipelineEvent {
    const audio = join(s.parts);
    this.back();
    const said = s.early?.parts === s.parts.length ? s.early.text : this.engines.transcriber.transcribe(audio);
    const text = stripWake(said);
    if (!text) return this.nothing(s, said); // "Hey Chief." on its own: nothing to do
    const exact = audio.length / SAMPLE_RATE;
    // the whole request is scored (wake word included: it's the owner's voice too)
    const score =
      this.voiceprint && this.engines.speaker && exact >= MIN_CHECK_SECONDS
        ? Math.round(cosine(this.engines.speaker.embed(audio), this.voiceprint) * 100) / 100
        : null;
    return {
      kind: "heard",
      text,
      seconds: Math.round(exact * 10) / 10,
      followUp: s.followUp,
      voice: voiceResult(score, exact),
      score,
      endedMs: Math.max(0, Math.round(this.now() - s.endedAt)),
      wakeConfirmed: !cut && (s.followUp || !!s.push || !!s.barge || hasWake(said)),
      ...(this.sendAudio ? { audio } : {}),
      ...(s.push ? { pushed: true as const } : {}),
      ...(s.barge ? { barged: true as const } : {}),
    };
  }

  private giveUp(s: Extract<State, { mode: "collecting" }>): PipelineEvent {
    this.back();
    return this.nothing(s, s.early?.text);
  }

  private nothing(s: Extract<State, { mode: "collecting" }>, said?: string): PipelineEvent {
    return {
      kind: "nothing",
      followUp: s.followUp,
      ...(said && !s.followUp && !s.push && !s.barge ? { heard: said } : {}),
      ...(s.push ? { pushed: true as const } : {}),
      ...(s.barge ? { barged: true as const } : {}),
    };
  }
}

function join(parts: Float32Array[]): Float32Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Float32Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
