/** Run: npx esbuild src/host/mobileRelay.check.ts --bundle --platform=node --format=cjs --outfile=.tmp/check.cjs && node .tmp/check.cjs. Not part of the app bundle. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRelay, PAIR_ALPHABET, type RelayClient, type RelayTimers } from "./mobileRelay";
import type { MobileCommand, MobileSnapshot } from "../lib/mobileTypes";

/* ------------------------------------------------------------ fake clock */

function fakeClock() {
  let now = 1_000_000;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: RelayTimers = {
    setTimeout: (fn, ms) => {
      const id = ++seq;
      due.set(id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout: (id) => {
      due.delete(id as number);
    },
  };
  const tick = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  /** move time forward, firing timers in order and letting promises settle between them */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await tick();
      const next = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      due.delete(next[0]);
      now = next[1].at;
      next[1].fn();
    }
    now = end;
    await tick();
  };
  return { timers, now: () => now, advance, tick, pending: () => due.size };
}

/* ------------------------------------------------------- fake supabase */

type Row = Record<string, unknown>;
interface FakeChannel {
  name: string;
  handlers: { filter: Record<string, string>; fn: (p: { new: Row }) => void }[];
  status?: (s: string) => void;
  removed: boolean;
}

function fakeSupabase(opts: { pending?: Row[]; rpcError?: string; now?: () => number; noDevices?: boolean } = {}) {
  const devices: Row[] = opts.noDevices ? [] : [{ id: "d1", name: "Pixel", platform: "android", created_at: "2026-12-01T00:00:00Z", last_seen_at: null }];
  const rpcs: { fn: string; args: Record<string, unknown>; at: number; ok: boolean }[] = [];
  /** fn name → how many upcoming calls fail */
  const fail: Record<string, number> = {};
  const channels: FakeChannel[] = [];
  const selects: Record<string, unknown>[] = [];
  const client: RelayClient = {
    rpc: async (fn, args) => {
      const failing = !!opts.rpcError || (fail[fn] ?? 0) > 0;
      if (fail[fn]) fail[fn]--;
      rpcs.push({ fn, args, at: opts.now?.() ?? 0, ok: !failing });
      if (failing) return { data: null, error: { message: opts.rpcError ?? "relay refused" } };
      if (fn === "mobile_pair_start") return { data: { id: "pair-1", expires_at: "2026-12-15T10:05:00.000Z" }, error: null };
      if (fn === "mobile_devices_list")
        return { data: [...devices], error: null };
      if (fn === "mobile_device_revoke") devices.splice(0, devices.length, ...devices.filter((d) => d.id !== args.id));
      return { data: null, error: null };
    },
    from: (table) => {
      const filters: Record<string, unknown> = { table };
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          filters[col] = val;
          return q;
        },
        then: (ok: (v: { data: Row[]; error: null }) => unknown, bad?: (e: unknown) => unknown) => {
          selects.push(filters);
          const rows = (opts.pending ?? []).filter((r) => r.desktop_id === filters.desktop_id && r.state === filters.state);
          return Promise.resolve({ data: rows, error: null }).then(ok, bad);
        },
      };
      return q as never;
    },
    channel: (name) => {
      const ch: FakeChannel = { name, handlers: [], removed: false };
      channels.push(ch);
      const api = {
        on: (_type: string, filter: Record<string, string>, fn: (p: { new: Row }) => void) => {
          ch.handlers.push({ filter, fn });
          return api;
        },
        subscribe: (cb?: (s: string) => void) => {
          ch.status = cb;
          return api;
        },
        __fake: ch,
      };
      return api as never;
    },
    removeChannel: async (c) => {
      (c as unknown as { __fake: FakeChannel }).__fake.removed = true;
      return "ok";
    },
  };
  /** send a realtime change to every live channel subscribed to that table and event */
  const emit = (table: string, event: string, row: Row) => {
    for (const ch of channels) {
      if (ch.removed) continue;
      for (const h of ch.handlers) if (h.filter.table === table && h.filter.event === event) h.fn({ new: row });
    }
  };
  return { client, devices, rpcs, channels, selects, emit, fail, of: (fn: string) => rpcs.filter((r) => r.fn === fn) };
}

