/** Outgoing events: temp folders, a fake vault and fake clock only; the redirect test uses two local servers. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { MAX_QUEUE_BYTES, OutgoingEvents, RETRY_AFTER_MS, checkUrl, realPost, signature, type PostResult } from "./outgoingEvents";
import { NODE_SNIPPET, PY_SNIPPET } from "../lib/webhookSnippets";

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

function harness(dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-outgoing-")), vault = new Map<string, { value: string; origin: string }>()) {
  const clock = { now: 1_800_000_000_000 };
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  let reply: () => PostResult = () => ({ status: 200 });
  let hold: ((url: string) => Promise<PostResult>) | null = null;
  const timers: { at: number; fn: () => void }[] = [];
  const logs: string[] = [];
  const service = new OutgoingEvents({
    dir,
    now: () => clock.now,
    setSecret: (id, value, url) => vault.set(id, { value, origin: new URL(url).origin }),
    removeSecret: (id) => vault.delete(id),
    secretFor: (id, url) => {
      const e = vault.get(id);
      return e && new URL(url).origin === e.origin ? e.value : "";
    },
    log: (l) => logs.push(l),
    post: async (url, headers, body) => {
      sent.push({ url, headers, body });
      return hold ? hold(url) : reply();
    },
    schedule: (fn, ms) => {
      const t = { at: clock.now + ms, fn };
      timers.push(t);
      return () => timers.splice(timers.indexOf(t), 1);
    },
  });
  return { dir, vault, clock, sent, logs, service, setReply: (r: () => PostResult) => (reply = r), setHold: (h: typeof hold) => (hold = h), timers };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

async function main() {
  await test("signature matches a known vector", () => {
    const secret = "whsec_test";
    const body = '{"id":"evt_1","type":"run.finished","at":"2027-01-15T08:00:00.000Z","data":{}}';
    const expected = createHmac("sha256", secret).update(`1800000000.${body}`).digest("hex");
    assert.equal(signature(secret, body, 1800000000), `t=1800000000,v1=${expected}`);
    // a fixed vector, so a change to the scheme can't pass by matching itself
    assert.equal(signature("whsec_known", '{"id":"evt_1"}', 1700000000), "t=1700000000,v1=68a37d422c7a8b96c533eaf81281025cd110ae84fcf96e4f0307b1bad5f2a1cd");
  });

  await test("http to a non-local address is refused; https and localhost are fine", () => {
    assert.throws(() => checkUrl("http://example.com/hook"), /https/);
    assert.throws(() => checkUrl("http://10.0.0.5/hook"), /https/);
    assert.throws(() => checkUrl("ftp://example.com/"), /https/);
    assert.throws(() => checkUrl("https://user:pw@example.com/"));
    assert.equal(checkUrl("https://example.com/hook"), "https://example.com/hook");
    assert.equal(checkUrl("http://localhost:3000/x"), "http://localhost:3000/x");
    assert.equal(checkUrl("http://127.0.0.1:3000/x"), "http://127.0.0.1:3000/x");
    assert.equal(checkUrl("http://[::1]:3000/x"), "http://[::1]:3000/x");
    const h = harness();
    assert.throws(() => h.service.add({ url: "http://example.com/", events: ["run.finished"] }));
  });

  await test("a delivery is signed, has the headers and body, and the secret stays out of logs and the list", async () => {
    const h = harness();
    const { endpoint, secret } = h.service.add({ url: "https://hooks.example.com/in?token=abc", events: ["run.finished"] });
    assert.match(secret, /^whsec_/);
    assert.equal(endpoint.display, "hooks.example.com/in");
    h.service.raise("run.finished", { threadId: "t1", agent: "Brody", ok: true, durationMs: 1200 });
    await settle();
    assert.equal(h.sent.length, 1);
    const [d] = h.sent;
    const body = JSON.parse(d!.body);
    assert.equal(body.type, "run.finished");
    assert.match(body.id, /^evt_/);
    assert.equal(body.at, new Date(h.clock.now).toISOString());
    assert.equal(d!.headers["clowder-event-id"], body.id);
    assert.equal(d!.headers["content-type"], "application/json");
    assert.equal(d!.headers["user-agent"], "Clowder-Webhooks/1");
    const t = Math.floor(h.clock.now / 1000);
    assert.equal(d!.headers["clowder-signature"], signature(secret, d!.body, t));
    h.service.flush();
    const disk = fs.readFileSync(path.join(h.dir, "outgoing-events.json"), "utf8");
    assert.ok(!disk.includes(secret), "secret is not in the events file");
    assert.ok(!JSON.stringify(h.service.list()).includes(secret));
    assert.ok(!JSON.stringify(h.service.list()).includes("token=abc"), "the list shows host and path only");
    assert.ok(!h.logs.join("\n").includes(secret));
    assert.equal(h.service.list()[0]!.log[0]!.status, "delivered");
  });

  await test("result text is excluded unless the endpoint opts in, and only its first line", async () => {
    const h = harness();
    h.service.add({ url: "https://a.example.com/", events: ["run.finished"] });
    h.service.add({ url: "https://b.example.com/", events: ["run.finished"], includeResult: true });
    h.service.raise("run.finished", { threadId: "t", ok: true, result: "First line\nsecret second line" });
    await settle();
    const a = JSON.parse(h.sent.find((s) => s.url.includes("a.example"))!.body);
    const b = JSON.parse(h.sent.find((s) => s.url.includes("b.example"))!.body);
    assert.equal(a.data.result, undefined);
    assert.equal(b.data.result, "First line");
    assert.equal(a.id, b.id, "the same event id for both copies");
  });

  await test("a new endpoint gets no backlog, and only the events it picked", async () => {
    const h = harness();
    h.service.add({ url: "https://first.example.com/", events: ["task.changed"] });
    h.service.raise("task.changed", { key: "CLW-1" });
    await settle();
    h.service.add({ url: "https://late.example.com/", events: ["task.changed"] });
    await settle();
    assert.equal(h.sent.filter((s) => s.url.includes("late")).length, 0);
    h.service.raise("run.finished", { ok: true });
    h.service.raise("not.a.type", {});
    await settle();
    assert.equal(h.sent.length, 1);
  });

  await test("retries follow the schedule, then the delivery is dropped with a log line", async () => {
    const h = harness();
    h.setReply(() => ({ status: 500 }));
    h.service.add({ url: "https://down.example.com/", events: ["automation.failed"] });
    h.service.raise("automation.failed", { automation: "Daily" });
    await settle();
    assert.equal(h.sent.length, 1);
    const start = h.clock.now;
    let elapsed = 0;
    for (const [i, wait] of RETRY_AFTER_MS.entries()) {
      assert.equal(h.service.nextDue(), start + elapsed + wait, `retry ${i + 1} is ${wait / 60000} min later`);
      h.clock.now = start + elapsed + wait - 1;
      await h.service.pump();
      assert.equal(h.sent.length, i + 1, "not before it's due");
      h.clock.now = start + elapsed + wait;
      elapsed += wait;
      await h.service.pump();
      assert.equal(h.sent.length, i + 2);
    }
    assert.equal(h.service.nextDue(), null, "nothing left after the last retry");
    const log = h.service.list()[0]!.log;
    assert.equal(log[0]!.status, "dropped");
    assert.equal(log[0]!.attempts, 8);
    assert.equal(log[0]!.note, "HTTP 500");
    assert.ok(h.logs.some((l) => /dropped automation\.failed for down\.example\.com after 8 tries/.test(l)));
  });

  await test("the queue survives a restart", async () => {
    const vault = new Map<string, { value: string; origin: string }>();
    const h = harness(undefined, vault);
    h.setReply(() => ({ status: 0, error: "ECONNREFUSED" }));
    h.service.add({ url: "https://later.example.com/", events: ["approval.needed"] });
    h.service.raise("approval.needed", { approvalId: "a1" });
    await settle();
    h.service.stop();
    const again = harness(h.dir, vault);
    assert.equal(again.service.list()[0]!.pending, 1);
    assert.equal(again.service.list()[0]!.log[0]!.note, "ECONNREFUSED");
    again.clock.now += RETRY_AFTER_MS[0]!;
    await again.service.pump();
    assert.equal(again.sent.length, 1);
    assert.equal(JSON.parse(again.sent[0]!.body).data.approvalId, "a1");
    assert.equal(again.service.list()[0]!.pending, 0);
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(h.dir, "outgoing-events.json")).mode & 0o777, 0o600);
  });

  await test("an endpoint switched off gets nothing; removing it drops its secret and queue", async () => {
    const h = harness();
    const { endpoint } = h.service.add({ url: "https://x.example.com/", events: ["run.finished"] });
    h.service.update(endpoint.id, { enabled: false });
    h.service.raise("run.finished", { ok: true });
    await settle();
    assert.equal(h.sent.length, 0);
    h.service.remove(endpoint.id);
    assert.equal(h.vault.size, 0);
    assert.equal(h.service.list().length, 0);
  });

  await test("a test event is tried once and logged", async () => {
    const h = harness();
    h.setReply(() => ({ status: 404 }));
    const { endpoint } = h.service.add({ url: "https://t.example.com/", events: ["run.finished"] });
    const line = await h.service.sendTest(endpoint.id);
    assert.equal(line.status, "failed");
    assert.equal(h.service.nextDue(), null);
    assert.equal(JSON.parse(h.sent[0]!.body).type, "test");
  });

  await test("no redirect is followed", async () => {
    let followed = 0;
    const target = http.createServer((_q, r) => {
      followed++;
      r.end("ok");
    });
    await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
    const redirect = http.createServer((_q, r) => {
      r.writeHead(302, { location: `http://127.0.0.1:${(target.address() as AddressInfo).port}/` });
      r.end();
    });
    await new Promise<void>((r) => redirect.listen(0, "127.0.0.1", r));
    try {
      const r = await realPost(`http://127.0.0.1:${(redirect.address() as AddressInfo).port}/`, { "content-type": "application/json" }, "{}");
      assert.equal(r.status, 302);
      assert.equal(followed, 0);
    } finally {
      target.close();
      redirect.close();
    }
  });

  await test("a body over 64 KB loses its free text rather than the event", async () => {
    const h = harness();
    h.service.add({ url: "https://big.example.com/", events: ["task.changed"] });
    h.service.raise("task.changed", { key: "CLW-2", title: "x".repeat(70_000) });
    await settle();
    const body = JSON.parse(h.sent[0]!.body);
    assert.equal(body.data.key, "CLW-2");
    assert.equal(body.data.truncated, true);
    assert.ok(h.sent[0]!.body.length < 64 * 1024);
  });

  await test("a slow endpoint doesn't hold up the others (one delivery in flight per endpoint)", async () => {
    const h = harness();
    let release: (r: PostResult) => void = () => undefined;
    h.setHold((url) => (url.includes("slow") ? new Promise<PostResult>((r) => (release = r)) : Promise.resolve({ status: 200 })));
    h.service.add({ url: "https://slow.example.com/", events: ["run.finished"] });
    h.service.add({ url: "https://fast.example.com/", events: ["run.finished"] });
    h.service.raise("run.finished", { ok: true });
    h.service.raise("run.finished", { ok: true });
    await settle();
    assert.equal(h.sent.filter((s) => s.url.includes("fast")).length, 2, "the fast one got both");
    assert.equal(h.sent.filter((s) => s.url.includes("slow")).length, 1, "the slow one has one on the way, not two");
    release({ status: 200 });
    await settle();
    assert.equal(h.sent.filter((s) => s.url.includes("slow")).length, 2);
  });

  await test("no 0 ms re-arm loop while an endpoint's delivery is in flight", async () => {
    const h = harness();
    let release: (r: PostResult) => void = () => undefined;
    h.setHold(() => new Promise<PostResult>((r) => (release = r)));
    h.service.add({ url: "https://slow.example.com/", events: ["run.finished"] });
    h.service.raise("run.finished", { ok: true });
    await settle();
    h.service.raise("run.finished", { ok: true });
    await settle();
    await h.service.pump();
    await h.service.pump();
    assert.equal(h.sent.length, 1, "one in flight");
    assert.ok(!h.timers.some((t) => t.at <= h.clock.now), "no timer armed for now while the endpoint is busy");
    release({ status: 200 });
    await settle();
    // once free, it takes the second one itself
    assert.equal(h.sent.length, 2);
    release({ status: 200 });
    await settle();
    assert.equal(h.service.nextDue(), null);
  });

  await test("a request that throws before it exists is a failed delivery, not a crash", async () => {
    const r = await realPost("http://127.0.0.1:9/", { "x-bad": "line\nbreak" }, "{}", 300);
    assert.equal(r.status, 0);
    assert.equal(r.error, "request refused");
  });

  await test("a delivery has a hard total time limit, even when the server trickles", async () => {
    const sockets: net.Socket[] = [];
    const trickle = net.createServer((sock) => {
      sockets.push(sock);
      // a valid reply that never finishes its headers: data keeps coming, so an idle timeout never fires
      sock.write("HTTP/1.1 200 OK\r\nX-Slow: ");
      const t = setInterval(() => sock.write("a"), 50);
      sock.on("close", () => clearInterval(t));
      sock.on("error", () => clearInterval(t));
    });
    await new Promise<void>((r) => trickle.listen(0, "127.0.0.1", r));
    const started = Date.now();
    try {
      const r = await realPost(`http://127.0.0.1:${(trickle.address() as AddressInfo).port}/`, {}, "{}", 400);
      assert.equal(r.status, 0);
      assert.equal(r.error, "timed out");
      assert.ok(Date.now() - started < 2000, "gave up near the limit, not when the trickle stopped");
    } finally {
      for (const s of sockets) s.destroy();
      trickle.close();
    }
  });

  await test("the queue stays under 8 MB (oldest dropped and logged), and writes are batched", async () => {
    const h = harness();
    h.setReply(() => ({ status: 500 }));
    h.service.add({ url: "https://full.example.com/", events: ["task.changed"] });
    const before = fs.readFileSync(path.join(h.dir, "outgoing-events.json"), "utf8");
    for (let i = 0; i < 150; i++) h.service.raise("task.changed", { key: `CLW-${i}`, from: "x".repeat(60_000) });
    assert.equal(fs.readFileSync(path.join(h.dir, "outgoing-events.json"), "utf8"), before, "not written per event");
    assert.ok(h.service.list()[0]!.log.some((l) => l.status === "dropped" && l.note === "queue full"), "the dropped ones are in the delivery log");
    await settle();
    h.service.flush();
    const saved = JSON.parse(fs.readFileSync(path.join(h.dir, "outgoing-events.json"), "utf8")) as { queue: { body: string }[] };
    const bytes = saved.queue.reduce((n, q) => n + Buffer.byteLength(q.body), 0);
    assert.ok(bytes <= MAX_QUEUE_BYTES, `${bytes} bytes queued`);
    assert.ok(saved.queue.length < 150);
  });

  await test("the verification snippets accept a real signature and reject a missing v1", async () => {
    const secret = "whsec_snippet";
    const body = '{"id":"evt_1","type":"test","at":"2027-01-01T00:00:00.000Z","data":{}}';
    const header = signature(secret, body, Math.floor(Date.now() / 1000));
    const src = NODE_SNIPPET.replace('import crypto from "node:crypto";', "").concat("\nreturn verify;");
    const verify = new Function("crypto", "Buffer", src)(await import("node:crypto"), Buffer) as (b: string, h: string, s: string) => boolean;
    assert.equal(verify(body, header, secret), true);
    assert.equal(verify(body + " ", header, secret), false);
    assert.equal(verify(body, header.split(",")[0]!, secret), false, "no v1: false, not a crash");
    assert.equal(verify(body, "", secret), false);
    const py = spawnSync("python", ["-I", "-c", `${PY_SNIPPET}\nimport sys\nprint(verify(sys.argv[1].encode(), sys.argv[2], sys.argv[3]), verify(b"x", "t=1", "s"))`, body, header, secret], { encoding: "utf8" });
    if (py.status === 0) assert.equal(py.stdout.trim(), "True False");
    else console.log("     (python not found: Python snippet not run)");
  });

  if (failed) {
    console.log(`${failed} failed`);
    process.exit(1);
  }
  console.log("all passed");
}

void main();
