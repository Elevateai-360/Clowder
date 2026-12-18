/**
 * Voice in the page: replies read aloud with the system's own voices (free,
 * offline), and speech to text through OpenRouter (Fish Audio), OpenAI or Groq
 * (Whisper) in the desktop app, or the browser's recognizer in a browser.
 */
import { getState } from "../state/store";
import type { ProviderConnection } from "../types";
import { naturalSid, type NaturalVoiceStatus } from "./naturalVoice";
import { NaturalSpeaker, type Playing } from "./naturalSpeaker";

/* ---------------------------------------------------------------- speak */

export function voices(): SpeechSynthesisVoice[] {
  return typeof speechSynthesis === "undefined" ? [] : speechSynthesis.getVoices();
}

/** Markdown → something pleasant to hear: no code blocks, links read as their text. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " (code omitted) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/[*_>~|]/g, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);
}

let speaking: SpeechSynthesisUtterance | null = null;

/* Natural voice (Supertonic 3, made on this computer by the desktop app; Windows only). */
let naturalStatus: NaturalVoiceStatus = { state: "missing" };
let natural: NaturalSpeaker | null = null;
let audioCtx: AudioContext | null = null;

function naturalApi() {
  return typeof window === "undefined" ? undefined : window.desktop?.naturalVoice;
}

/** Follow the download status from the first use on. */
function watchNatural(): void {
  const api = naturalApi();
  if (!api || natural) return;
  natural = new NaturalSpeaker({ make: (t, sid, id) => api.say(t, sid, id), play: playAudio, cancel: () => api.stop(), drop: (id) => api.drop?.(id) });
  void api.get().then((s) => (naturalStatus = s), () => {});
  api.onStatus((s) => (naturalStatus = s));
}
if (naturalApi()) watchNatural();

function playAudio(a: { samples: Float32Array; sampleRate: number }, onStart: () => void): Playing {
  audioCtx ??= new AudioContext();
  if (audioCtx.state === "suspended") void audioCtx.resume();
  const buf = audioCtx.createBuffer(1, a.samples.length, a.sampleRate);
  buf.copyToChannel(a.samples as Float32Array<ArrayBuffer>, 0);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioCtx.destination);
  let end!: () => void;
  const done = new Promise<void>((r) => (end = r));
  src.onended = () => end();
  src.start();
  onStart();
  return {
    done,
    stop: () => {
      try {
        src.stop();
      } catch {
        /* never started */
      }
      end();
    },
  };
}

function naturalReady(): boolean {
  watchNatural();
  return !!natural && naturalStatus.state === "ready";
}

/** Start making the first part of `text` now when `voiceName` is a natural voice, so speaking it starts at once. */
export function prepareSpeech(text: string, voiceName?: string): void {
  const sid = naturalSid(voiceName);
  if (sid === null || !naturalReady()) return;
  natural!.prepare(speakable(text), sid);
}

/**
 * Read text aloud. onStart: the sound has begun. A natural voice ("natural:<n>") that isn't available, or
 * fails part-way, continues with `fallbackVoice` (the Chief's remembered voice), else the default voice.
 * Always resolves.
 */
export async function speak(text: string, voiceName?: string, onStart?: () => void, fallbackVoice?: string): Promise<void> {
  const sid = naturalSid(voiceName);
  if (sid === null) return speakSystem(text, voiceName, onStart);
  const fallback = naturalSid(fallbackVoice) === null ? fallbackVoice : undefined;
  if (!naturalReady()) return speakSystem(text, fallback, onStart);
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  speaking = null;
  let started = false;
  const once = () => {
    if (started) return;
    started = true;
    onStart?.();
  };
  const r = await natural!.speak(speakable(text), sid, once);
  if (r !== "fallback") return;
  console.warn("[voice] the natural voice couldn't finish this reply; using the Windows voice for the rest");
  return speakSystem(natural!.lastRest, fallback, once);
}