const DESKTOP = "desk-1";
const cmdRow = (id: string, extra: Row = {}): Row => ({
  id,
  desktop_id: DESKTOP,
  device_id: "d1",
  kind: "task.approve",
  target: "t1",
  expected: { status: "in_review" },
  note: null,
  state: "pending",
  created_at: "2026-12-15T10:00:00.000Z",
  ...extra,
});
const snap = (n: number) => ({ v: 1, desktop: { name: `pc${n}`, version: "1" }, agents: [], needs: [], tasks: { counts: {}, items: [] }, automations: [] }) as unknown as MobileSnapshot;

async function setup(o: { noDevices?: boolean; signedIn?: boolean; pending?: Row[]; rpcError?: string; pageReady?: boolean } = {}) {
  const clock = fakeClock();
  const sb = fakeSupabase({ noDevices: o.noDevices, pending: o.pending, rpcError: o.rpcError, now: clock.now });
  const state = { signedIn: o.signedIn ?? true, user: "u1" };
  const commands: MobileCommand[] = [];
  const pairings: unknown[] = [];
  const logs: string[] = [];
  const relay = createRelay({
    client: () => (state.signedIn ? sb.client : null),
    userId: () => (state.signedIn ? state.user : null),
    desktopId: () => DESKTOP,
    relayUrl: () => "https://abc.supabase.co",
    sendCommand: (c) => commands.push(c),
    sendPairing: (p) => pairings.push(p),
    log: (l) => logs.push(l),
    timers: clock.timers,
    now: clock.now,
  });
  if (o.pageReady !== false) relay.pageReady();
  relay.refresh();
  await clock.tick();
  return { clock, sb, state, relay, commands, pairings, logs };
}

const tests: [string, () => Promise<void>][] = [];
const test = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);

test("pairStart while signed out → signed-out", async () => {
  const t = await setup({ signedIn: false });
  assert.deepEqual(await t.relay.pairStart(), { ok: false, reason: "signed-out" });
  assert.equal(t.sb.rpcs.length, 0);
  assert.equal(t.sb.channels.length, 0, "no listeners while signed out");
  t.relay.publish(snap(1), []);
  await t.clock.advance(120_000);
  assert.equal(t.sb.of("mobile_publish").length, 0, "nothing published while signed out");
  assert.equal(t.clock.pending(), 0, "no timers left while signed out");
});

test("pairStart: code alphabet, qr, hash never the code", async () => {
  for (let i = 0; i < 20; i++) {
    const t = await setup();
    const r = await t.relay.pairStart();
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.match(r.code, new RegExp(`^[${PAIR_ALPHABET}]{8}$`));
    assert.equal(PAIR_ALPHABET, "ABCDEFGHJKMNPQRSTUVWXYZ23456789");
    assert.equal(r.qr, `clowder://pair?code=${r.code}&relay=${encodeURIComponent("https://abc.supabase.co")}`);
    assert.ok(r.qr.startsWith("clowder://pair?code=") && r.qr.includes("relay="));
    assert.equal(r.expiresAt, Date.parse("2026-12-15T10:05:00.000Z"));
    const call = t.sb.of("mobile_pair_start")[0];
    assert.deepEqual(call.args, { desktop_id: DESKTOP, code_hash: createHash("sha256").update(r.code).digest("hex") });
    assert.ok(!JSON.stringify(t.sb.rpcs).includes(r.code), "the code itself never reaches the server");
    assert.ok(!t.logs.join("\n").includes(r.code), "the code is never logged");
  }
});

test("pairing realtime forwards the row for the current pairing only", async () => {
  const t = await setup();
  await t.relay.pairStart();
  t.sb.emit("mobile_pairings", "UPDATE", { id: "other", state: "claimed" });
  t.sb.emit("mobile_pairings", "UPDATE", { id: "pair-1", state: "claimed", device_name: "Pixel 9", platform: "android", code_hash: "x" });
  assert.deepEqual(t.pairings, [{ id: "pair-1", state: "claimed", deviceName: "Pixel 9", platform: "android" }]);
  const ch = t.sb.channels.find((c) => c.handlers.some((h) => h.filter.table === "mobile_pairings"))!;
  assert.equal(ch.handlers[0].filter.filter, "id=eq.pair-1");
});

