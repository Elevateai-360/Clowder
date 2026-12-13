/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { LIMIT_FLOOR_USD, NotConfiguredError, handle, limits, monthKey, spentCents, type Deps, type KeyRow } from "./logic.ts";

// ---------------------------------------------------------------- pure helpers

function checkLimits() {
  const out = limits({ remainingCents: 1000, markup: 1.25, keys: [{ hash: "a", usageUsd: 1 }, { hash: "b", usageUsd: 2 }] });
  // headroom = 1000 / 100 / 1.25 = 8 USD, 4 each
  assert.deepEqual(out, [{ hash: "a", limitUsd: 5 }, { hash: "b", limitUsd: 6 }]);

  // rounds down to 4 decimals, sum of headroom never above the pool
  const odd = limits({ remainingCents: 100, markup: 1.25, keys: [{ hash: "a", usageUsd: 0 }, { hash: "b", usageUsd: 0 }, { hash: "c", usageUsd: 0 }] });
  const pool = 100 / 100 / 1.25;
  const sum = odd.reduce((s, k) => s + k.limitUsd, 0);
  assert.ok(sum <= pool + 1e-12, `sum ${sum} > pool ${pool}`);
  assert.equal(odd[0].limitUsd, 0.2666);

  // nothing left: limit = usage exactly (not rounded)
  const dry = limits({ remainingCents: 0, markup: 1.25, keys: [{ hash: "a", usageUsd: 0.123456 }] });
  assert.deepEqual(dry, [{ hash: "a", limitUsd: 0.123456 }]);
  const neg = limits({ remainingCents: -50, markup: 1.25, keys: [{ hash: "a", usageUsd: 3 }] });
  assert.deepEqual(neg, [{ hash: "a", limitUsd: 3 }]);

  // never below usage even when rounding down would drop under it
  const tiny = limits({ remainingCents: 1, markup: 1.25, keys: [{ hash: "a", usageUsd: 0.123456 }] });
  assert.ok(tiny[0].limitUsd >= 0.123456);

  assert.deepEqual(limits({ remainingCents: 500, markup: 1.25, keys: [] }), []);

  // never exactly 0: an unused key with no room gets the floor
  assert.equal(LIMIT_FLOOR_USD, 0.0001);
  assert.deepEqual(limits({ remainingCents: 0, markup: 1.25, keys: [{ hash: "a", usageUsd: 0 }, { hash: "b", usageUsd: 2 }] }),
    [{ hash: "a", limitUsd: 0.0001 }, { hash: "b", limitUsd: 2 }]);
  assert.deepEqual(limits({ remainingCents: -10, markup: 1.25, keys: [{ hash: "a", usageUsd: 0 }] }), [{ hash: "a", limitUsd: 0.0001 }]);
  // a share too small to show at 4 decimals is the floor too, never 0
  assert.deepEqual(limits({ remainingCents: 0.001, markup: 1.25, keys: [{ hash: "a", usageUsd: 0 }] }), [{ hash: "a", limitUsd: 0.0001 }]);
}

function checkSpent() {
  assert.equal(spentCents(1, 1.25), 125);
  assert.equal(spentCents(0, 1.25), 0);
  assert.equal(spentCents(0.0123, 1.25), 2); // 1.5375 -> 2
  assert.equal(spentCents(0.0101, 1.25), 2); // 1.2625 rounds up, never down
  assert.equal(spentCents(0.07, 1), 7); // float noise doesn't cost a cent
  assert.equal(spentCents(2, 1), 200);
}

function checkMonthKey() {
  assert.equal(monthKey(new Date("2026-12-13T10:00:00Z")), "2026-12");
  assert.equal(monthKey(new Date("2026-01-01T00:00:00Z")), "2026-01");
  assert.equal(monthKey(new Date("2026-12-31T23:59:59Z")), "2026-12");
  assert.equal(monthKey(new Date("2027-02-01T00:30:00+05:00")), "2027-01");
}

// ---------------------------------------------------------------- fakes

const CREW = "crew-1";
const MARKUP = 1.25;
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

