/**
 * Voice in the page: replies read aloud with the system's own voices (free,
 * offline), and speech to text through OpenRouter (Fish Audio), OpenAI or Groq
 * (Whisper) in the desktop app, or the browser's recognizer in a browser.
 */
import { getState } from "../state/store";
import type { ProviderConnection } from "../types";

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

/** Read text aloud. onStart: the sound has begun. */
export function speak(text: string, voiceName?: string, onStart?: () => void): Promise<void> {
  if (typeof speechSynthesis === "undefined") return Promise.resolve();
  stopSpeaking();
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
}

export function isSpeaking(): boolean {
  return !!speaking && typeof speechSynthesis !== "undefined" && speechSynthesis.speaking;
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