test("pairDecide, devices, unpair call their RPCs", async () => {
  const t = await setup();
  await t.relay.pairDecide("pair-1", true);
  assert.deepEqual(t.sb.of("mobile_pair_decide")[0].args, { id: "pair-1", approve: true });
  assert.deepEqual(await t.relay.devices(), [{ id: "d1", name: "Pixel", platform: "android", createdAt: "2026-12-01T00:00:00Z", lastSeenAt: null }]);
  assert.deepEqual(t.sb.of("mobile_devices_list")[0].args, { desktop_id: DESKTOP });
  await t.relay.unpair("d1");
  assert.deepEqual(t.sb.of("mobile_device_revoke")[0].args, { id: "d1" });
  const e = await setup({ rpcError: "This pairing is no longer waiting." });
  await assert.rejects(e.relay.pairDecide("p", false), /no longer waiting/);
});

test("ten publishes in 1 s → one mobile_publish after 5 s, events accumulated", async () => {
  const t = await setup();
  for (let i = 0; i < 10; i++) {
    t.relay.publish(snap(i), [{ kind: "reply", agent: "A", title: `e${i}`, body: "", ref: "agent:a", at: i }]);
    await t.clock.advance(100);
  }
  assert.equal(t.sb.of("mobile_publish").length, 0, "nothing before 5 s");
  await t.clock.advance(4000);
  const sent = t.sb.of("mobile_publish");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].args.desktop_id, DESKTOP);
  assert.deepEqual(sent[0].args.payload, snap(9), "the latest snapshot");
  assert.equal((sent[0].args.events as unknown[]).length, 10, "every event, once");
  await t.clock.advance(4000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
});

const ev = (title: string, at = Date.parse("2026-12-15T10:00:00.000Z")) => ({ kind: "reply" as const, agent: "A", title, body: "b", ref: "agent:a", at });
const sentTitles = (t: Awaited<ReturnType<typeof setup>>) =>
  t.sb.of("mobile_publish").filter((r) => r.ok).flatMap((r) => (r.args.events as { title: string }[]).map((e) => e.title));

test("mobile_publish args: exact shape, event times as ISO 8601", async () => {
  const t = await setup();
  t.relay.publish(snap(1), [ev("e1")]);
  await t.clock.advance(5000);
  assert.deepEqual(t.sb.of("mobile_publish")[0].args, {
    desktop_id: DESKTOP,
    payload: snap(1),
    events: [{ kind: "reply", agent: "A", title: "e1", body: "b", ref: "agent:a", at: "2026-12-15T10:00:00.000Z" }],
  });
});

test("publish fails once, then succeeds → its events are sent once", async () => {
  const t = await setup();
  t.sb.fail.mobile_publish = 1;
  t.relay.publish(snap(1), [ev("e1")]);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 2, "retried on its own 5 s later");
  assert.deepEqual(sentTitles(t), ["e1"]);
  t.relay.publish(snap(2), [ev("e2")]);
  await t.clock.advance(5000);
  assert.deepEqual(sentTitles(t), ["e1", "e2"], "never sent twice");
  assert.ok(!t.logs.join("\n").includes("e1"));
});

test("publish fails twice → those events are dropped, the next publish carries only new ones", async () => {
  const t = await setup();
  t.sb.fail.mobile_publish = 2;
  t.relay.publish(snap(1), [ev("e1")]);
  await t.clock.advance(5000);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 2);
  assert.ok(t.logs.some((l) => l.includes("dropped 1 event")), "only the count is logged");
  t.relay.publish(snap(2), [ev("e2")]);
  await t.clock.advance(5000);
  const last = t.sb.of("mobile_publish").at(-1)!;
  assert.ok(last.ok);
  assert.deepEqual(last.args.payload, snap(2));
  assert.deepEqual(sentTitles(t), ["e2"]);
});

