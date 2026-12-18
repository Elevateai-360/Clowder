/// <reference types="node" />
/**
 * Speech to text for dictation and call mode: Fish Audio through OpenRouter,
 * or Whisper through OpenAI or Groq. Runs in the main process so the key, swapped in from the
 * vault for the provider's own origin, never reaches the page.
 */
import type { ProviderConnection } from "../types";

const MAX_BYTES = 20 * 1024 * 1024;

export interface VoiceDeps {
  /** "Bearer vault:<id>" with the real key, only for that key's own origin */
  secret: (value: string, url: string) => string;
}

let deps: VoiceDeps | null = null;

export function initVoice(d: VoiceDeps): void {
  deps = d;
}

export function sttModel(kind: string): string | null {
  if (kind === "openrouter") return "fish-audio/transcribe-2-pro:free";
  if (kind === "groq") return "whisper-large-v3-turbo";
  if (kind === "openai") return "whisper-1";
  return null;
}

export async function transcribe(connection: ProviderConnection, audioBase64: string, mime: string, language?: string, signal?: AbortSignal): Promise<string> {
  if (!deps) throw new Error("Voice isn't ready.");
  const model = sttModel(connection?.kind);
  if (!model || !connection.hasKey) throw new Error("Speech to text needs a connected OpenRouter, OpenAI or Groq account (Settings → AI).");
  const audio = Buffer.from(String(audioBase64 ?? ""), "base64");
  if (!audio.length) throw new Error("No audio was recorded.");
  if (audio.length > MAX_BYTES) throw new Error("That recording is too long.");
  const url = connection.baseUrl.replace(/\/+$/, "") + "/audio/transcriptions";
  if (!/^https:\/\//i.test(url)) throw new Error("Speech to text needs an https provider.");
  const type = /^audio\/[\w.+-]+(;.*)?$/.test(mime) ? mime.split(";")[0]! : "audio/webm";
  const form = new FormData();
  form.append("file", new Blob([audio], { type }), "speech." + (type.split("/")[1] ?? "webm"));
  form.append("model", model);
  if (language && /^[a-z]{2}$/i.test(language)) form.append("language", language.toLowerCase());
  return post(connection, url, form, signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : undefined);
}

/** POST the form with the account's key (only to the key's own origin, never following a redirect) and return the text. */
async function post(connection: ProviderConnection, url: string, form: FormData, signal: AbortSignal | undefined): Promise<string> {
  if (!deps) throw new Error("Voice isn't ready.");
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: deps.secret("Bearer vault:" + connection.id, url) },
    body: form,
    // a request carrying a key never follows a redirect
    redirect: "error",
    signal,
  });
  if (!res.ok) {
    if (res.status === 402) throw new Error(`${connection.kind === "openrouter" ? "OpenRouter requires a funded account for audio requests, including free transcription models." : "The transcription provider requires account credit for audio."} Check the provider's credits or choose another speech provider.`);
    if (res.status === 401 || res.status === 403) throw new Error("The speech provider rejected access. Check its API key and audio permissions in AI providers.");
    throw new Error(`Transcription failed (${res.status}).`);
  }
  const json = (await res.json()) as { text?: string };
  return String(json.text ?? "").trim();
}

/** A "Hey Chief" request (cloud recognition): Groq's standard model, which measured most accurate, with names as a prompt. */
export async function transcribeRequest(connection: ProviderConnection, wav: Buffer, prompt: string, signal: AbortSignal): Promise<string> {
  if (!deps) throw new Error("Voice isn't ready.");
  if (connection?.kind !== "groq" || !connection.hasKey) throw new Error("Cloud recognition needs a connected Groq account (Settings → AI).");
  if (!wav.length || wav.length > MAX_BYTES) throw new Error("No usable request audio.");
  const url = connection.baseUrl.replace(/\/+$/, "") + "/audio/transcriptions";
  if (!/^https:\/\//i.test(url)) throw new Error("Speech to text needs an https provider.");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "request.wav");
  form.append("model", "whisper-large-v3");
  form.append("language", "en");
  form.append("temperature", "0");
  if (prompt) form.append("prompt", prompt);
  return post(connection, url, form, signal);
}