type OrKey = { usage: number; limit: number | null; disabled: boolean; gone?: boolean };
type World = {
  paid: boolean;
  crew: boolean;
  members: { user_id: string; role: "owner" | "member"; name: string }[];
  granted: number;
  keys: Map<string, KeyRow & { secret: string }>; // by user
  or: Map<string, OrKey>; // by hash
  lease: string | null;
  saved: string[];
  created: number;
  now: Date;
  heldFor: number; // lease reports held this many times before it frees
  orFailDisable: Set<string>;
  orCreateError: Error | null;
  sleeps: number[];
  maxHeadroomUsd: number; // worst overspend seen
  orphans: { crew_id: string; user_id: string; key_hash: string }[];
  patches: { hash: string; limitUsd?: number; disabled?: boolean }[];
  clockStepMs: number; // each OpenRouter update moves the clock this far
  hang: Set<string>; // get() never answers for these
  log: string[]; // "create h2 8" and "limit h1 8", in order
  createdLimits: number[];
  names: string[];
  gate: Promise<void> | null; // get() waits for this when set
  own: number; // the caller's own granted cents (everyone shares this fake)
  ownKey: (KeyRow & { secret: string }) | null;
  ownLease: string | null;
  ownSaveFails: boolean;
  ownSaved: number;
};

function world(over: Partial<World> = {}): World {
  return {
    paid: true, crew: true,
    members: [{ user_id: "boss", role: "owner", name: "Boss" }, { user_id: "kit", role: "member", name: "Kit" }],
    granted: 2000, keys: new Map(), or: new Map(), lease: null, saved: [], created: 0,
    now: new Date("2026-12-13T10:00:00Z"), heldFor: 0, orFailDisable: new Set(), orCreateError: null,
    sleeps: [], maxHeadroomUsd: 0, orphans: [], patches: [], clockStepMs: 0, hang: new Set(), log: [], createdLimits: [], names: [], gate: null, own: 0, ownKey: null, ownLease: null, ownSaveFails: false, ownSaved: 0, ...over,
  };
}

function deps(w: World): Deps {
  const watch = () => {
    // The pool, in USD of provider spend, minus every key's usage; limits may never promise more.
    let spent = 0, promised = 0;
    for (const k of w.keys.values()) { const o = w.or.get(k.key_hash)!; spent += o.usage; }
    for (const k of w.keys.values()) {
      const o = w.or.get(k.key_hash)!;
      if (!o.disabled && o.limit != null) promised += Math.max(0, o.limit - o.usage);
    }
    const poolUsd = w.granted / 100 / MARKUP - spent;
    w.maxHeadroomUsd = Math.max(w.maxHeadroomUsd, promised - Math.max(0, poolUsd));
  };
  return {
    markup: MARKUP,
    now: () => w.now,
    sleep: async (ms) => { w.sleeps.push(ms); for (let i = 0; i < 80; i++) await tick(); if (w.heldFor > 0) w.heldFor--; },
    openrouter: {
      create: async (name, limitUsd) => {
        await tick();
        w.names.push(name);
        if (w.orCreateError) throw w.orCreateError;
        const n = ++w.created;
        w.or.set(`h${n}`, { usage: 0, limit: limitUsd, disabled: false });
        w.log.push(`create h${n} ${limitUsd}`);
        w.createdLimits.push(limitUsd);
        return { hash: `h${n}`, key: `sk-or-${n}` };
      },
      get: async (hash) => {
        await tick();
        if (w.hang.has(hash)) return new Promise(() => {});
        if (w.gate) await w.gate;
        const o = w.or.get(hash);
        if (!o || o.gone) return null;
        return { usageUsd: o.usage, limitUsd: o.limit, disabled: o.disabled };
      },
      update: async (hash, patch) => {
        await tick();
        if (patch.disabled === true && w.orFailDisable.has(hash)) throw new Error("openrouter down");
        w.patches.push({ hash, ...patch });
        if (patch.limitUsd !== undefined) w.log.push(`limit ${hash} ${patch.limitUsd}`);
        w.now = new Date(w.now.getTime() + w.clockStepMs);
        const o = w.or.get(hash);
        if (!o) return;
        if (patch.limitUsd !== undefined) o.limit = patch.limitUsd;
        if (patch.disabled !== undefined) o.disabled = patch.disabled;
        watch();
      },
    },
    db: {
      state: async (uid) => {
        await tick();
        if (!w.crew || !w.members.some((m) => m.user_id === uid)) return { crew_id: null };
        const me = w.members.find((m) => m.user_id === uid)!;
        return {
          crew_id: CREW, paid: w.paid, role: me.role,
          members: w.members.map((m) => ({ user_id: m.user_id, name: m.name, email: `${m.user_id}@x.io` })),
          granted_cents: w.granted,
          keys: [...w.keys.values()].map(({ secret: _s, ...row }) => ({ ...row })),
          my_key_secret: w.keys.get(uid)?.secret ?? null,
        };
      },
      saveKey: async (a) => {
        await tick();
        w.saved.push(a.uid);
        w.keys.set(a.uid, { user_id: a.uid, key_hash: a.hash, secret: a.secret, disabled: false, month: a.month, month_start_usage: a.monthStartUsage });
      },
      setDisabled: async (_c, uid, disabled) => { await tick(); const k = w.keys.get(uid); if (k) k.disabled = disabled; },
      setMonth: async (_c, uid, month, startUsage) => { await tick(); const k = w.keys.get(uid); if (k) { k.month = month; k.month_start_usage = startUsage; } },
      takeLease: async () => {
        await tick();
        if (w.lease || w.heldFor > 0) return null;
        w.lease = `tok-${Math.random()}`;
        return w.lease;
      },
      releaseLease: async (_c, token) => { await tick(); if (w.lease === token) w.lease = null; },
      orphanKeys: async () => { await tick(); return w.orphans.slice(0, 20); },
    },
    user: {
      state: async () => {
        await tick();
        const k = w.ownKey;
        return {
          granted_cents: w.own,
          key: k ? { key_hash: k.key_hash, disabled: k.disabled, month: k.month, month_start_usage: k.month_start_usage } : null,
          my_key_secret: k?.secret ?? null,
        };
      },
      saveKey: async (a) => {
        await tick();
        if (w.ownSaveFails) throw new Error("db down");
        w.ownSaved++;
        w.ownKey = { user_id: a.uid, key_hash: a.hash, secret: a.secret, disabled: false, month: a.month, month_start_usage: a.monthStartUsage };
      },
      setDisabled: async (_u, disabled) => { await tick(); if (w.ownKey) w.ownKey.disabled = disabled; },
      setMonth: async (_u, month, startUsage) => { await tick(); if (w.ownKey) { w.ownKey.month = month; w.ownKey.month_start_usage = startUsage; } },
      takeLease: async () => {
        await tick();
        if (w.ownLease) return null;
        w.ownLease = `utok-${Math.random()}`;
        return w.ownLease;
      },
      releaseLease: async (_u, token) => { await tick(); if (w.ownLease === token) w.ownLease = null; },
    },
  };
}