test("finish fails twice then succeeds → attempts at 0, 5 s, 20 s, then the republish", async () => {
  const t = await setup();
  t.relay.publish(snap(1), []);
  await t.clock.advance(5000);
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c4"));
  t.sb.fail.mobile_command_finish = 2;
  const t0 = t.clock.now();
  t.relay.finish("c4", { state: "done", result: "Approved" });
  t.relay.publish(snap(2), []);
  await t.clock.tick();
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_command_finish").length, 2);
  await t.clock.advance(15_000);
  const fin = t.sb.of("mobile_command_finish");
  assert.deepEqual(
    fin.map((r) => [r.at - t0, r.ok]),
    [
      [0, false],
      [5000, false],
      [20_000, true],
    ],
  );
  assert.ok(fin.every((r) => JSON.stringify(r.args) === JSON.stringify({ id: "c4", state: "done", result: "Approved" })));
  const last = t.sb.rpcs.at(-1)!;
  assert.equal(last.fn, "mobile_publish", "republished once the result landed");
  assert.equal(last.at - t0, 20_000);
  assert.deepEqual(last.args.payload, snap(2));
  await t.clock.advance(120_000);
  assert.equal(t.sb.of("mobile_command_finish").length, 3, "no more attempts after success");
});

test("finish retries stop 30 min after created_at, and on stop", async () => {
  const t = await setup();
  const created = new Date(t.clock.now() - 30 * 60_000 + 3000).toISOString();
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c8", { created_at: created }));
  t.sb.fail.mobile_command_finish = 99;
  t.relay.finish("c8", { state: "done", result: "Approved" });
  await t.clock.advance(300_000);
  assert.equal(t.sb.of("mobile_command_finish").length, 1, "the next wait would pass the 30 min mark");

  const u = await setup();
  u.sb.emit("mobile_commands", "INSERT", cmdRow("c9"));
  u.sb.fail.mobile_command_finish = 99;
  u.relay.finish("c9", { state: "done", result: "Approved" });
  await u.clock.tick();
  u.relay.stop();
  assert.equal(u.clock.pending(), 0, "retry timer cleared");
  await u.clock.advance(300_000);
  assert.equal(u.sb.of("mobile_command_finish").length, 1);
});

