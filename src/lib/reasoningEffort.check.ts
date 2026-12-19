// Run: bash .superpowers/all.sh reasoningEffort
// Measured 19 Dec: the risk judge asked for low thinking, but OpenAI-style requests never sent it, so gpt-oss-20b
// reasoned at its default (about 3x the output tokens). A request can now ask for an effort; a server that refuses it gets the request again without.
import assert from "node:assert/strict";
import type { ProviderConnection } from "../types";
import { streamChat } from "./llm";

(globalThis as any).window = globalThis;
(globalThis as any).localStorage = { getItem: () => null };
const ok = () => new Response([{ choices: [{ delta: { content: "ok" } }] }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const run = (reasoningEffort?: "low", refuse = false) => {
  const bodies: any[] = [];
  globalThis.fetch = (async (_u: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    if (refuse && "reasoning_effort" in body) return new Response('{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}', { status: 400 });
    return ok();
  }) as typeof fetch;
  return streamChat({
    connection: { id: "c", kind: "groq", name: "G", baseUrl: "https://x.test/v1", models: [], enabled: true, hasKey: true } as unknown as ProviderConnection,
    modelId: "m", system: "s", turns: [{ role: "user", content: "hi" }], thinking: "low", reasoningEffort, signal: new AbortController().signal, onText: () => undefined,
  }).then((r) => ({ r, bodies }));
};

async function main() {
  let { r, bodies } = await run("low");
  assert.equal(r.text, "ok");
  assert.deepEqual(bodies.map((b) => b.reasoning_effort), ["low"]);
  ({ bodies } = await run());
  assert.ok(!("reasoning_effort" in bodies[0]), "chats that don't ask send nothing new");
  ({ r, bodies } = await run("low", true));
  assert.equal(r.text, "ok", "a server that refuses it still answers");
  assert.deepEqual(bodies.map((b) => "reasoning_effort" in b), [true, false]);
  console.log("reasoningEffort checks passed");
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
