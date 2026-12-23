// Run: bash .superpowers/all.sh redactOutput
import assert from "node:assert/strict";
import type { IpcMain } from "electron";
import { redactConsole, redactingIpc } from "./redactOutput";

async function main() {
  // every console method prints one redacted line, formatted as console would
  const lines: string[] = [];
  const fake = { log: (s: string) => lines.push("log " + s), info: (s: string) => lines.push("info " + s), warn: (s: string) => lines.push("warn " + s), error: (s: string) => lines.push("error " + s), debug: (s: string) => lines.push("debug " + s) } as unknown as Console;
  redactConsole(fake);
  fake.log("calling %s with %d", "https://x.com/?api_key=abc", 2);
  fake.warn("key", { token: "t-1" });
  fake.error(new Error("failed: Bearer abcdef1234567890xyz"));
  fake.info("all fine");
  assert.equal(lines[0], "log calling https://x.com/?api_key=[redacted] with 2");
  assert.match(lines[1]!, /^warn key \{ token: '\[redacted\]' \}$/);
  assert.match(lines[2]!, /^error Error: failed: Bearer \[redacted\]/);
  assert.equal(lines[3], "info all fine");

  // a handler's error reaches the page redacted; a good answer is untouched
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  const ipc = { handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(c, fn), on: () => "on" } as unknown as IpcMain;
  const wrapped = redactingIpc(ipc);
  wrapped.handle("bad", async () => {
    throw new Error("request failed: password=hunter2");
  });
  wrapped.handle("good", async (_e, x) => `got ${String(x)}`);
  await assert.rejects(Promise.resolve(handlers.get("bad")!({})), (e: Error) => e.message === "request failed: password=[redacted]" && !String(e.stack).includes("hunter2"));
  assert.equal(await handlers.get("good")!({}, 5), "got 5");
  assert.equal((wrapped.on as unknown as () => string)(), "on", "other methods pass through");
  console.log("redactOutput: ok");
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