test("heartbeat at 60 s with the last snapshot and no events", async () => {
  const t = await setup();
  t.relay.publish(snap(1), [{ kind: "reply", agent: "A", title: "x", body: "", ref: "agent:a", at: 1 }]);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
  await t.clock.advance(59_000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
  await t.clock.advance(1000);
  const sent = t.sb.of("mobile_publish");
  assert.equal(sent.length, 2, "heartbeat fired");
  assert.deepEqual(sent[1].args.payload, snap(1));
  assert.deepEqual(sent[1].args.events, []);
  await t.clock.advance(60_000);
  assert.equal(t.sb.of("mobile_publish").length, 3, "and again");
});

test("startup scan: pending commands for this desktop reach onCommand once each", async () => {
  const t = await setup({ pending: [cmdRow("c1"), cmdRow("c2", { kind: "agent.pause", target: "b1", expected: null }), cmdRow("x", { desktop_id: "other" })] });
  await t.clock.tick();
  // realtime connects and the scan runs again: still once each
  for (const ch of t.sb.channels) ch.status?.("SUBSCRIBED");
  await t.clock.tick();
  assert.deepEqual(t.sb.selects[0], { table: "mobile_commands", desktop_id: DESKTOP, state: "pending" });
  assert.deepEqual(
    t.commands.map((c) => c.id),
    ["c1", "c2"],
  );
  assert.deepEqual(t.commands[0], { id: "c1", kind: "task.approve", target: "t1", expected: { status: "in_review" }, createdAt: Date.parse("2026-12-15T10:00:00.000Z") });
  assert.equal(t.commands[1].expected, undefined);
  assert.equal(t.commands[1].note, undefined);
});

test("realtime: a command delivered twice reaches onCommand once; other desktops ignored", async () => {
  const t = await setup();
  await t.clock.tick();
  const ch = t.sb.channels.find((c) => c.handlers.some((h) => h.filter.table === "mobile_commands"))!;
  assert.equal(ch.handlers[0].filter.event, "INSERT");
  assert.equal(ch.handlers[0].filter.filter, `desktop_id=eq.${DESKTOP}`);
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c9"));
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c9"));
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c10", { desktop_id: "other" }));
  assert.deepEqual(
    t.commands.map((c) => c.id),
    ["c9"],
  );
});

test("non-finite created_at → finished as expired, never delivered", async () => {
  const t = await setup();
  await t.clock.tick();
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c3", { created_at: "garbage" }));
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c3", { created_at: "garbage" }));
  await t.clock.tick();
  assert.equal(t.commands.length, 0);
  const fin = t.sb.of("mobile_command_finish");
  assert.equal(fin.length, 1);
  assert.deepEqual(fin[0].args, { id: "c3", state: "expired", result: "Desktop was offline — not applied" });
});

test("finish calls mobile_command_finish, then republishes at once", async () => {
  const t = await setup();
  t.relay.publish(snap(1), []);
  await t.clock.advance(5000);
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c4"));
  t.relay.finish("c4", { state: "done", result: "Approved" });
  t.relay.publish(snap(2), []);
  await t.clock.tick();
  const order = t.sb.rpcs.map((r) => r.fn);
  assert.deepEqual(order.slice(-2), ["mobile_command_finish", "mobile_publish"], "finish lands before the republish, no 5 s wait");
  assert.deepEqual(t.sb.of("mobile_command_finish")[0].args, { id: "c4", state: "done", result: "Approved" });
  assert.deepEqual(t.sb.of("mobile_publish")[1].args.payload, snap(2));
  // the bypass is used once: the next publish waits again
  t.relay.publish(snap(3), []);
  await t.clock.advance(1000);
  assert.equal(t.sb.of("mobile_publish").length, 2);
  await t.clock.advance(4000);
  assert.equal(t.sb.of("mobile_publish").length, 3);
});

test("commands queue until the page is ready, and a fresh page gets unfinished ones again", async () => {
  const t = await setup({ pageReady: false, pending: [cmdRow("c5")] });
  await t.clock.tick();
  t.sb.emit("mobile_commands", "INSERT", cmdRow("c6"));
  assert.equal(t.commands.length, 0, "held while no page listens");
  t.relay.pageReady();
  assert.deepEqual(
    t.commands.map((c) => c.id),
    ["c5", "c6"],
  );
  t.relay.finish("c5", { state: "done", result: "Approved" });
  // the page reloads and registers again: c6 was never finished
  t.relay.pageReady();
  assert.deepEqual(
    t.commands.map((c) => c.id),
    ["c5", "c6", "c6"],
  );
});

test("sign-out stops publisher and listeners; sign-in restarts them", async () => {
  const t = await setup({ pending: [cmdRow("c7")] });
  await t.clock.tick();
  t.relay.publish(snap(1), []);
  t.state.signedIn = false;
  t.relay.refresh();
  assert.ok(t.sb.channels.every((c) => c.removed), "channels removed");
  assert.equal(t.clock.pending(), 0, "timers cleared");
  await t.clock.advance(120_000);
  assert.equal(t.sb.of("mobile_publish").length, 0);
  assert.deepEqual(await t.relay.pairStart(), { ok: false, reason: "signed-out" });
  t.state.signedIn = true;
  t.relay.refresh();
  await t.clock.tick();
  assert.equal(t.sb.channels.filter((c) => !c.removed).length, 1, "command listener back");
  assert.equal(t.sb.selects.length, 2, "pending scanned again after sign-in");
  t.relay.publish(snap(2), []);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
  // refresh with the same user is a no-op
  t.relay.refresh();
  assert.equal(t.sb.channels.filter((c) => !c.removed).length, 1);
});

test("stop clears every timer and channel", async () => {
  const t = await setup();
  await t.relay.pairStart();
  t.relay.publish(snap(1), []);
  await t.clock.advance(5000);
  t.relay.stop();
  assert.equal(t.clock.pending(), 0);
  assert.ok(t.sb.channels.every((c) => c.removed));
  const logs = t.logs.join("\n");
  assert.ok(!logs.includes("pc1"), "payloads are never logged");
});

test("no paired phone → nothing published, no commands channel; pairing still works", async () => {
  const t = await setup({ noDevices: true });
  t.relay.publish(snap(1), [ev("e1")]);
  await t.clock.advance(70_000);
  assert.equal(t.sb.of("mobile_publish").length, 0);
  assert.equal(t.sb.channels.filter((c) => c.handlers.some((h) => h.filter.table === "mobile_commands")).length, 0);
  assert.equal(t.sb.selects.length, 0, "no command scan either");
  const r = await t.relay.pairStart();
  assert.ok(r.ok, "pair_start works with zero devices");
  await t.relay.pairDecide("pair-1", false);
  assert.equal(t.sb.of("mobile_publish").length, 0, "a declined pairing doesn't start publishing");
});

test("approval of the first phone starts publishing the latest snapshot and listening", async () => {
  const t = await setup({ noDevices: true });
  t.relay.publish(snap(1), [ev("dropped")]);
  await t.clock.advance(10_000);
  t.sb.devices.push({ id: "d9", name: "Phone", platform: "ios", created_at: "2026-12-15T00:00:00Z", last_seen_at: null });
  await t.relay.pairDecide("pair-1", true);
  await t.clock.advance(5000);
  const sent = t.sb.of("mobile_publish");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].args.payload, snap(1));
  assert.deepEqual(sent[0].args.events, [], "events from before pairing are not sent");
  assert.equal(t.sb.channels.filter((c) => !c.removed && c.handlers.some((h) => h.filter.table === "mobile_commands")).length, 1);
});