let failures = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n    ", (e as Error).message); }
}

// ---------------------------------------------------------------- handle

async function main() {
  await test("limits", checkLimits);
  await test("spentCents", checkSpent);
  await test("monthKey", checkMonthKey);

  await test("first key creates the key and caps it", async () => {
    const w = world();
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    const body = r.body as { crew: { key: string; remainingCents: number; headroomCents: number }; personal?: unknown; markup: number };
    assert.deepEqual(body, { crew: { key: "sk-or-1", remainingCents: 2000, headroomCents: 2000 }, markup: 1.25 });
    assert.deepEqual(w.saved, ["boss"]);
    assert.equal(w.keys.get("boss")!.month, "2026-12");
    // 2000c / 100 / 1.25 = 16 USD, one active key
    assert.equal(w.or.get("h1")!.limit, 16);
    assert.equal(w.lease, null, "lease released");
  });

  await test("a second member re-splits the pool", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    const r = await handle({ uid: "kit", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal((r.body as { crew: { key: string } }).crew.key, "sk-or-2");
    assert.equal((r.body as { crew: { headroomCents: number } }).crew.headroomCents, 1000, "the caller's own share: 8 USD at 1.25");
    assert.equal(w.or.get("h1")!.limit, 8);
    assert.equal(w.or.get("h2")!.limit, 8);
    // the existing key is reused, not replaced
    const again = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal((again.body as { crew: { key: string } }).crew.key, "sk-or-1");
    assert.equal(w.created, 2);
  });

  await test("usage lowers the pool and the split follows", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 4; // 4 USD * 1.25 = 500c
    const r = await handle({ uid: "kit", action: "status" }, deps(w));
    assert.deepEqual({ ...(r.body as object) }, { balanceCents: 2000, remainingCents: 1500, markup: 1.25 });
    // 1500c -> 12 USD headroom -> 6 each
    assert.equal(w.or.get("h1")!.limit, 10);
    assert.equal(w.or.get("h2")!.limit, 6);
  });

  await test("a removed member's key is disabled; their spend still counts", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.get("h2")!.usage = 2; // 250c
    w.members = w.members.filter((m) => m.user_id !== "kit");
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(w.or.get("h2")!.disabled, true);
    assert.equal(w.keys.get("kit")!.disabled, true);
    assert.equal((r.body as { remainingCents: number }).remainingCents, 1750);
    assert.equal(w.or.get("h1")!.limit, 14); // 1750c = 14 USD, one key
    assert.equal(w.or.get("h2")!.limit, 2, "disabled key keeps no headroom");
  });

  await test("a lapsed crew gets the plan message and its keys disabled", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.paid = false;
    const r = await handle({ uid: "kit", action: "key" }, deps(w));
    assert.equal(r.status, 403);
    assert.deepEqual(r.body, { error: "Clowder credits are only for crews on the Crew plan." });
    assert.equal(w.or.get("h1")!.disabled, true);
    assert.equal(w.or.get("h2")!.disabled, true);
    assert.equal(w.keys.get("boss")!.disabled, true);
    assert.equal(w.or.get("h1")!.limit, LIMIT_FLOOR_USD, "limit pinned to usage, never sent as 0");
    assert.equal(w.or.get("h2")!.limit, LIMIT_FLOOR_USD, "limit pinned to usage, never sent as 0");
    assert.equal(w.created, 2, "nothing new created");
  });

  await test("no crew and no own credits gets the buy message", async () => {
    const w = world({ crew: false });
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(r.status, 403);
    assert.deepEqual(r.body, { error: "Buy Clowder credits to use them." });
    const k = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.deepEqual(k.body, { error: "Buy Clowder credits to use them." });
  });

  await test("a held lease waits, then 503", async () => {
    const w = world({ lease: "someone-else" });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "Try again in a moment." });
    assert.equal(w.sleeps.length, 9);
    assert.ok(w.sleeps.every((ms) => ms === 300));
    assert.equal(w.created, 0);
    assert.equal(w.lease, "someone-else", "someone else's lease is untouched");
  });

  await test("a lease that frees up in time is used", async () => {
    const w = world({ heldFor: 3 });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal(w.lease, null);
  });

  await test("a missing provisioning key gives 503 and saves nothing", async () => {
    const w = world();
    w.orCreateError = new NotConfiguredError();
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "Clowder credits aren't set up yet." });
    assert.deepEqual(w.saved, []);
    assert.equal(w.lease, null);
  });

  await test("OpenRouter create throwing saves nothing and releases the lease", async () => {
    const w = world();
    w.orCreateError = new Error("boom");
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.ok(r.status >= 500);
    assert.deepEqual(w.saved, []);
    assert.equal(w.lease, null);
    assert.ok(!JSON.stringify(r.body).includes("boom"), "no internals leaked");
  });

  await test("a crash after create disables the fresh key", async () => {
    const w = world();
    const d = deps(w);
    d.db.saveKey = async () => { throw new Error("db down"); };
    const r = await handle({ uid: "boss", action: "key" }, d);
    assert.ok(r.status >= 500);
    assert.equal(w.or.get("h1")!.disabled, true);
  });

  await test("a key deleted at OpenRouter is replaced, old one disabled first", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.gone = true;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal((r.body as { crew: { key: string } }).crew.key, "sk-or-2");
    assert.equal(w.keys.get("boss")!.key_hash, "h2");
    assert.equal(w.or.get("h2")!.limit, 16);
  });

  await test("a disabled own key is reused and re-enabled", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.paid = false;
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.paid = true;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal((r.body as { crew: { key: string } }).crew.key, "sk-or-1");
    assert.equal(w.created, 1);
    assert.equal(w.or.get("h1")!.disabled, false);
    assert.equal(w.keys.get("boss")!.disabled, false);
  });

  await test("re-enabling a key clamps its limit to usage in the same call", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 1.5;
    w.paid = false;
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.limit = 99; // a stale limit left behind
    w.or.get("h1")!.usage = 1.5;
    w.paid = true;
    w.patches.length = 0;
    await handle({ uid: "boss", action: "key" }, deps(w));
    const enable = w.patches.find((p) => p.disabled === false)!;
    assert.deepEqual(enable, { hash: "h1", disabled: false, limitUsd: 1.5 });
    assert.equal(w.patches.indexOf(enable), 0, "before any other change");
  });

  await test("the lease deadline stops further limit changes", async () => {
    const w = world({ members: [
      { user_id: "boss", role: "owner", name: "Boss" }, { user_id: "kit", role: "member", name: "Kit" },
      { user_id: "pip", role: "member", name: "Pip" }] });
    for (const u of ["boss", "kit", "pip"]) await handle({ uid: u, action: "key" }, deps(w));
    w.or.get("h1")!.usage = 1; w.or.get("h2")!.usage = 2.5; w.or.get("h3")!.usage = 3;
    w.patches.length = 0;
    w.clockStepMs = 8000; // patches start at 0 s, 8 s, 16 s: the third is past 15 s
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "Try again in a moment." });
    assert.equal(w.patches.length, 2);
    assert.equal(w.lease, null);
  });

  await test("remaining is never overstated by rounding", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 0.004; w.or.get("h2")!.usage = 0.004; // 0.008 USD * 125 = 1.0c
    let r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal((r.body as { remainingCents: number }).remainingCents, 1999);
    w.or.get("h1")!.usage = 0.0041; w.or.get("h2")!.usage = 0.0041; // 1.025c -> 2c
    r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal((r.body as { remainingCents: number }).remainingCents, 1998);
  });

  await test("a hanging orphan does not hold up the rest or the request", async () => {
    const w = world();
    w.or.set("hx", { usage: 1, limit: 5, disabled: false });
    w.or.set("hy", { usage: 1, limit: 5, disabled: false });
    w.keys.set("g1", { user_id: "g1", key_hash: "hx", secret: "s", disabled: false, month: "2026-12", month_start_usage: 0 });
    w.keys.set("g2", { user_id: "g2", key_hash: "hy", secret: "s", disabled: false, month: "2026-12", month_start_usage: 0 });
    w.orphans = [{ crew_id: "old", user_id: "g1", key_hash: "hx" }, { crew_id: "old", user_id: "g2", key_hash: "hy" }];
    w.hang.add("hx");
    const r = await handle({ uid: "stranger", action: "status" }, deps(w));
    assert.equal(r.status, 403);
    assert.equal(w.or.get("hy")!.disabled, true);
    assert.equal(w.or.get("hx")!.disabled, false, "left for next time");
    assert.ok(w.sleeps.includes(1500), "inline, bounded by a 1.5 s budget");
  });

  await test("unexpected failures are logged without secrets", async () => {
    const w = world();
    w.orCreateError = new Error("OpenRouter create failed (500)");
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { await handle({ uid: "boss", action: "key" }, deps(w)); } finally { console.error = orig; }
    assert.ok(logged.some((l) => l.includes("credits:") && l.includes("create failed (500)")));
    assert.ok(!logged.some((l) => l.includes("sk-")));
  });

  await test("a failed disable of an ex-member keeps their share reserved", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.members = w.members.filter((m) => m.user_id !== "kit");
    w.orFailDisable.add("h2");
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal(w.or.get("h2")!.disabled, false);
    assert.equal(w.keys.get("kit")!.disabled, false, "left for next time");
    assert.equal(w.maxHeadroomUsd <= 1e-9, true);
  });

  await test("the month rolls over and this month's spend restarts", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 3; // 375c this month so far
    const before = await handle({ uid: "boss", action: "status" }, deps(w));
    const m1 = (before.body as { members: { userId: string; spentCents: number }[] }).members;
    assert.equal(m1.find((m) => m.userId === "boss")!.spentCents, 375);
    w.now = new Date("2027-01-02T00:00:00Z");
    w.or.get("h1")!.usage = 3.4; // 50c more in January
    const after = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(w.keys.get("boss")!.month, "2027-01");
    assert.equal(w.keys.get("boss")!.month_start_usage, 3.4);
    const m2 = (after.body as { members: { userId: string; spentCents: number }[] }).members;
    assert.equal(m2.find((m) => m.userId === "boss")!.spentCents, 0);
    w.or.get("h1")!.usage = 3.8; // 0.4 USD = 50c
    const later = await handle({ uid: "boss", action: "status" }, deps(w));
    const m3 = (later.body as { members: { userId: string; spentCents: number }[] }).members;
    assert.equal(m3.find((m) => m.userId === "boss")!.spentCents, 50);
  });

  await test("a bad stored month is treated as a rollover", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.keys.get("boss")!.month = "garbage";
    await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(w.keys.get("boss")!.month, "2026-12");
  });

  await test("the captain's status lists members; a crewmate's does not", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.get("h2")!.usage = 1; // 125c
    const cap = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.deepEqual(cap.body, {
      balanceCents: 2000, remainingCents: 1875, markup: 1.25,
      members: [{ userId: "boss", name: "Boss", spentCents: 0 }, { userId: "kit", name: "Kit", spentCents: 125 }],
    });
    const mate = await handle({ uid: "kit", action: "status" }, deps(w));
    assert.deepEqual(mate.body, { balanceCents: 2000, remainingCents: 1875, markup: 1.25 });
  });

  await test("status does not create keys", async () => {
    const w = world();
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal(w.created, 0);
    assert.deepEqual(r.body, { balanceCents: 2000, remainingCents: 2000, markup: 1.25, members: [
      { userId: "boss", name: "Boss", spentCents: 0 }, { userId: "kit", name: "Kit", spentCents: 0 }] });
  });

  await test("remaining never reports below zero", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 20; // 2500c on a 2000c pool
    const r = await handle({ uid: "kit", action: "status" }, deps(w));
    assert.equal((r.body as { remainingCents: number }).remainingCents, 0);
    assert.equal(w.or.get("h1")!.limit, 20);
  });

  await test("concurrent syncs never promise more than the pool", async () => {
    for (let round = 0; round < 5; round++) {
      const w = world({ members: [
        { user_id: "boss", role: "owner", name: "Boss" }, { user_id: "kit", role: "member", name: "Kit" },
        { user_id: "pip", role: "member", name: "Pip" }] });
      const d = deps(w);
      const rs = await Promise.all([
        handle({ uid: "boss", action: "key" }, d), handle({ uid: "kit", action: "key" }, d), handle({ uid: "pip", action: "key" }, d),
        handle({ uid: "kit", action: "status" }, d),
      ]);
      assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
      assert.ok(w.sleeps.length > 0, "the lease was contended");
      assert.ok(w.maxHeadroomUsd <= 1e-9, `overspend ${w.maxHeadroomUsd}`);
      assert.equal(w.lease, null);
      assert.equal(new Set(w.saved).size, w.saved.length, "no member got two keys");
    }
  });

  await test("orphan keys are disabled first on every call, failures skipped", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.set("hx", { usage: 3, limit: 5, disabled: false });
    w.or.set("hy", { usage: 0, limit: 5, disabled: false });
    w.keys.set("gone-1", { user_id: "gone-1", key_hash: "hx", secret: "s", disabled: false, month: "2026-12", month_start_usage: 0 });
    w.keys.set("gone-2", { user_id: "gone-2", key_hash: "hy", secret: "s", disabled: false, month: "2026-12", month_start_usage: 0 });
    w.orphans = [{ crew_id: "old", user_id: "gone-1", key_hash: "hx" }, { crew_id: "old", user_id: "gone-2", key_hash: "hy" }];
    w.orFailDisable.add("hy");
    // a caller with no crew still triggers the sweep
    const r = await handle({ uid: "stranger", action: "status" }, deps(w));
    assert.equal(r.status, 403);
    assert.equal(w.or.get("hx")!.disabled, true);
    assert.equal(w.or.get("hx")!.limit, 3, "limit pinned to usage");
    assert.equal(w.keys.get("gone-1")!.disabled, true);
    assert.equal(w.or.get("hy")!.disabled, false);
    assert.equal(w.keys.get("gone-2")!.disabled, false, "left for next time");
  });

  await test("a failing orphan sweep does not block the request", async () => {
    const w = world();
    const d = deps(w);
    d.db.orphanKeys = async () => { throw new Error("rpc down"); };
    const r = await handle({ uid: "boss", action: "key" }, d);
    assert.equal(r.status, 200);
  });

  await test("a new key is made at its share, after the others come down, and never raised at once", async () => {
    const w = world({ members: [
      { user_id: "boss", role: "owner", name: "Boss" }, { user_id: "kit", role: "member", name: "Kit" },
      { user_id: "pip", role: "member", name: "Pip" }] });
    await handle({ uid: "boss", action: "key" }, deps(w));
    assert.deepEqual(w.createdLimits, [16], "the first key starts at the whole pool, not 0");
    assert.equal(w.patches.length, 0, "and needs no raise");
    w.or.get("h1")!.usage = 1; // 125c spent -> 1875c -> 15 USD headroom
    w.log.length = 0;
    await handle({ uid: "kit", action: "key" }, deps(w));
    // 15 USD over two: boss 1 + 7.5, kit 7.5
    assert.deepEqual(w.log, ["limit h1 8.5", "create h2 7.5"], "decrease first, then create at the share");
    assert.equal(w.patches.filter((p) => p.hash === "h2").length, 0, "the new key is never patched");
    w.log.length = 0;
    await handle({ uid: "pip", action: "key" }, deps(w));
    assert.deepEqual(w.log, ["limit h1 6", "limit h2 5", "create h3 5"]);
    assert.ok(w.maxHeadroomUsd <= 1e-9, `overspend ${w.maxHeadroomUsd}`);
  });

  await test("increases wait until the new key is made", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.limit = 2; // a limit left low, so the sync must raise it
    w.log.length = 0;
    await handle({ uid: "kit", action: "key" }, deps(w));
    assert.deepEqual(w.log, ["create h2 8", "limit h1 8"]);
  });

  await test("a replaced key is made at its share too", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.get("h2")!.gone = true;
    w.log.length = 0;
    const r = await handle({ uid: "kit", action: "key" }, deps(w));
    assert.equal((r.body as { crew: { key: string } }).crew.key, "sk-or-3");
    // h2's spend is unknown (gone), so the pool is 16 USD over boss and the new key: 8 each, no change for h1
    assert.deepEqual(w.createdLimits.at(-1), 8);
    assert.equal(w.patches.filter((p) => p.hash === "h3").length, 0);
  });

  await test("the deadline also stops making a key", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.clockStepMs = 16000; // the decrease to boss's key moves past the deadline
    const r = await handle({ uid: "kit", action: "key" }, deps(w));
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "Try again in a moment." });
    assert.equal(w.created, 1, "no key handed out after the deadline");
    assert.equal(w.lease, null);
  });

  await test("an out-of-credits crew's new key is created at the floor, never 0", async () => {
    const w = world({ granted: 0 });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.deepEqual(w.createdLimits, [LIMIT_FLOOR_USD]);
    assert.ok(!w.patches.some((p) => p.limitUsd === 0), "no limit of 0 sent");
  });

  await test("an unused key at its limit with nothing left is floored, not sent 0", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    await handle({ uid: "kit", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 16; // boss spends the whole pool; kit spent nothing
    await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal(w.or.get("h1")!.limit, 16);
    assert.equal(w.or.get("h2")!.limit, LIMIT_FLOOR_USD);
    assert.ok(!w.patches.some((p) => p.limitUsd === 0), "no limit of 0 sent");
  });

  await test("replies carry the markup", async () => {
    const w = world();
    const k = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal((k.body as { markup: number }).markup, 1.25);
    const st = await handle({ uid: "kit", action: "status" }, deps(w));
    assert.equal((st.body as { markup: number }).markup, 1.25);
  });

  await test("with waitUntil the orphan sweep runs after the response", async () => {
    const w = world();
    w.or.set("hx", { usage: 1, limit: 5, disabled: false });
    w.keys.set("g1", { user_id: "g1", key_hash: "hx", secret: "s", disabled: false, month: "2026-12", month_start_usage: 0 });
    w.orphans = [{ crew_id: "old", user_id: "g1", key_hash: "hx" }];
    w.hang.add("hx");
    const d = deps(w);
    const later: Promise<void>[] = [];
    d.background = (p) => { later.push(p); };
    const r = await handle({ uid: "stranger", action: "status" }, d);
    assert.equal(r.status, 403);
    assert.equal(later.length, 1, "handed to waitUntil");
    assert.ok(!w.sleeps.includes(1500), "no inline sweep");
    await later[0];
    assert.ok(w.sleeps.includes(5000), "the background sweep keeps the 5 s budget");
    // a sweep that can finish does its work in the background
    w.hang.clear();
    w.orphans = [{ crew_id: "old", user_id: "g1", key_hash: "hx" }];
    later.length = 0;
    let open!: () => void;
    w.gate = new Promise<void>((r) => { open = r; });
    await handle({ uid: "stranger", action: "status" }, d);
    assert.equal(w.or.get("hx")!.disabled, false, "not yet: the reply did not wait");
    open();
    await later[0];
    assert.equal(w.or.get("hx")!.disabled, true);
  });

  // ------------------------------------------------------------ personal credits

  await test("own credits and no crew: key returns personal only, capped at usage plus headroom", async () => {
    const w = world({ crew: false, own: 1000 });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { personal: { key: "sk-or-1", remainingCents: 1000 }, markup: 1.25 });
    // 1000c / 100 / 1.25 = 8 USD of headroom on a fresh key
    assert.equal(w.or.get("h1")!.limit, 8);
    assert.equal(w.ownKey!.month, "2026-12");
    assert.equal(w.ownLease, null, "lease released");
    assert.equal(w.lease, null, "no crew lease taken");
    assert.deepEqual(w.names, ["Clowder me boss"], "named for the person");
  });

  await test("a paid crew plus own credits: both parts", async () => {
    const w = world({ own: 500 });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { crew: { key: "sk-or-1", remainingCents: 2000, headroomCents: 2000 }, personal: { key: "sk-or-2", remainingCents: 500 }, markup: 1.25 });
  });

  await test("a lapsed crew with own credits still serves the personal key, and disables the crew keys", async () => {
    const w = world({ own: 500 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.paid = false;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    const b = r.body as { crew?: unknown; personal: { key: string } };
    assert.equal(b.crew, undefined);
    assert.equal(b.personal.key, "sk-or-2");
    assert.equal(w.or.get("h1")!.disabled, true, "crew key off");
  });

  await test("a lapsed crew with no own credits keeps the plan message", async () => {
    const w = world();
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.paid = false;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 403);
    assert.deepEqual(r.body, { error: "Clowder credits are only for crews on the Crew plan." });
  });

  await test("the personal limit is usage plus headroom, and follows spend", async () => {
    const w = world({ crew: false, own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 2; // 2 USD * 1.25 = 250c spent
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.deepEqual(r.body, { personal: { key: "sk-or-1", remainingCents: 750 }, markup: 1.25 });
    assert.equal(w.or.get("h1")!.limit, 8, "2 used + 750c/100/1.25 = 6 headroom");
    w.or.get("h1")!.usage = 8; // all spent
    await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(w.or.get("h1")!.limit, 8, "limit = usage, nothing more to spend");
  });

  await test("a personal key never gets a limit of 0", async () => {
    const w = world({ crew: false, own: 0 });
    w.own = 1; // 1c / 100 / 1.25 = 0.008 USD
    await handle({ uid: "boss", action: "key" }, deps(w));
    assert.ok(w.or.get("h1")!.limit! > 0);
    assert.ok(!w.patches.some((p) => p.limitUsd === 0));
    assert.ok(w.createdLimits.every((l) => l > 0));
  });

  await test("a disabled personal key is re-enabled on key", async () => {
    const w = world({ crew: false, own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.ownKey!.disabled = true;
    w.or.get("h1")!.disabled = true;
    w.or.get("h1")!.usage = 1;
    w.or.get("h1")!.limit = 1;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 200);
    assert.equal(w.or.get("h1")!.disabled, false);
    assert.equal(w.ownKey!.disabled, false);
    assert.equal(w.created, 1, "the same key is reused");
    // enabled with the limit clamped to usage in that one call
    assert.deepEqual(w.patches[0], { hash: "h1", disabled: false, limitUsd: 1 });
  });

  await test("a personal key deleted at OpenRouter is replaced", async () => {
    const w = world({ crew: false, own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.gone = true;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal((r.body as { personal: { key: string } }).personal.key, "sk-or-2");
    assert.equal(w.or.get("h1")!.disabled, true);
  });

  await test("a personal key whose save fails is disabled, not left live", async () => {
    const w = world({ crew: false, own: 1000, ownSaveFails: true });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 502);
    assert.equal(w.or.get("h1")!.disabled, true);
    assert.equal(w.ownLease, null, "lease released");
  });

  await test("the personal part stops before raising a limit once the deadline passed", async () => {
    const w = world({ crew: false, own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.ownKey!.disabled = true;
    w.or.get("h1")!.disabled = true;
    w.clockStepMs = 16000; // enabling the key takes the clock past the 15 s deadline
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "Try again in a moment." });
    assert.equal(w.or.get("h1")!.limit, LIMIT_FLOOR_USD, "left clamped to usage: the raise never went out");
    assert.equal(w.ownLease, null, "lease released");
  });

  await test("the personal lease being held answers busy", async () => {
    const w = world({ crew: false, own: 1000, ownLease: "someone" });
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "Try again in a moment." });
  });

  await test("status adds own and keeps the crew fields", async () => {
    const w = world({ own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h2")!.usage = 2; // own key: 250c spent
    const r = await handle({ uid: "kit", action: "status" }, deps(w));
    assert.deepEqual(r.body, {
      balanceCents: 2000, remainingCents: 2000, markup: 1.25,
      own: { balanceCents: 1000, remainingCents: 750, spentCents: 250 },
    });
  });

  await test("status for own credits only has no crew fields", async () => {
    const w = world({ crew: false, own: 1000 });
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.deepEqual(r.body, { markup: 1.25, own: { balanceCents: 1000, remainingCents: 1000, spentCents: 0 } });
    assert.equal(w.created, 0, "status never creates a key");
  });

  await test("own spentCents is this month's spend", async () => {
    const w = world({ crew: false, own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.or.get("h1")!.usage = 2;
    w.now = new Date("2027-01-02T10:00:00Z");
    const r = await handle({ uid: "boss", action: "status" }, deps(w));
    const own = (r.body as { own: { spentCents: number; remainingCents: number } }).own;
    assert.equal(own.spentCents, 0, "a new month starts at the current usage");
    assert.equal(own.remainingCents, 750, "but the balance still reflects all spend");
    assert.equal(w.ownKey!.month, "2027-01");
    w.or.get("h1")!.usage = 3;
    const later = await handle({ uid: "boss", action: "status" }, deps(w));
    assert.equal((later.body as { own: { spentCents: number } }).own.spentCents, 125);
  });

  await test("a refund to nothing disables the personal key", async () => {
    const w = world({ crew: false, own: 1000 });
    await handle({ uid: "boss", action: "key" }, deps(w));
    w.own = 0;
    const r = await handle({ uid: "boss", action: "key" }, deps(w));
    assert.equal(r.status, 403);
    assert.deepEqual(r.body, { error: "Buy Clowder credits to use them." });
    assert.equal(w.or.get("h1")!.disabled, true);
    assert.equal(w.ownKey!.disabled, true);
  });

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall credits checks passed");
}
void main();
