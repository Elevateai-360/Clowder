/** Bundle (platform=node, format=cjs) and run. No actual services or user profile. */
import assert from "node:assert/strict";
import { buildHostTools, computerTools, type FileApi } from "./tools";
import { computerSupported } from "./computer";
import { createHash } from "node:crypto";
import { alwaysConfirm } from "../lib/voiceRisk";
import { initComposio } from "./composio";
import type { RunRequest } from "./protocol";

async function main() {
  const originalFetch = globalThis.fetch;
  let requests = 0, enabled = false;
  globalThis.fetch = async () => { requests++; throw Error("A text-only draft must not contact an app broker"); };
  initComposio({ dir: process.cwd(), getKey: () => "", getConsumerKey: () => enabled ? "ck_test_only" : "", openExternal: () => { throw Error("Must not open a browser"); }, emit: () => {}, audit: () => {}, log: () => {} });
  enabled = true;
  const files: FileApi = {
    root: () => { throw Error("A text-only draft must not inspect files"); },
    list: () => { throw Error("Must not list files"); }, read: () => { throw Error("Must not read files"); }, write: () => { throw Error("Must not write files"); },
  };
  const request = { botId: "test", tools: { disabled: true, web: false, files: false, mcpServers: [], apps: [], appConnections: ["gmail"] } } as unknown as RunRequest;
  try {
    for (const protocol of ["openai", "anthropic"] as const) {
      const result = await buildHostTools(request, protocol, files, new AbortController().signal);
      assert.deepEqual(result.tools, []);
      assert.deepEqual(result.set.client, []);
      assert.equal(result.set.serverWeb, false);
    }
    request.tools = { ...request.tools, web: true, files: true, workspace: true, memory: true, browser: true, data: true, computer: true };
    const all = await buildHostTools(request, "openai", files, new AbortController().signal);
    assert.deepEqual(all.tools, [], "disabled wins over every individual capability");
    assert.equal(requests, 0, "the configured consumer broker is never contacted");
    console.log("Text-only host tool checks passed");

    // cloud clicks say what they hit, so a voice request can ask before one that sends
    request.tools = { disabled: false, web: false, files: false, mcpServers: [], apps: [], cloud: "00000000-0000-0000-0000-000000000000" } as unknown as RunRequest["tools"];
    const click = (await buildHostTools(request, "openai", files, new AbortController().signal)).tools.find((t) => t.name === "cloud_click");
    assert.ok(click, "cloud_click is offered");
    assert.deepEqual((click.schema as { required: string[] }).required, ["x", "y", "target"]);
    assert.equal(click.describe({ x: 100, y: 200, target: "Send button" }), 'click "Send button" at 100, 200');
    assert.equal(click.describe({ x: 1, y: 2, target: "Report icon", double: true }), 'double-click "Report icon" at 1, 2');
    assert.equal(click.describe({ x: 1, y: 2 }), "click 1, 2");
    assert.match(click.preview!({ x: 1, y: 2, target: "Send button" }) ?? "", /"Send button"/);
    const tricky = click.describe({ x: 1, y: 2, target: 'x" \n"Send' });
    assert.equal(tricky.match(/"/g)?.length, 2);
    assert.doesNotMatch(tricky, /\n/);
    assert.equal(alwaysConfirm("cloud.act", `cloud_click ${tricky}`, ""), "send");
    assert.ok(click.describe({ x: 1, y: 2, target: "a".repeat(200) }).length < 330);
    assert.equal(alwaysConfirm("cloud.act", `cloud_click ${click.describe({ x: 1, y: 2, target: "the control in the toolbar of the message window right next to the attachment menu, labelled Send" })}`, ""), "send");
    console.log("cloud_click target checks passed");

    // This PC on a Mac: no media tool, Mac words and keys; Windows exactly as before
    const shape = (list: ReturnType<typeof computerTools>) => list.map((t) => ({ name: t.name, description: t.description, schema: t.schema }));
    const win = computerTools("win32");
    assert.equal(createHash("sha256").update(JSON.stringify(shape(win))).digest("hex"), "650676ed93a1df7a51e8ab3756eb8bcb00f226f1269cadb9e828b637c3fc6613", "Windows tools unchanged");
    const mac = computerTools("darwin");
    const byName = (n: string) => mac.find((t) => t.name === n);
    assert.equal(byName("computer_media"), undefined, "no computer_media on a Mac");
    assert.match(byName("computer_key")!.description, /cmd\+s/);
    assert.match(byName("computer_key")!.description, /backspace/);
    assert.match(byName("computer_open")!.description, /Applications folder/);
    assert.doesNotMatch(byName("computer_open")!.description, /Start menu/);
    assert.match(byName("computer_focus")!.description, /macOS/);
    assert.match(byName("computer_click")!.description, /To pause or play a video or music, read its window and click its own Pause or Play button\./);
    for (const t of mac) assert.doesNotMatch(t.description, /Start menu|Windows|this PC/, t.name);
    assert.deepEqual(mac.map((t) => t.name), win.map((t) => t.name).filter((n) => n !== "computer_media"));
    assert.equal(computerSupported("darwin"), true);
    assert.equal(computerSupported("win32"), true);
    assert.equal(computerSupported("linux"), false);
    console.log("This PC platform checks passed");
  } finally { globalThis.fetch = originalFetch; }
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