test("unpairing the last phone stops publishing and listening; the 60 s check also notices", async () => {
  const t = await setup();
  t.relay.publish(snap(1), []);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
  await t.relay.unpair("d1");
  assert.ok(t.sb.channels.filter((c) => c.handlers.some((h) => h.filter.table === "mobile_commands")).every((c) => c.removed));
  t.relay.publish(snap(2), [ev("e")]);
  await t.clock.advance(130_000);
  assert.equal(t.sb.of("mobile_publish").length, 1, "nothing after the last phone is gone");
  // revoked elsewhere (the phone's own unpair): the minute check picks it up
  const u = await setup();
  u.relay.publish(snap(1), []);
  await u.clock.advance(5000);
  u.sb.devices.length = 0;
  await u.clock.advance(61_000);
  u.relay.publish(snap(2), []);
  await u.clock.advance(20_000);
  assert.equal(u.sb.of("mobile_publish").length, 1);
});

test("a command from a phone that is no longer live is expired, not applied", async () => {
  const t = await setup();
  t.sb.emit("mobile_commands", "INSERT", cmdRow("gone", { device_id: "d-revoked" }));
  await t.clock.tick();
  assert.equal(t.commands.length, 0);
  assert.deepEqual(t.sb.of("mobile_command_finish")[0].args, { id: "gone", state: "expired", result: "Phone was unpaired" });
});

test("wire clamps an out-of-range event time", async () => {
  const t = await setup();
  t.relay.publish(snap(1), [ev("far", 1e300)]);
  await t.clock.advance(5000);
  assert.equal(t.sb.of("mobile_publish").length, 1);
  assert.ok(Number.isFinite(Date.parse((t.sb.of("mobile_publish")[0].args.events as { at: string }[])[0].at)));
});

test("a late publish after deactivate is not sent; retry events don't carry to the next pairing", async () => {
  const t = await setup();
  t.sb.fail.mobile_publish = 1;
  t.relay.publish(snap(1), [ev("old")]);
  await t.clock.advance(5000);
  t.sb.devices.length = 0;
  await t.relay.unpair("d1");
  await t.clock.advance(20_000);
  assert.equal(t.sb.of("mobile_publish").length, 1, "the failed publish is not retried after the last phone left");
  t.sb.devices.push({ id: "d2", name: "New", platform: "ios", created_at: "2026-12-15T00:00:00Z", last_seen_at: null });
  await t.relay.pairDecide("pair-1", true);
  await t.clock.advance(5000);
  assert.deepEqual(t.sb.of("mobile_publish").at(-1)!.args.events, [], "nothing from the earlier pairing");
});

test("a command from a new phone isn't expired when the post-approval device check fails", async () => {
  const t = await setup();
  t.sb.devices.push({ id: "d2", name: "New", platform: "ios", created_at: "2026-12-15T00:00:00Z", last_seen_at: null });
  t.sb.fail.mobile_devices_list = 1;
  await t.relay.pairDecide("pair-1", true);
  t.sb.emit("mobile_commands", "INSERT", cmdRow("fresh", { device_id: "d2" }));
  await t.clock.tick();
  assert.equal(t.sb.of("mobile_command_finish").length, 0, "not expired on an unknown device");
  assert.equal(t.commands.length, 1, "handed to the page");
});

void (async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
    } catch (error) {
      console.error(`FAIL: ${name}`);
      throw error;
    }
  }
  console.log(`mobileRelay: ${tests.length} checks passed`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
