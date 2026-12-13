/** Bundle (platform=node, format=cjs) and run. No actual services or user profile. */
import assert from "node:assert/strict";
import { buildHostTools, type FileApi } from "./tools";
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
  } finally { globalThis.fetch = originalFetch; }
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
