// Run: npx esbuild src/lib/cachedUsage.check.ts --bundle --platform=node --define:import.meta.env={} --outfile=node_modules/.cache/cachedUsage.cjs && node node_modules/.cache/cachedUsage.cjs
// DeepSeek reports how much of a request it had cached, and charges far less for it. Counting it all as new made the spending too high.
import assert from "node:assert/strict";
import type { ProviderConnection, ToolActivity } from "../types";
import { runClientTool, streamChat } from "./llm";

(globalThis as any).window = globalThis;
(globalThis as any).localStorage = { getItem: () => null };
const ask = (usage: object) => {
  const events = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [], usage }];
  globalThis.fetch = (async () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })) as typeof fetch;
  return streamChat({
    connection: { id: "c", kind: "deepseek", name: "D", baseUrl: "https://x.test/v1", models: [], enabled: true, hasKey: true } as unknown as ProviderConnection,
    modelId: "m", system: "s", turns: [{ role: "user", content: "hi" }], thinking: "auto", signal: new AbortController().signal, onText: () => undefined,
  });
};

async function main() {
  let r = await ask({ prompt_tokens: 22000, completion_tokens: 50, prompt_cache_hit_tokens: 20000, prompt_cache_miss_tokens: 2000 });
  assert.deepEqual([r.input, r.cacheRead, r.output], [2000, 20000, 50]);
  // a provider that doesn't say: all of it is new
  r = await ask({ prompt_tokens: 100, completion_tokens: 5 });
  assert.deepEqual([r.input, r.cacheRead, r.output], [100, 0, 5]);
  // a nonsense number never makes the input negative
  r = await ask({ prompt_tokens: 100, completion_tokens: 5, prompt_cache_hit_tokens: 500 });
  assert.deepEqual([r.input, r.cacheRead], [0, 100]);

  // 18 Dec: the chat said a key went to Notepad when it went to Brave. The tool knows better once it runs
  const seen: ToolActivity[] = [];
  const key = { name: "computer_key", description: "", schema: { type: "object", properties: {}, required: [] }, describe: () => 'k in "Notepad"', run: async () => ({ text: "Pressed", detail: 'k in "Brave"' }) } as any;
  await runClientTool([key], "1", "computer_key", {}, { signal: new AbortController().signal, toolContext: {} as any, onTool: (a) => seen.push(a) });
  assert.deepEqual(seen.map((a) => [a.status, a.detail]), [["running", 'k in "Notepad"'], ["done", 'k in "Brave"']]);
  console.log("cachedUsage ok");
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
