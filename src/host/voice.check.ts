/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. */
import assert from "node:assert/strict";
import { initVoice, transcribe, transcribeRequest } from "./voice";
import type { ProviderConnection } from "../types";

const connection = (kind: ProviderConnection["kind"], patch: Partial<ProviderConnection> = {}): ProviderConnection => ({
  id: kind, kind, name: kind, baseUrl: "https://openrouter.ai/api/v1/", models: [], enabled: true, hasKey: true, createdAt: 0, ...patch,
});

async function main() {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  const secrets: { value: string; url: string }[] = [];
  let status = 200;
  initVoice({ secret: (value, url) => { secrets.push({ value, url }); return "Bearer test-key"; } });
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init! });
    return new Response(JSON.stringify({ text: "  Hello from voice  " }), { status });
  };
  const audio = Buffer.from("recorded audio").toString("base64");
  try {
    for (const [kind, model] of [
      ["openrouter", "fish-audio/transcribe-2-pro:free"],
      ["openai", "whisper-1"],
      ["groq", "whisper-large-v3-turbo"],
    ] as const) {
      const baseUrl = kind === "openrouter" ? "https://openrouter.ai/api/v1/" : `https://api.${kind}.com/v1/`;
      assert.equal(await transcribe(connection(kind, { baseUrl }), audio, "audio/webm;codecs=opus", "EN"), "Hello from voice");
      const call = calls.at(-1)!;
      assert.equal(call.url, baseUrl + "audio/transcriptions");
      assert.equal(call.init.method, "POST");
      assert.equal(call.init.redirect, "error");
      assert.equal(new Headers(call.init.headers).get("authorization"), "Bearer test-key");
      assert.equal(new Headers(call.init.headers).has("content-type"), false, "fetch must supply the multipart boundary");
      assert.deepEqual(secrets.at(-1), { value: `Bearer vault:${kind}`, url: call.url });
      const form = call.init.body as FormData;
      assert.equal(form.get("model"), model);
      assert.equal(form.get("language"), "en");
      const file = form.get("file") as File;
      assert.equal(file.name, "speech.webm");
      assert.equal(file.type, "audio/webm");
      assert.equal(await file.text(), "recorded audio");
    }
    const count = calls.length;
    await assert.rejects(transcribe(connection("openrouter", { hasKey: false }), audio, "audio/webm"), /connected OpenRouter/);
    await assert.rejects(transcribe(connection("anthropic"), audio, "audio/webm"), /connected OpenRouter/);
    await assert.rejects(transcribe(connection("openrouter"), "", "audio/webm"), /No audio/);
    await assert.rejects(transcribe(connection("openrouter", { baseUrl: "http://openrouter.ai/api/v1" }), audio, "audio/webm"), /https provider/);
    assert.equal(calls.length, count, "invalid requests must not upload audio");
    status = 429;
    await assert.rejects(transcribe(connection("openrouter"), audio, "audio/webm"), /Transcription failed \(429\)/);
    status = 402;
    await assert.rejects(transcribe(connection("openrouter"), audio, "audio/webm"), /funded account/);

    // a "Hey Chief" request: Groq's standard model, the name prompt, a wav, a signal
    status = 200;
    {
      const groqConn = connection("groq", { baseUrl: "https://api.groq.com/openai/v1" });
      const wav = Buffer.from("RIFF fake wav");
      const ctl = new AbortController();
      assert.equal(await transcribeRequest(groqConn, wav, "Hey Chief. Agents: Scout.", ctl.signal), "Hello from voice");
      const call = calls.at(-1)!;
      assert.equal(call.url, "https://api.groq.com/openai/v1/audio/transcriptions");
      assert.equal(call.init.redirect, "error");
      assert.deepEqual(secrets.at(-1), { value: "Bearer vault:groq", url: call.url });
      const form = call.init.body as FormData;
      assert.equal(form.get("model"), "whisper-large-v3");
      assert.equal(form.get("language"), "en");
      assert.equal(form.get("temperature"), "0");
      assert.equal(form.get("prompt"), "Hey Chief. Agents: Scout.");
      const file = form.get("file") as File;
      assert.equal(file.name, "request.wav");
      assert.equal(file.type, "audio/wav");
      assert.ok(call.init.signal, "the caller's time limit reaches fetch");
      await assert.rejects(transcribeRequest(connection("groq", { hasKey: false }), wav, "", ctl.signal), /Groq/);
      await assert.rejects(transcribeRequest(connection("openai"), wav, "", ctl.signal), /Groq/);
    }

    // Exercise the renderer's real provider selection and IPC handoff without a microphone.
    const handoffs: unknown[][] = [];
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      desktop: { voice: { transcribe: async (...args: unknown[]) => { handoffs.push(args); return "Fish transcript"; } } },
      addEventListener: () => {}, clearTimeout: () => {}, setTimeout: () => 0,
    } });
    const { setState } = await import("../state/store");
    const voice = await import("../lib/voice");
    const fish = connection("openrouter");
    setState({ connections: [connection("anthropic"), connection("openrouter", { enabled: false }), connection("openrouter", { hasKey: false }), fish] });
    assert.equal(voice.sttConnection(), fish);
    assert.equal(voice.canTranscribe(), true);
    assert.equal(await voice.transcribe(new Blob(["recorded audio"], { type: "audio/webm" })), "Fish transcript");
    assert.deepEqual(handoffs[0]!.slice(0, 3), [fish, audio, "audio/webm"]);
    const groq = connection("groq");
    setState({ connections: [groq, fish] });
    assert.equal(voice.sttConnection(), groq, "preserve existing connection priority");
    setState({ connections: [connection("openrouter", { enabled: false })] });
    assert.equal(voice.canTranscribe(), false);
    await assert.rejects(voice.transcribe(new Blob(["audio"])), /connected OpenRouter/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("voice checks passed");
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
