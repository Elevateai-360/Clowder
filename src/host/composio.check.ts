/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cancelConnect, connect, initComposio, openSignIn, resetForNewKey, signInLink, type AppsStatus } from "./composio";
import { forgetSession, listTools } from "../lib/mcp";

async function main() {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".composio-check-"));
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  let enabled = false, platform = false, mode = "success", opened = 0, listCalls = 0, aborted = false;
  const events: AppsStatus[] = [];
  const url = "https://connect.composio.dev/link/test-only";
  initComposio({ dir, getKey: () => enabled && platform ? "ak_test" : "", getConsumerKey: () => enabled && !platform ? "ck_test" : "", openExternal: async () => { opened++; if (mode === "browser-error") throw new Error("No browser handler"); }, emit: (s) => events.push(s), audit: () => {}, log: () => {} });
  enabled = true;
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const body = req.method === "POST" ? JSON.parse(await req.clone().text()) : {};
    if (req.url.startsWith("https://backend.composio.dev/")) {
      const p = new URL(req.url).pathname;
      const value = p.endsWith("/toolkits/gmail") ? {} : p.endsWith("/auth_configs") ? { items: [{ id: "config", toolkit: { slug: "gmail" } }] }
        : p.endsWith("/connected_accounts/link") ? { redirect_url: url, connected_account_id: "account" }
          : p.endsWith("/connected_accounts/account") ? { status: "ACTIVE" }
            : { items: [{ id: "account", status: "ACTIVE", toolkit: { slug: "gmail" } }] };
      return Response.json(value);
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "test", version: "1" } } }, { headers: { "mcp-session-id": "test-session" } });
    if (body.method === "tools/list") {
      listCalls++;
      if (mode === "stale") return new Response(null, { status: 404 });
      if (mode === "stall" || mode === "cancel") {
        if (mode === "cancel") queueMicrotask(() => cancelConnect("gmail"));
        return new Promise<Response>((_resolve, reject) => {
          const fail = () => { aborted = true; reject(req.signal.reason); };
          if (req.signal.aborted) fail(); else req.signal.addEventListener("abort", fail, { once: true });
        });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "COMPOSIO_MANAGE_CONNECTIONS", inputSchema: { type: "object" } }] } });
    }
    const operation = body.params.arguments.toolkits[0].action;
    const text = operation === "add" ? JSON.stringify({ data: { redirect_url: url } }) : JSON.stringify({ data: { accounts: [{ id: "test-account", status: "ACTIVE" }] } });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text }], isError: false } });
  };
  const reset = (next: string) => { resetForNewKey(); forgetSession("composio"); mode = next; opened = 0; listCalls = 0; aborted = false; events.length = 0; };
  try {
    reset("stall");
    AbortSignal.timeout = (ms) => originalTimeout(ms === 30_000 ? 30 : ms);
    const stalled = await connect("gmail");
    assert.match(stalled.error!, /within 30 seconds/);
    assert.deepEqual(stalled.connecting, []);
    assert.equal(opened, 0);
    assert.equal(aborted, true, "the request deadline reaches tool discovery");
    AbortSignal.timeout = originalTimeout;

    reset("cancel");
    const cancelled = await connect("gmail");
    assert.deepEqual(cancelled.connecting, []);
    assert.equal(cancelled.error, undefined);
    assert.equal(aborted, true, "cancellation reaches tool discovery");

    reset("browser-error");
    const failed = await connect("gmail");
    assert.match(failed.error!, /Couldn't open your browser/);
    assert.deepEqual(failed.connecting, []);
    assert.deepEqual(failed.signInLinks, ["gmail"], "retain the link for user-controlled copy/open recovery");
    assert.equal(signInLink("gmail"), url);
    assert.equal(JSON.stringify(failed).includes(url), false, "status never exposes the OAuth URL");
    await assert.rejects(openSignIn("gmail"), /No browser handler/);
    cancelConnect("gmail");
    assert.throws(() => signInLink("gmail"), /expired/);

    reset("success");
    const good = await connect("gmail");
    assert.equal(good.accounts.some((a) => a.appId === "gmail" && a.status === "ACTIVE"), true);
    assert.deepEqual(good.connecting, [], "the returned state includes final cleanup");
    assert.deepEqual(good.awaitingSignIn, []);
    assert.deepEqual(good.signInLinks, []);
    assert.equal(opened, 1);
    assert.ok(events.some((e) => e.awaitingSignIn?.includes("gmail")));

    reset("success");
    platform = true;
    const managed = await connect("gmail");
    assert.equal(managed.accounts.some((a) => a.appId === "gmail"), true);
    assert.deepEqual(managed.connecting, []);
    platform = false;

    reset("stale");
    await assert.rejects(listTools({ id: "stale-test", name: "Stale server", url: "https://connect.composio.dev/mcp", enabled: true }, originalTimeout(500)), /404/);
    assert.equal(listCalls, 2, "a forgotten MCP session is retried once, never forever");
  } finally {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
    assert.ok(path.resolve(dir).startsWith(path.resolve(process.cwd()) + path.sep) && path.basename(dir).startsWith(".composio-check-"));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("Composio connection lifecycle checks passed");
}
const keepAlive = setInterval(() => {}, 1_000);
void main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
