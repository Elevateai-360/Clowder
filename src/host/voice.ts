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

export async function transcribe(connection: ProviderConnection, audioBase64: string, mime: string, language?: string): Promise<string> {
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
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: deps.secret("Bearer vault:" + connection.id, url) },
    body: form,
    // a request carrying a key never follows a redirect
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Transcription failed (${res.status}).`);
  const json = (await res.json()) as { text?: string };
  return String(json.text ?? "").trim();
}
