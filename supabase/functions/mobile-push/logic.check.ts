/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { handle, pushFor, safeEqual, type DeviceRow, type EventRow, type Push, type PushDeps, type SendResult } from "./logic.ts";
import { makeFcm } from "./fcm.ts";

const dev = (id: string, o: Partial<DeviceRow> = {}): DeviceRow => ({
  id, owner: "o1", desktop_id: "d1", platform: "android", push_token: `tok-${id}`, notify: { needsYou: true, errors: true, routine: false }, revoked_at: null, ...o,
});
const ev = (kind: string, o: Partial<EventRow> = {}): EventRow => ({ owner: "o1", desktop_id: "d1", kind, agent: "Scout", title: "Needs a look", body: "SECRET BODY", ref: "task-9", ...o });

// needs-you: only the owner's live android devices with a token for that desktop
{
  const devices = [
    dev("ok"), dev("rev", { revoked_at: "2026-12-15T00:00:00Z" }), dev("ios", { platform: "ios" }), dev("notok", { push_token: null }),
    dev("other-desk", { desktop_id: "d2" }), dev("other-owner", { owner: "o2" }), dev("off", { notify: { needsYou: false } }),
  ];
  const out = pushFor(ev("needs-you"), devices);
  assert.deepEqual(out.map((p) => p.deviceId), ["ok"]);
  assert.equal(out[0].token, "tok-ok");
  assert.equal(out[0].title, "Scout");
  assert.equal(out[0].body, "Needs a look");
  assert.deepEqual(out[0].data, { ref: "task-9" });
  assert.ok(!JSON.stringify(out).includes("SECRET BODY"), "event body is never sent");
}
// notify null defaults: needs-you and error on, routine off
assert.equal(pushFor(ev("needs-you"), [dev("a", { notify: null })]).length, 1);
assert.equal(pushFor(ev("error"), [dev("a", { notify: null })]).length, 1);
assert.equal(pushFor(ev("routine"), [dev("a", { notify: null })]).length, 0);
// error: honors errors=false
assert.equal(pushFor(ev("error"), [dev("a"), dev("b", { notify: { errors: false } })]).map((p) => p.deviceId).join(), "a");
// routine: only when explicitly true
assert.equal(pushFor(ev("routine"), [dev("a"), dev("b", { notify: { routine: true } })]).map((p) => p.deviceId).join(), "b");
// reply and task: nothing
assert.equal(pushFor(ev("reply"), [dev("a", { notify: { routine: true } })]).length, 0);
assert.equal(pushFor(ev("task"), [dev("a", { notify: { routine: true } })]).length, 0);

assert.ok(safeEqual("abc", "abc"));
assert.ok(!safeEqual("abc", "abd"));
assert.ok(!safeEqual("abc", "abcd"));

function deps(over: Partial<PushDeps> = {}, devices: DeviceRow[] = [dev("a")], results: Record<string, SendResult> = {}) {
  const sent: Push[] = [];
  const cleared: string[] = [];
  const queried: string[] = [];
  const d: PushDeps = {
    expectedSecret: "s3cret", fcmReady: true,
    devices: async (o, dk) => { queried.push(`${o}/${dk}`); return devices; },
    send: async (p) => { sent.push(p); return results[p.deviceId] ?? "ok"; },
    clearPushToken: async (id) => { cleared.push(id); },
    ...over,
  };
  return { d, sent, cleared, queried };
}
const payload = (kind: string) => ({ type: "INSERT", record: ev(kind) });

