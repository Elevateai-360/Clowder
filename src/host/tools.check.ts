/** Bundle (platform=node, format=cjs) and run. No actual services or user profile. */
import assert from "node:assert/strict";
import { buildHostTools, type FileApi } from "./tools";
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
  } finally { globalThis.fetch = originalFetch; }
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
