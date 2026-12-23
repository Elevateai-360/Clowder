// The Bot API answers 429 with Retry-After when the agent is held back on the ChatGPT plan share.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BotApiWait, initBotApi, newKey, setEnabled, stopBotApi } from "./botapi";

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "botapi-wait-"));
  let waiting = true;
  initBotApi({
    dir,
    ask: async () => {
      if (waiting) throw new BotApiWait("Waiting: your ChatGPT plan is at 84% (5-hour window), background work is kept under 80%. Tries again after 3:40 pm", 1200);
      return "Fine";
    },
    hook: async () => true,
    audit: () => undefined,
    log: () => undefined,
  });
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  await setEnabled(true, port);
  const key = newKey("bot-1");
  const ask = () => fetch(`http://127.0.0.1:${port}/v1/bots/bot-1/messages`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ text: "status?" }) });

  const held = await ask();
  assert.equal(held.status, 429);
  assert.equal(held.headers.get("retry-after"), "1200");
  const body = (await held.json()) as { error: string; retryAfter: number };
  assert.match(body.error, /^Waiting: your ChatGPT plan is at 84%/);
  assert.equal(body.retryAfter, 1200);

  waiting = false;
  const ok = await ask();
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { reply: "Fine" });

  stopBotApi();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("botapiWait checks passed");
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