(async () => {
  // wrong / missing secret -> 401, nothing sent
  { const w = deps(); const r = await handle(payload("needs-you"), "wrong", w.d); assert.equal(r.status, 401); assert.equal(w.sent.length, 0);
    assert.equal((await handle(payload("needs-you"), null, w.d)).status, 401); assert.equal(w.queried.length, 0); }
  // unconfigured -> 503, nothing sent
  { const w = deps({ expectedSecret: null }); assert.equal((await handle(payload("needs-you"), "x", w.d)).status, 503); assert.equal(w.sent.length, 0); }
  { const w = deps({ fcmReady: false }); assert.equal((await handle(payload("needs-you"), "s3cret", w.d)).status, 503); assert.equal(w.sent.length, 0); }
  // good secret sends, scoped by owner and desktop
  { const w = deps(); const r = await handle(payload("needs-you"), "s3cret", w.d); assert.equal(r.status, 200); assert.equal(w.sent.length, 1); assert.deepEqual(w.queried, ["o1/d1"]); }
  // reply sends nothing and skips the lookup
  { const w = deps(); const r = await handle(payload("reply"), "s3cret", w.d); assert.equal(r.status, 200); assert.equal(w.sent.length, 0); assert.equal(w.queried.length, 0); }
  // bad payload -> 400
  { const w = deps(); assert.equal((await handle({}, "s3cret", w.d)).status, 400); }
  // UNREGISTERED clears that device's token only
  { const w = deps({}, [dev("a"), dev("b")], { a: "unregistered" }); await handle(payload("needs-you"), "s3cret", w.d); assert.deepEqual(w.cleared, ["a"]); assert.equal(w.sent.length, 2); }
  // transient failure keeps the token
  { const w = deps({}, [dev("a")], { a: "failed" }); await handle(payload("needs-you"), "s3cret", w.d); assert.deepEqual(w.cleared, []); }

  // FCM client: JWT exchange, caching, message shape, UNREGISTERED mapping
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const calls: { url: string; init: RequestInit }[] = [];
  let fcmReply: { status: number; body: unknown } = { status: 200, body: {} };
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "at-1", expires_in: 3600 }), { status: 200 });
    return new Response(JSON.stringify(fcmReply.body), { status: fcmReply.status });
  }) as unknown as typeof fetch;
  let clock = 1_000_000_000_000;
  const send = makeFcm({ project_id: "proj-1", client_email: "svc@proj-1.iam.gserviceaccount.com", private_key: privateKey }, fake, () => clock);
  const push: Push = { deviceId: "a", token: "T", title: "Scout", body: "Needs a look", data: { ref: "task-9" } };
  assert.equal(await send(push), "ok");
  assert.equal(await send(push), "ok");
  assert.equal(calls.filter((c) => c.url.includes("oauth2")).length, 1, "access token cached");
  const m = calls.find((c) => c.url.includes("fcm.googleapis.com"))!;
  assert.equal(m.url, "https://fcm.googleapis.com/v1/projects/proj-1/messages:send");
  assert.equal((m.init.headers as Record<string, string>).Authorization, "Bearer at-1");
  const msg = JSON.parse(m.init.body as string).message;
  assert.equal(msg.token, "T"); assert.deepEqual(msg.notification, { title: "Scout", body: "Needs a look" }); assert.deepEqual(msg.data, { ref: "task-9" });
  const assertion = new URLSearchParams(calls[0].init.body as URLSearchParams).get("assertion")!;
  assert.equal(assertion.split(".").length, 3);
  clock += 3_600_000 - 30_000; // inside the 60s refresh margin
  await send(push);
  assert.equal(calls.filter((c) => c.url.includes("oauth2")).length, 2, "token refreshed shortly before expiry");
  fcmReply = { status: 404, body: { error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } } };
  assert.equal(await send(push), "unregistered");
  fcmReply = { status: 400, body: { error: { status: "INVALID_ARGUMENT", message: "The registration token is not a valid FCM registration token" } } };
  assert.equal(await send(push), "unregistered");
  console.error = () => {}; // expected failure logs
  fcmReply = { status: 400, body: { error: { status: "INVALID_ARGUMENT", message: "Invalid JSON payload" } } };
  assert.equal(await send(push), "failed");
  fcmReply = { status: 500, body: {} };
  assert.equal(await send(push), "failed");

  console.log("mobile-push logic check: ok");
})();
