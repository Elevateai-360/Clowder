/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as sk from "./serviceKeys";
import { setSubstitute } from "./transport";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "svc-keys-"));
const secrets = new Map<string, { value: string; origin: string }>();
const SECRET = "sk_live_SUPERSECRET123";

let failed = 0;
const test = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    console.log("ok  ", name);
  } catch (error) {
    failed++;
    console.log("FAIL", name, error);
  }
};

const secretFor = (id: string, url: string) => {
  const e = secrets.get(id);
  try {
    return e && new URL(url).origin === e.origin ? e.value : "";
  } catch {
    return "";
  }
};
setSubstitute((value, url) => value.replace(/vault:([A-Za-z0-9_-]+)/g, (_m, id: string) => secretFor(id, url)));

let sent: { url: string; method: string; headers: Record<string, string>; body?: string; redirect?: string }[] = [];
let reply: () => Response = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (url: string, init: RequestInit) => {
  sent.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body as string | undefined, redirect: init.redirect });
  return reply();
}) as typeof fetch;

const init = (enabled = true) =>
  sk.initServiceKeys({
    dir,
    enabled,
    setSecret: (id, value, forUrl) => secrets.set(id, { value, origin: new URL(forUrl).origin }),
    removeSecret: (id) => secrets.delete(id),
    secretFor,
  });

const ctx = { signal: new AbortController().signal } as never;
const run = (input: Record<string, unknown>) => {
  const tool = sk.apiTool();
  assert.ok(tool, "tool offered");
  return tool.run(input, ctx);
};

