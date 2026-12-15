/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { handle, normalizeCode, sha256Hex, type CommandRow, type Deps, type DeviceRow, type PairingRow } from "./logic.ts";

const T0 = Date.parse("2026-12-15T12:00:00Z");

function world() {
  const s = {
    now: T0,
    pairings: [] as PairingRow[],
    devices: [] as DeviceRow[],
    commands: [] as CommandRow[],
    snapshot: null as { payload: unknown; published_at: string } | null,
    events: [] as unknown[],
    seq: 0,
  };
  const deps: Deps = {
    now: () => s.now,
    rate: new Map(),
    randomToken: () => `tok-${++s.seq}`,
    pairingByCodeHash: async (h) => s.pairings.find((p) => p.code_hash === h) ?? null,
    pairingById: async (id) => s.pairings.find((p) => p.id === id) ?? null,
    claimPairing: async (id, name, platform) => {
      const p = s.pairings.find((x) => x.id === id && x.state === "pending");
      if (!p) return false;
      p.state = "claimed"; p.device_name = name; p.platform = platform;
      return true;
    },
    deliverToken: async (pairingId, hash) => {
      const p = s.pairings.find((x) => x.id === pairingId && x.state === "approved" && !x.token_delivered);
      const d = p && s.devices.find((x) => x.id === p.device_id && x.token_hash === null);
      if (!p || !d) return null;
      p.token_delivered = true;
      d.token_hash = hash;
      return { device_id: d.id, desktop_id: p.desktop_id };
    },
    deviceByTokenHash: async (h) => s.devices.find((d) => d.token_hash === h) ?? null,
    touchDevice: async (id) => { s.devices.find((d) => d.id === id)!.last_seen_at = new Date(s.now).toISOString(); },
    snapshot: async () => s.snapshot,
    events: async () => s.events,
    commands: async (deviceId, limit) => s.commands.filter((c) => c.device_id === deviceId).slice(-limit).reverse(),
    commandByOp: async (deviceId, opId) => s.commands.find((c) => c.device_id === deviceId && c.op_id === opId) ?? null,
    insertCommand: async (c) => {
      if (s.commands.some((x) => x.device_id === c.device_id && x.op_id === c.op_id)) return null;
      const row: CommandRow = { id: `cmd-${++s.seq}`, state: "pending", created_at: new Date(s.now).toISOString(), ...c };
      s.commands.push(row);
      return row;
    },
    updateDevice: async (id, patch) => { Object.assign(s.devices.find((d) => d.id === id)!, patch); },
    revokeDevice: async (id) => { s.devices.find((d) => d.id === id)!.revoked_at = new Date(s.now).toISOString(); },
  };
  return { s, deps };
}

async function seedPairing(s: ReturnType<typeof world>["s"], code: string, expiresInMs = 5 * 60_000): Promise<PairingRow> {
  const p: PairingRow = {
    id: `00000000-0000-4000-8000-${String(++s.seq).padStart(12, "0")}`, owner: "owner-1", desktop_id: "desk-1", code_hash: await sha256Hex(normalizeCode(code)),
    state: "pending", device_name: null, platform: null, device_id: null, token_delivered: false,
    expires_at: new Date(s.now + expiresInMs).toISOString(),
  };
  s.pairings.push(p);
  return p;
}

async function paired(w: ReturnType<typeof world>) {
  const p = await seedPairing(w.s, "ABCD-EFGH");
  const claim = await handle("pair/claim", { code: "abcd efgh", deviceName: "Pixel", platform: "android" }, null, w.deps);
  assert.equal(claim.status, 200);
  const dev: DeviceRow = { id: "dev-1", owner: "owner-1", desktop_id: "desk-1", token_hash: null, revoked_at: null, last_seen_at: null };
  w.s.devices.push(dev);
  p.state = "approved"; p.device_id = dev.id; // what the desktop's decide RPC does
  const st = await handle("pair/status", { pairingId: p.id }, null, w.deps);
  return { p, dev, token: (st.body as { token: string }).token };
}