function speakSystem(text: string, voiceName?: string, onStart?: () => void): Promise<void> {
  if (typeof speechSynthesis === "undefined") return Promise.resolve();
  speechSynthesis.cancel();
  natural?.halt();
  const u = new SpeechSynthesisUtterance(speakable(text));
  const v = voiceName ? voices().find((x) => x.name === voiceName) : undefined;
  if (v) u.voice = v;
  u.rate = 1.03;
  speaking = u;
  if (onStart) u.onstart = () => onStart();
  return new Promise((resolve) => {
    u.onend = () => resolve();
    u.onerror = (e) => {
      if (import.meta.env.DEV) console.info("[voice] speech error", e.error);
      resolve();
    };
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking(): void {
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  speaking = null;
  natural?.stop();
}

export function isSpeaking(): boolean {
  return !!natural?.speaking || (!!speaking && typeof speechSynthesis !== "undefined" && speechSynthesis.speaking);
}

/* --------------------------------------------------------------- listen */

/** The first enabled account with a key that supports transcription. */
export function sttConnection(): ProviderConnection | undefined {
  return getState().connections.find((c) => c.enabled && c.hasKey && (c.kind === "openrouter" || c.kind === "groq" || c.kind === "openai"));
}

export function canTranscribe(): boolean {
  return !!window.desktop?.voice && !!sttConnection();
}

export interface Recording {
  /** resolves with the audio once you stop talking (or stop() is called) */
  done: Promise<Blob | null>;
  stop: () => void;
  /** 0..1, for a level meter */
  level: () => number;
}

/** Record from the microphone until a pause after speech (or a hard limit). */
export async function recordUntilSilence(opts: { silenceMs?: number; maxMs?: number } = {}): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);
  const recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "" });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  let current = 0;
  let heard = false;
  let quietSince = Date.now();
  const started = Date.now();
  const silenceMs = opts.silenceMs ?? 1300;
  const maxMs = opts.maxMs ?? 60_000;
  let stopped = false;

  const done = new Promise<Blob | null>((resolve) => {
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
      resolve(heard && chunks.length ? new Blob(chunks, { type: recorder.mimeType || "audio/webm" }) : null);
    };
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (recorder.state !== "inactive") recorder.stop();
  };
  const tick = () => {
    if (stopped) return;
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const b of buf) sum += ((b - 128) / 128) ** 2;
    current = Math.sqrt(sum / buf.length);
    const now = Date.now();
    if (current > 0.04) {
      heard = true;
      quietSince = now;
    }
    if ((heard && now - quietSince > silenceMs) || now - started > maxMs) return stop();
    requestAnimationFrame(tick);
  };
  recorder.start(250);
  requestAnimationFrame(tick);
  return { done, stop, level: () => Math.min(1, current * 6) };
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function transcribe(blob: Blob): Promise<string> {
  const api = window.desktop?.voice;
  const connection = sttConnection();
  if (!api || !connection) throw new Error("Speech to text needs a connected OpenRouter, OpenAI or Groq account (Settings → AI).");
  return api.transcribe(connection, await toBase64(blob), blob.type, (navigator.language || "en").slice(0, 2));
}

/* ----------------------------------------------------------- call mode */

let calling = false;
export const inCall = () => calling;
export const setInCall = (on: boolean) => {
  calling = on;
};

type Recognizer = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};
const BrowserSpeech = (window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: new () => Recognizer }).webkitSpeechRecognition;

export const canListen = () => canTranscribe() || !!BrowserSpeech;

/** Hear one thing said: provider transcription when connected, else the browser's recognizer. */
export function listenOnce(): { result: Promise<string>; stop: () => void } {
  if (canTranscribe()) {
    let rec: Recording | null = null;
    let cancelled = false;
    const result = (async () => {
      rec = await recordUntilSilence();
      if (cancelled) rec.stop();
      const blob = await rec.done;
      return blob && !cancelled ? transcribe(blob) : "";
    })();
    return {
      result,
      stop: () => {
        cancelled = true;
        rec?.stop();
      },
    };
  }
  if (!BrowserSpeech) return { result: Promise.reject(new Error("Listening isn't available here.")), stop: () => undefined };
  const r = new BrowserSpeech();
  r.lang = navigator.language || "en-US";
  r.interimResults = false;
  r.continuous = false;
  let text = "";
  const result = new Promise<string>((resolve) => {
    r.onresult = (e) => {
      text = Array.from(e.results)
        .map((x) => x[0]?.transcript ?? "")
        .join(" ");
    };
    r.onend = () => resolve(text.trim());
    r.onerror = () => resolve("");
  });
  r.start();
  return { result, stop: () => r.stop() };
}