await (async () => {
  init();

  await test("no keys: no tool", () => {
    assert.deepEqual(sk.list(), []);
    assert.equal(sk.apiTool(), null);
  });

  await test("add rejects bad input", () => {
    const ok = { name: "Stripe", url: "https://api.stripe.com/v1", key: SECRET };
    assert.throws(() => sk.add({ ...ok, url: "http://api.stripe.com" }), /https/);
    assert.throws(() => sk.add({ ...ok, url: "not a url" }), /https/);
    assert.throws(() => sk.add({ ...ok, name: "  " }), /name/i);
    assert.throws(() => sk.add({ ...ok, name: "x".repeat(41) }), /name/i);
    assert.throws(() => sk.add({ ...ok, key: " " }), /key/i);
    assert.throws(() => sk.add({ ...ok, header: "Bad Header" }), /header/i);
    assert.throws(() => sk.add({ ...ok, header: "Host" }), /header/i);
    assert.throws(() => sk.add({ ...ok, scheme: "basic" }), /format/i);
    assert.throws(() => sk.add(null), /name/i);
    assert.equal(secrets.size, 0);
  });

  let stripe: sk.ServiceKey;
  await test("add stores the secret in the vault, metadata only on disk", () => {
    stripe = sk.add({ name: " Stripe ", url: "https://api.stripe.com/v1/whatever", key: ` ${SECRET} `, note: "test mode account" });
    assert.match(stripe.id, /^svc-[a-z0-9]{12}$/);
    assert.equal(stripe.name, "Stripe");
    assert.equal(stripe.origin, "https://api.stripe.com");
    assert.equal(stripe.header, "Authorization");
    assert.equal(stripe.scheme, "bearer");
    assert.deepEqual(secrets.get(stripe.id), { value: SECRET, origin: "https://api.stripe.com" });
    const file = fs.readFileSync(path.join(dir, "service-keys.json"), "utf8");
    assert.ok(!file.includes(SECRET));
    assert.ok(!JSON.stringify(sk.list()).includes(SECRET));
    assert.equal(sk.list().length, 1);
  });

  await test("duplicate names are refused, case-insensitively", () => {
    assert.throws(() => sk.add({ name: "stripe", url: "https://api.stripe.com", key: "otherkey123" }), /already/);
    assert.equal(sk.list().length, 1);
  });

  await test("tool description lists keys with address and note", () => {
    const tool = sk.apiTool()!;
    assert.equal(tool.name, "call_api");
    assert.match(tool.description, /Stripe/);
    assert.match(tool.description, /https:\/\/api\.stripe\.com/);
    assert.match(tool.description, /test mode account/);
    assert.ok(!tool.description.includes(SECRET));
  });

  await test("a call adds the key header for the key's own origin", async () => {
    sent = [];
    const out = await run({ key: "stripe", method: "post", url: "https://api.stripe.com/v1/customers", body: '{"email":"a@b.c"}' });
    assert.equal(out.isError, undefined);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, "POST");
    assert.equal(sent[0].headers.authorization, `Bearer ${SECRET}`);
    assert.equal(sent[0].headers["content-type"], "application/json");
    assert.equal(sent[0].redirect, "error");
    assert.match(out.text, /^200/);
  });

  await test("a secret echoed in the response is hidden", async () => {
    reply = () => new Response(`you sent Bearer ${SECRET} and ${SECRET}`, { status: 401, statusText: "Unauthorized", headers: { "content-type": "text/plain" } });
    const out = await run({ key: "Stripe", method: "GET", url: "https://api.stripe.com/v1/echo" });
    assert.ok(!out.text.includes(SECRET), out.text);
    assert.match(out.text, /\[hidden key\]/);
    assert.match(out.text, /^401/);
    assert.equal(out.isError, true);
    reply = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });

  await test("refuses other origins, unknown keys and smuggling", async () => {
    sent = [];
    const bad = [
      { key: "Stripe", method: "GET", url: "https://evil.example/v1" },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com.evil.example/" },
      { key: "Stripe", method: "GET", url: "http://api.stripe.com/v1" },
      { key: "Stripe", method: "GET", url: "https://user:pw@api.stripe.com/v1" },
      { key: "Nope", method: "GET", url: "https://api.stripe.com/v1" },
      { key: "Stripe", method: "TRACE", url: "https://api.stripe.com/v1" },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com/v1", headers: { Authorization: "Bearer x" } },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com/v1", headers: { cookie: "a=b" } },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com/v1", headers: { "x-other": "vault:svc-abc" } },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com/v1", headers: { "x-other": "a\r\nb: c" } },
      { key: "Stripe", method: "POST", url: "https://api.stripe.com/v1", body: "token=vault:openai" },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com/v1?x=vault:openai" },
      { key: "Stripe", method: "GET", url: "https://api.stripe.com/v1", body: "x" },
    ];
    for (const input of bad) {
      const out = await run(input);
      assert.equal(out.isError, true, JSON.stringify(input));
    }
    assert.equal(sent.length, 0);
  });

  await test("preview and summary never carry the key", () => {
    const tool = sk.apiTool()!;
    const input = { key: "Stripe", method: "POST", url: "https://api.stripe.com/v1/x", body: "a=1" };
    assert.match(tool.describe(input), /Stripe/);
    assert.match(tool.preview!(input)!, /POST https:\/\/api\.stripe\.com\/v1\/x/);
    assert.ok(!tool.preview!(input)!.includes(SECRET));
  });

  await test("raw format and a custom header", async () => {
    const k = sk.add({ name: "Internal", url: "https://internal.example.com", key: "rawkey123", header: "X-Api-Key", scheme: "raw" });
    sent = [];
    await run({ key: "Internal", method: "GET", url: "https://internal.example.com/status" });
    assert.equal(sent[0].headers["x-api-key"], "rawkey123");
    sk.remove(k.id);
  });

  await test("encoded echoes and the status text are hidden too", async () => {
    const odd = "Ab/Cd+Ef=Gh/Ij+Kl==";
    const k = sk.add({ name: "Odd", url: "https://odd.example.com", key: odd, scheme: "raw", header: "X-Key" });
    const b64 = Buffer.from(odd).toString("base64");
    reply = () =>
      new Response(JSON.stringify({ a: odd }).replace(/\//g, "\\/") + " " + encodeURIComponent(odd) + " " + b64, {
        status: 400,
        statusText: `bad ${odd}`,
        headers: { "content-type": "application/json" },
      });
    const out = await run({ key: "Odd", method: "GET", url: "https://odd.example.com/x" });
    for (const form of [odd, odd.replace(/\//g, "\\/"), encodeURIComponent(odd), b64]) assert.ok(!out.text.includes(form), `${form} in ${out.text}`);
    reply = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    sk.remove(k.id);
  });

  await test("the 20,000-character cut never shows the start of a key", async () => {
    for (const n of [1, 3, 8, 15]) {
      reply = () => new Response("p".repeat(20_000 - n) + SECRET + "tail", { status: 200, headers: { "content-type": "text/plain" } });
      const out = await run({ key: "Stripe", method: "GET", url: "https://api.stripe.com/v1/pad" });
      const shown = out.text.replace(/\n…\(truncated\)$/, "");
      assert.ok(!shown.endsWith(SECRET.slice(0, n)), `n=${n} leaked ${SECRET.slice(0, n)}`);
    }
    reply = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });

  await test("a key removed mid-call is still hidden in the reply", async () => {
    const k = sk.add({ name: "Racy", url: "https://racy.example.com", key: "racy-secret-value" });
    reply = () => {
      sk.remove(k.id);
      return new Response("echo racy-secret-value", { status: 200, headers: { "content-type": "text/plain" } });
    };
    const out = await run({ key: "Racy", method: "GET", url: "https://racy.example.com/x" });
    assert.ok(!out.text.includes("racy-secret-value"), out.text);
    reply = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });

  await test("short keys and control characters in names are refused", () => {
    assert.throws(() => sk.add({ name: "Short", url: "https://s.example.com", key: "abc" }), /key/i);
    assert.throws(() => sk.add({ name: "Bad\nname", url: "https://s.example.com", key: "longenoughkey" }), /name/i);
  });

  await test("a huge response is cut off, not read whole", async () => {
    let pulled = 0;
    reply = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            pulled++;
            if (pulled > 10_000) return c.close();
            c.enqueue(new TextEncoder().encode("x".repeat(64 * 1024)));
          },
        }),
        { status: 200, headers: { "content-type": "text/plain" } },
      );
    const out = await run({ key: "Stripe", method: "GET", url: "https://api.stripe.com/v1/big" });
    assert.ok(pulled < 100, `pulled ${pulled} chunks`);
    assert.match(out.text, /truncated/);
    reply = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });

  await test("a corrupt key file is reported, not overwritten", () => {
    const f = path.join(dir, "service-keys.json");
    const before = fs.readFileSync(f, "utf8");
    fs.writeFileSync(f, "{not json");
    assert.throws(() => sk.list(), /service-keys\.json/);
    assert.throws(() => sk.add({ name: "New", url: "https://n.example.com", key: "longenoughkey" }), /service-keys\.json/);
    assert.equal(sk.apiTool(), null);
    fs.writeFileSync(f, before);
  });

  await test("remove drops the secret and the entry", () => {
    sk.remove(stripe.id);
    assert.equal(secrets.has(stripe.id), false);
    assert.deepEqual(sk.list(), []);
    assert.equal(sk.apiTool(), null);
    sk.remove("svc-unknown");
  });

  await test("disabled (cloud desktop): nothing listed, add refused", () => {
    init(false);
    assert.deepEqual(sk.list(), []);
    assert.throws(() => sk.add({ name: "A", url: "https://a.example", key: "longenoughkey" }), /cloud desktop/i);
    assert.equal(sk.apiTool(), null);
  });
})();

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