async function main() {
  assert.equal(normalizeCode(" abcd-efgh "), "ABCDEFGH");

  // claim
  {
    const w = world();
    const p = await seedPairing(w.s, "ABCD-EFGH");
    const bad = await handle("pair/claim", { code: "ABCDEFGH", deviceName: "x", platform: "windows" }, null, w.deps);
    assert.equal(bad.status, 400);
    const unk = await handle("pair/claim", { code: "ZZZZ", deviceName: "x", platform: "ios" }, null, w.deps);
    assert.deepEqual(unk, { status: 404, body: { error: "unknown" } });
    const ok = await handle("pair/claim", { code: " abcd-efgh ", deviceName: "Pixel", platform: "android" }, null, w.deps);
    assert.deepEqual(ok, { status: 200, body: { pairingId: p.id } });
    assert.equal(p.state, "claimed");
    const again = await handle("pair/claim", { code: "ABCDEFGH", deviceName: "Pixel", platform: "android" }, null, w.deps);
    assert.deepEqual(again, { status: 409, body: { error: "used" } });

    const w2 = world();
    await seedPairing(w2.s, "WXYZ", -1000);
    const late = await handle("pair/claim", { code: "WXYZ", deviceName: "x", platform: "ios" }, null, w2.deps);
    assert.deepEqual(late, { status: 410, body: { error: "expired" } });
  }

  // status: waiting, approved once, hash matches, then used
  {
    const w = world();
    const p = await seedPairing(w.s, "ABCD-EFGH");
    await handle("pair/claim", { code: "ABCDEFGH", deviceName: "Pixel", platform: "android" }, null, w.deps);
    const wait = await handle("pair/status", { pairingId: p.id }, null, w.deps);
    assert.deepEqual(wait, { status: 200, body: { state: "waiting" } });
    w.s.devices.push({ id: "dev-1", owner: "owner-1", desktop_id: "desk-1", token_hash: null, revoked_at: null, last_seen_at: null });
    p.state = "approved"; p.device_id = "dev-1";
    const done = await handle("pair/status", { pairingId: p.id }, null, w.deps);
    assert.equal(done.status, 200);
    const b = done.body as { state: string; token: string; deviceId: string; desktopId: string };
    assert.equal(b.state, "approved");
    assert.equal(b.deviceId, "dev-1");
    assert.equal(b.desktopId, "desk-1");
    assert.equal(w.s.devices[0].token_hash, await sha256Hex(b.token));
    assert.equal(p.token_delivered, true);
    const second = await handle("pair/status", { pairingId: p.id }, null, w.deps);
    assert.deepEqual(second, { status: 409, body: { error: "used" } });
    assert.deepEqual(await handle("pair/status", { pairingId: "nope" }, null, w.deps), { status: 404, body: { error: "unknown" } });
    assert.deepEqual(await handle("pair/status", { pairingId: "11111111-1111-4111-8111-111111111111" }, null, w.deps), { status: 404, body: { error: "unknown" } });
    p.state = "declined"; p.token_delivered = false;
    assert.deepEqual((await handle("pair/status", { pairingId: p.id }, null, w.deps)).body, { state: "declined" });
  }

  // device routes need a token
  {
    const w = world();
    for (const route of ["feed", "command", "device/push", "device/unpair"]) {
      assert.deepEqual(await handle(route, {}, null, w.deps), { status: 401, body: { error: "revoked" } });
      assert.deepEqual(await handle(route, {}, "garbage", w.deps), { status: 401, body: { error: "revoked" } });
    }
    assert.equal((await handle("nope", {}, null, w.deps)).status, 404);
  }

  // revoked
  {
    const w = world();
    const { dev, token } = await paired(w);
    dev.revoked_at = new Date(w.s.now).toISOString();
    assert.deepEqual(await handle("feed", {}, token, w.deps), { status: 401, body: { error: "revoked" } });
    assert.deepEqual((await handle("command", { opId: "a", kind: "agent.pause", target: "b" }, token, w.deps)).status, 401);
  }

  // command idempotency + validation + isolation
  {
    const w = world();
    const { token } = await paired(w);
    const cmd = { opId: "op-1", kind: "task.approve", target: "task-9", expected: { stamp: 1 }, note: "x".repeat(3000) };
    const a = await handle("command", cmd, token, w.deps);
    const b = await handle("command", cmd, token, w.deps);
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, b.body);
    assert.equal(w.s.commands.length, 1);
    assert.equal(w.s.commands[0].note!.length, 2000);
    assert.equal(w.s.commands[0].device_id, "dev-1");
    assert.equal(w.s.commands[0].owner, "owner-1");
    assert.equal((await handle("command", { opId: "o2", kind: "task.delete", target: "t" }, token, w.deps)).status, 400);
    assert.equal((await handle("command", { opId: "o3", kind: "agent.pause", target: "" }, token, w.deps)).status, 400);
    assert.equal((await handle("command", { opId: "", kind: "agent.pause", target: "b" }, token, w.deps)).status, 400);
    const q = await handle("command", { opId: "o4", kind: "question.answer", target: "th/msg", expected: { x: 1 }, note: "yes" }, token, w.deps);
    assert.equal(q.status, 200);
    assert.equal(w.s.commands[1].expected, null); // omitted for non-task kinds
  }

  // feed: expiry, online, last_seen
  {
    const w = world();
    const { token } = await paired(w);
    w.s.commands.push({ id: "old", owner: "owner-1", desktop_id: "desk-1", device_id: "dev-1", op_id: "o", kind: "agent.pause", target: "b", expected: null, note: null,
      state: "pending", result: null, created_at: new Date(w.s.now - 31 * 60_000).toISOString() });
    w.s.commands.push({ id: "other", owner: "owner-1", desktop_id: "desk-1", device_id: "dev-2", op_id: "o", kind: "agent.pause", target: "b", expected: null, note: null,
      state: "pending", result: null, created_at: new Date(w.s.now).toISOString() });
    w.s.snapshot = { payload: { a: 1 }, published_at: new Date(w.s.now - 149_000).toISOString() };
    let f = await handle("feed", {}, token, w.deps);
    let fb = f.body as { snapshot: unknown; online: boolean; publishedAt: string; commands: { id: string; state: string }[] };
    assert.equal(f.status, 200);
    assert.equal(fb.online, true);
    assert.deepEqual(fb.snapshot, { a: 1 });
    assert.deepEqual(fb.commands.map((c) => [c.id, c.state]), [["old", "expired"]]);
    assert.ok(w.s.devices[0].last_seen_at);
    w.s.snapshot.published_at = new Date(w.s.now - 151_000).toISOString();
    f = await handle("feed", {}, token, w.deps);
    fb = f.body as typeof fb;
    assert.equal(fb.online, false);
    w.s.snapshot = null;
    fb = (await handle("feed", {}, token, w.deps)).body as typeof fb;
    assert.equal(fb.online, false);
    assert.equal(fb.snapshot, null);
  }

  // push + unpair
  {
    const w = world();
    const { dev, token } = await paired(w);
    const r = await handle("device/push", { pushToken: "fcm", notify: { needsYou: true, errors: false, routine: true } }, token, w.deps);
    assert.deepEqual(r, { status: 200, body: { ok: true } });
    assert.equal((dev as DeviceRow & { push_token?: string }).push_token, "fcm");
    assert.equal((await handle("device/push", { pushToken: 5 }, token, w.deps)).status, 400);
    assert.equal((await handle("device/push", { pushToken: "x".repeat(4097) }, token, w.deps)).status, 400, "oversized push token");
    assert.deepEqual(await handle("device/unpair", {}, token, w.deps), { status: 200, body: { ok: true } });
    assert.equal((await handle("feed", {}, token, w.deps)).status, 401);
  }

  // rate limit: 61st call in a minute
  {
    const w = world();
    const { token } = await paired(w);
    for (let i = 0; i < 60; i++) assert.equal((await handle("feed", {}, token, w.deps)).status, 200, `call ${i + 1}`);
    assert.equal((await handle("feed", {}, token, w.deps)).status, 429);
    w.s.now += 61_000;
    assert.equal((await handle("feed", {}, token, w.deps)).status, 200);
  }

  console.log("mobile logic checks passed");
}

main().catch((e) => { console.error(e); process.exit(1); });
