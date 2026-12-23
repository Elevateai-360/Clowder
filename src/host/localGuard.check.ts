// Run: bash .superpowers/all.sh localGuard
// Every local HTTP server: a bad Host, a cross-site browser request and a wrong token are refused; a sign-in callback
// refuses a bad state and a second use. The Bot API is checked end to end on a real port.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { bearerToken, callbackGate, crossSite, hostAllowed, loopbackHost, sameToken, serveCallback, tailnetName, type CallbackReply } from "./localGuard";
import { bridgeRequest } from "./mcpBridge";
import { initBotApi, newHook, newKey, setEnabled, stopBotApi } from "./botapi";

function request(port: number, opts: { path: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: opts.path, method: opts.method ?? "POST", headers: { host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

async function main() {
  // the helpers
  assert.ok(loopbackHost("127.0.0.1:4747", 4747));
  assert.ok(loopbackHost("localhost:4747"));
  assert.ok(loopbackHost("[::1]:4747", 4747));
  assert.ok(!loopbackHost("127.0.0.1:4748", 4747), "another port");
  for (const bad of ["evil.com", "evil.com:4747", "127.0.0.1.evil.com:4747", "127.0.0.1@evil.com", "", undefined, "localhost.evil.com"]) assert.ok(!loopbackHost(bad), String(bad));
  assert.ok(hostAllowed("home-pc.tail1234.ts.net:8443", { also: tailnetName }));
  assert.ok(!hostAllowed("evil.com", { also: tailnetName }));
  assert.ok(!hostAllowed("ts.net.evil.com", { also: tailnetName }));
  assert.ok(crossSite({ origin: "https://evil.com" }));
  assert.ok(crossSite({ origin: "null" }));
  assert.ok(crossSite({ "sec-fetch-site": "cross-site" }));
  assert.ok(crossSite({ "sec-fetch-site": "same-site" }));
  assert.ok(!crossSite({}));
  assert.ok(!crossSite({ "sec-fetch-site": "none" }));
  assert.ok(!crossSite({ origin: "http://127.0.0.1:1" }, ["http://127.0.0.1:1"]), "its own origin");
  assert.ok(sameToken("abc", "abc"));
  assert.ok(!sameToken("abd", "abc"));
  assert.ok(!sameToken("abcd", "abc"));
  assert.ok(!sameToken("", ""), "an empty token never matches");
  assert.equal(bearerToken({ authorization: "Bearer t-1" }), "t-1");
  assert.equal(bearerToken({ authorization: "bearer  t-1 " }), "t-1");
  assert.equal(bearerToken({}), "");

  // the MCP bridge: only the bridge script on our loopback port
  assert.ok(bridgeRequest({ host: "127.0.0.1:5555" }, 5555));
  assert.ok(!bridgeRequest({ host: "localhost:5555" }, 5555), "the bridge always uses 127.0.0.1");
  assert.ok(!bridgeRequest({ host: "evil.com:5555" }, 5555), "bad host");
  assert.ok(!bridgeRequest({ host: "127.0.0.1:5555", origin: "https://evil.com" }, 5555), "cross-site origin");
  assert.ok(!bridgeRequest({ host: "127.0.0.1:5555", "sec-fetch-site": "cross-site" }, 5555), "cross-site fetch");

  // a sign-in callback: bad host, a page's fetch, a bad state, then one use only
  const gate = callbackGate(1455, "state-123");
  const req = (headers: Record<string, string>, method = "GET") => ({ headers, method }) as unknown as http.IncomingMessage;
  const url = (q: string) => new URL("http://127.0.0.1:1455/auth/callback" + q);
  assert.equal(gate(req({ host: "evil.com:1455" }), url("?state=state-123&code=c")).ok, false, "bad host");
  assert.equal(gate(req({ host: "127.0.0.1:1455", "sec-fetch-mode": "no-cors" }), url("?state=state-123&code=c")).ok, false, "an image or fetch from a page");
  assert.equal(gate(req({ host: "127.0.0.1:1455", origin: "https://evil.com" }), url("?state=state-123&code=c")).ok, false, "cross-site origin");
  assert.equal(gate(req({ host: "127.0.0.1:1455" }, "POST"), url("?state=state-123&code=c")).ok, false, "POST");
  const bad = gate(req({ host: "127.0.0.1:1455", "sec-fetch-mode": "navigate" }), url("?state=wrong&code=c"));
  assert.ok(!bad.ok && bad.status === 400, "bad state");
  assert.equal(gate(req({ host: "127.0.0.1:1455", "sec-fetch-mode": "navigate", "sec-fetch-site": "cross-site" }), url("?state=state-123&code=c")).ok, true, "the real redirect (cross-site navigation)");
  const again = gate(req({ host: "127.0.0.1:1455" }), url("?state=state-123&code=c"));
  assert.ok(!again.ok && again.status === 409, "second use");
  // a flow without our own state (Supabase PKCE): still one use only
  const pkce = callbackGate(53682, null);
  assert.equal(pkce(req({ host: "127.0.0.1:53682" }), new URL("http://127.0.0.1:53682/auth/callback?code=c")).ok, true);
  assert.equal(pkce(req({ host: "127.0.0.1:53682" }), new URL("http://127.0.0.1:53682/auth/callback?code=c")).ok, false);

  // the Bot API, on a real port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-botapi-"));
  const asked: string[] = [];
  const hooked: string[] = [];
  initBotApi({ dir, ask: async (_b, t) => (asked.push(t), "hi"), hook: async (_a, p) => (hooked.push(p), true), audit: () => undefined, log: () => undefined });
  const port = 40000 + Math.floor(Math.random() * 20000);
  const status = await setEnabled(true, port);
  assert.ok(status.running, status.error);
  try {
    const key = newKey("b1");
    const { hookId, secret } = newHook("a1");
    const msg = { path: "/v1/bots/b1/messages", body: JSON.stringify({ text: "hello" }) };
    const auth = { authorization: `Bearer ${key}` };

    assert.equal((await request(port, { ...msg, headers: { ...auth, host: "evil.com" } })).status, 403, "bad Host");
    assert.equal((await request(port, { ...msg, headers: { ...auth, host: `localhost.evil.com:${port}` } })).status, 403, "rebinding-style Host");
    assert.equal((await request(port, { ...msg, headers: { ...auth, origin: "https://evil.com" } })).status, 403, "cross-site Origin");
    assert.equal((await request(port, { ...msg, headers: { ...auth, "sec-fetch-site": "cross-site" } })).status, 403, "cross-site fetch");
    assert.equal((await request(port, { ...msg, headers: { authorization: "Bearer clw_wrong" } })).status, 401, "wrong key");
    assert.equal((await request(port, { ...msg, headers: { authorization: `Bearer ${key}x` } })).status, 401, "longer key");
    assert.equal((await request(port, { ...msg, headers: {} })).status, 401, "no key");
    assert.equal(asked.length, 0, "nothing reached the agent");
    const ok = await request(port, { ...msg, headers: auth });
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(asked, ["hello"]);

    // an agent key only counts in the Authorization header, never in the address
    assert.equal((await request(port, { ...msg, path: `/v1/bots/b1/messages?token=${key}` })).status, 401, "agent key in the query string");
    // a webhook secret may also come as ?token= (many senders can only be given an address); a wrong one still fails
    assert.equal((await request(port, { path: `/v1/hooks/${hookId}?token=whs_wrong`, body: "{}" })).status, 401, "wrong secret in the query string");
    assert.equal((await request(port, { path: `/v1/hooks/${hookId}`, body: "{}", headers: { authorization: "Bearer whs_wrong" } })).status, 401, "wrong secret");
    assert.equal(hooked.length, 0);
    assert.equal((await request(port, { path: `/v1/hooks/${hookId}`, body: "{}", headers: { authorization: `Bearer ${secret}` } })).status, 202);
    assert.equal((await request(port, { path: `/v1/hooks/${hookId}?token=${secret}`, body: "[1]" })).status, 202, "secret in the query string");
    assert.deepEqual(hooked, ["{}", "[1]"]);

    // published over Tailscale: its tailnet name is accepted
    assert.equal((await request(port, { path: "/v1/health", method: "GET", headers: { host: "home-pc.tail1234.ts.net:8443" } })).status, 200);
    assert.equal((await request(port, { path: "/v1/health", method: "GET" })).status, 200);
  } finally {
    stopBotApi();
    await new Promise((r) => setTimeout(r, 50));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // the sign-in callback servers (account.ts and chatgpt.ts both use serveCallback), on a real port
  await callbacks();
  console.log("localGuard: ok");
}

/** A sign-in callback server: stray, forged or junk replies never end the attempt; the real one after them still works. */
async function callbacks() {
  const get = (port: number, pathAndQuery: string, headers: Record<string, string> = {}) => request(port, { path: pathAndQuery, method: "GET", headers });
  const run = async (state: string | null, handle: (url: URL) => Promise<CallbackReply>, steps: (port: number) => Promise<void>) => {
    const port = 40000 + Math.floor(Math.random() * 20000);
    const done: (string | undefined)[] = [];
    const server = serveCallback({ port, path: "/auth/callback", state, handle, refused: (why) => `refused: ${why}`, onDone: (m) => done.push(m) });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    try {
      await steps(port);
    } finally {
      server.close();
      server.closeAllConnections();
    }
    return done;
  };

  // account.ts: no state of ours; a reply without a code or with a code that doesn't work keeps the sign-in open
  const exchanged: string[] = [];
  const account = async (url: URL): Promise<CallbackReply> => {
    const code = url.searchParams.get("code");
    if (!code) return { done: false, page: "no code" };
    exchanged.push(code);
    if (code !== "real") return { done: false, page: "bad code" };
    return { done: true, page: "signed in" };
  };
  const accountDone = await run(null, account, async (port) => {
    assert.equal((await get(port, "/auth/callback?error=access_denied")).status, 200, "a stray ?error= gets a page");
    assert.equal((await get(port, "/auth/callback?code=junk")).body, "bad code", "a junk code gets a page");
    assert.equal((await get(port, "/auth/callback?code=x", { host: "evil.com" })).status, 403, "bad host");
    assert.equal((await get(port, "/auth/callback?code=x", { "sec-fetch-mode": "cors" })).status, 403, "a page's fetch");
    const real = await get(port, "/auth/callback?code=real", { "sec-fetch-mode": "navigate", "sec-fetch-site": "cross-site" });
    assert.equal(real.body, "signed in", "the real reply after the junk ones still works");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await get(port, "/auth/callback?code=real")).status, 409, "second use after success");
  });
  assert.deepEqual(exchanged, ["junk", "real"], "only gated replies reach the exchange");
  assert.deepEqual(accountDone, [undefined], "ended once, by the real reply");

  // chatgpt.ts: a bad state is refused without ending the attempt; the reply with the state ends it
  const chatgptDone = await run("st-1", async () => ({ done: true, page: "plan on" }), async (port) => {
    const bad = await get(port, "/auth/callback?state=forged&code=c");
    assert.equal(bad.status, 400, "bad state");
    assert.equal((await get(port, "/auth/callback?code=c")).status, 400, "no state");
    assert.equal((await get(port, "/auth/callback?state=st-1&code=c")).body, "plan on", "the real reply after a forged one");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await get(port, "/auth/callback?state=st-1&code=c")).status, 409, "second use");
  });
  assert.equal(chatgptDone.length, 1);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
