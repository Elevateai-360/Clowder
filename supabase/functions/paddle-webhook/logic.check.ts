/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { handleWebhook, type WebhookDeps } from "./logic.ts";
import type { PaddleConfig, PaddleTxn } from "../_shared/paddle.ts";

const SECRET = "whsec_test";
const NOW = 1_800_000_000_000;
const UID = "11111111-1111-4111-8111-111111111111";
const CREW = "22222222-2222-4222-8222-222222222222";
const cfg: PaddleConfig = { apiBase: "x", apiKey: "k", prices: { plan: "pri_plan", seat: "pri_seat", pack10: "pri_10", pack25: "pri_25" } };

async function sign(body: string): Promise<string> {
  const ts = String(Math.floor(NOW / 1000));
  const key = await globalThis.crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await globalThis.crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}:${body}`));
  return `ts=${ts};h1=${Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

type World = {
  calls: string[];
  grants: { txn: string; kind: string; cents: number; crew: string | null; uid: string | null }[];
  done: Set<string>;
  seenTxn: Set<string>;
  subs: Map<string, string>; // sub -> last occurred_at
  subCrew: Map<string, string>;
  txns: Map<string, PaddleTxn>;
  grantFor: Map<string, { pool: "crew" | "user"; id: string; cents: number }>;
  pool: { granted_cents: number; keys: { user_id: string; key_hash: string; disabled: boolean }[] };
  usage: Record<string, number>;
  refunds: { adj: string; txn: string; cents: number }[];
  orUpdates: { hash: string; patch: unknown }[];
  disabled: string[];
  throwOn: string | null;
};

function world(): World {
  return {
    calls: [], grants: [], done: new Set(), seenTxn: new Set(), subs: new Map(), subCrew: new Map(), txns: new Map(),
    grantFor: new Map(), pool: { granted_cents: 0, keys: [] }, usage: {}, refunds: [], orUpdates: [], disabled: [], throwOn: null,
  };
}

function deps(w: World): WebhookDeps {
  const hit = (n: string) => {
    w.calls.push(n);
    if (w.throwOn === n) throw new Error(`${n} boom`);
  };
  return {
    secret: SECRET,
    nowMs: NOW,
    cfg,
    markup: 1.25,
    eventDone: async (id) => (hit("eventDone"), w.done.has(id)),
    markEvent: async (id) => { hit("markEvent"); w.done.add(id); },
    paddle: {
      getTransaction: async (id) => w.txns.get(id) ?? null,
    } as WebhookDeps["paddle"],
    openrouter: {
      get: async (hash: string) => ({ usageUsd: w.usage[hash] ?? 0, limitUsd: null, disabled: false }),
      update: async (hash: string, patch: unknown) => { w.orUpdates.push({ hash, patch }); },
    } as unknown as WebhookDeps["openrouter"],
    db: {
      grant: async (a) => {
        hit("grant");
        if (w.seenTxn.has(a.txn)) return "duplicate";
        w.seenTxn.add(a.txn);
        w.grants.push({ txn: a.txn, kind: a.kind, cents: a.cents, crew: a.crew, uid: a.uid });
        return a.kind === "my_credits" ? "user" : "crew";
      },
      subscription: async (a) => {
        hit("subscription");
        const last = w.subs.get(a.sub);
        if (last && a.occurredAt <= last) return "stale";
        w.subs.set(a.sub, a.occurredAt);
        return "applied";
      },
      crewForSubscription: async (sub) => (hit("crewForSubscription"), w.subCrew.get(sub) ?? null),
      grantForTxn: async (txn) => w.grantFor.get(txn) ?? null,
      pool: async () => w.pool,
      setKeyDisabled: async (_p, _i, uid) => { w.disabled.push(uid); },
      refund: async (adj, txn, cents) => { w.refunds.push({ adj, txn, cents }); return cents; },
    },
  };
}

async function send(w: World, event: Record<string, unknown>, opts: { body?: string; signature?: string | null } = {}) {
  const body = opts.body ?? JSON.stringify(event);
  const signature = opts.signature === undefined ? await sign(body) : opts.signature;
  return await handleWebhook({ rawBody: body, signature }, deps(w));
}

function txnEvent(id: string, txn: string, over: Record<string, unknown> = {}, priceId = "pri_10") {
  return {
    event_id: id,
    event_type: "transaction.completed",
    occurred_at: "2026-12-13T10:00:00Z",
    data: {
      id: txn, status: "completed", origin: "api", customer_id: "ctm_1", subscription_id: null,
      custom_data: { kind: "my_credits", user_id: UID }, items: [{ price: { id: priceId }, quantity: 1 }],
      details: { totals: { grand_total: "1000" } }, ...over,
    },
  };
}

async function checkPacks() {
  const w = world();
  let r = await send(w, txnEvent("evt_1", "txn_1"));
  assert.equal(r.status, 200);
  assert.deepEqual(w.grants, [{ txn: "txn_1", kind: "my_credits", cents: 1000, crew: null, uid: UID }]);
  assert.ok(w.done.has("evt_1"));

  // same event id again: nothing applied
  r = await send(w, txnEvent("evt_1", "txn_1"));
  assert.equal(r.status, 200);
  assert.equal(w.grants.length, 1);
  assert.equal(w.calls.filter((c) => c === "grant").length, 1);

  // same txn under a new event id: db says duplicate, still 200 and marked
  r = await send(w, txnEvent("evt_2", "txn_1"));
  assert.equal(r.status, 200);
  assert.equal(w.grants.length, 1);
  assert.ok(w.done.has("evt_2"));

  // crew pack, $25
  await send(w, txnEvent("evt_3", "txn_3", { custom_data: { kind: "crew_credits", user_id: UID, crew_id: CREW } }, "pri_25"));
  assert.deepEqual(w.grants[1], { txn: "txn_3", kind: "crew_credits", cents: 2500, crew: CREW, uid: UID });

  // unknown pack price: 200, nothing granted
  const w2 = world();
  r = await send(w2, txnEvent("evt_4", "txn_4", {}, "pri_other"));
  assert.equal(r.status, 200);
  assert.equal(w2.grants.length, 0);

  // not completed: nothing
  r = await send(w2, txnEvent("evt_5", "txn_5", { status: "billed" }));
  assert.equal(r.status, 200);
  assert.equal(w2.grants.length, 0);
}

async function checkPlan() {
  // first payment arrives before any subscription row: crew from custom_data
  const w = world();
  let r = await send(w, txnEvent("e1", "txn_p1", {
    origin: "api", subscription_id: "sub_1", custom_data: { kind: "crew_plan", user_id: UID, crew_id: CREW },
  }, "pri_plan"));
  assert.equal(r.status, 200);
  assert.deepEqual(w.grants, [{ txn: "txn_p1", kind: "crew_plan", cents: 1000, crew: CREW, uid: UID }]);

  // renewal: crew from the subscription row
  w.subCrew.set("sub_1", CREW);
  await send(w, txnEvent("e2", "txn_p2", {
    origin: "subscription_recurring", subscription_id: "sub_1", custom_data: { user_id: UID },
  }, "pri_plan"));
  assert.equal(w.grants.length, 2);
  assert.equal(w.grants[1].crew, CREW);
  assert.equal(w.grants[1].cents, 1000);

  // a renewal with no custom_data at all still credits the crew
  await send(w, txnEvent("e2b", "txn_p2b", { origin: "subscription_recurring", subscription_id: "sub_1", custom_data: null }, "pri_plan"));
  assert.equal(w.grants.length, 3);
  assert.deepEqual(w.grants[2], { txn: "txn_p2b", kind: "crew_plan", cents: 1000, crew: CREW, uid: null });

  // the later subscription.created adds nothing to credits
  r = await send(w, { event_id: "e3", event_type: "subscription.created", occurred_at: "2026-12-13T10:00:01Z", data: { id: "sub_1", status: "active", customer_id: "ctm_1", custom_data: { crew_id: CREW }, items: [{ price: { id: "pri_plan" }, quantity: 1 }] } });
  assert.equal(r.status, 200);
  assert.equal(w.grants.length, 3);

  // subscription_update: nothing
  const w2 = world();
  await send(w2, txnEvent("e4", "txn_p3", { origin: "subscription_update", subscription_id: "sub_1" }, "pri_plan"));
  assert.equal(w2.grants.length, 0);
  assert.equal(w2.calls.includes("grant"), false);

  // plan payment with no crew anywhere: 200, nothing granted
  const w3 = world();
  r = await send(w3, txnEvent("e5", "txn_p4", { origin: "api", subscription_id: "sub_9", custom_data: { user_id: UID } }, "pri_plan"));
  assert.equal(r.status, 200);
  assert.equal(w3.grants.length, 0);

  // an `api` plan payment (what our billing function creates): +1000 to the crew
  const w4 = world();
  r = await send(w4, txnEvent("e6", "txn_p6", {
    origin: "api", subscription_id: "sub_4", custom_data: { kind: "crew_plan", user_id: UID, crew_id: CREW },
  }, "pri_plan"));
  assert.equal(r.status, 200);
  assert.deepEqual(w4.grants, [{ txn: "txn_p6", kind: "crew_plan", cents: 1000, crew: CREW, uid: UID }]);

  // a renewal whose subscription isn't ours (e.g. a 'conflict' duplicate): nothing, even with crew_id in custom_data
  const w5 = world();
  r = await send(w5, txnEvent("e7", "txn_p7", {
    origin: "subscription_recurring", subscription_id: "sub_dup", custom_data: { kind: "crew_plan", user_id: UID, crew_id: CREW },
  }, "pri_plan"));
  assert.equal(r.status, 200);
  assert.equal(w5.grants.length, 0);

  // origin api with a subscription but no plan price: not a plan grant
  const w6 = world();
  w6.subCrew.set("sub_1", CREW);
  r = await send(w6, txnEvent("e8", "txn_p8", { origin: "api", subscription_id: "sub_1", custom_data: { kind: "crew_plan", user_id: UID, crew_id: CREW } }, "pri_seat"));
  assert.equal(r.status, 200);
  assert.equal(w6.grants.length, 0);
  assert.equal(w6.calls.includes("grant"), false);
}

async function checkSubscriptions() {
  const w = world();
  const ev = (id: string, at: string) => ({ event_id: id, event_type: "subscription.updated", occurred_at: at, data: { id: "sub_1", status: "active", customer_id: "ctm_1", custom_data: { crew_id: CREW }, items: [] } });
  let r = await send(w, ev("s1", "2026-12-13T10:00:00Z"));
  assert.equal(r.status, 200);
  r = await send(w, ev("s2", "2026-12-13T09:00:00Z")); // older: stale
  assert.equal(r.status, 200);
  assert.equal(w.subs.get("sub_1"), "2026-12-13T10:00:00Z");
  assert.ok(w.done.has("s2"));
}

async function checkRefunds() {
  const adj = (id: string, txn: string, total: string, over: Record<string, unknown> = {}) => ({
    event_id: id, event_type: "adjustment.created", occurred_at: "2026-12-13T11:00:00Z",
    data: { id: `adj_${id}`, action: "refund", status: "approved", transaction_id: txn, totals: { total }, ...over },
  });

  // full refund of a $25 pack with $3 left: used 22 -> spent = ceil(17.6*1.25*100)=2200 -> 300 left
  const w = world();
  w.txns.set("txn_r", { id: "txn_r", status: "completed", origin: "api", subscriptionId: null, customerId: null, customData: null, priceIds: [], totalCents: 2500 });
  w.grantFor.set("txn_r", { pool: "user", id: UID, cents: 2500 });
  w.pool = { granted_cents: 2500, keys: [{ user_id: UID, key_hash: "h1", disabled: false }, { user_id: "u2", key_hash: "h2", disabled: true }] };
  w.usage = { h1: 17.6 };
  let r = await send(w, adj("a1", "txn_r", "2500"));
  assert.equal(r.status, 200);
  assert.deepEqual(w.refunds, [{ adj: "adj_a1", txn: "txn_r", cents: 300 }]);
  assert.deepEqual(w.orUpdates, [{ hash: "h1", patch: { disabled: true, limitUsd: 17.6 } }]);
  assert.deepEqual(w.disabled, [UID]);

  // half refund with plenty left: 1250
  const w2 = world();
  w2.txns.set("txn_r", { id: "txn_r", status: "completed", origin: "api", subscriptionId: null, customerId: null, customData: null, priceIds: [], totalCents: 2500 });
  w2.grantFor.set("txn_r", { pool: "crew", id: CREW, cents: 2500 });
  w2.pool = { granted_cents: 2500, keys: [{ user_id: UID, key_hash: "h1", disabled: false }] };
  r = await send(w2, adj("a2", "txn_r", "1250"));
  assert.equal(r.status, 200);
  assert.equal(w2.refunds[0].cents, 1250);
  assert.deepEqual(w2.orUpdates, [{ hash: "h1", patch: { disabled: true, limitUsd: 0.0001 } }]);

  // unknown txn: removes 0, 200
  const w3 = world();
  r = await send(w3, adj("a3", "txn_none", "1000"));
  assert.equal(r.status, 200);
  assert.equal(w3.refunds.length, 0);

  // not an approved refund: nothing
  r = await send(w2, adj("a4", "txn_r", "1250", { status: "pending_approval" }));
  assert.equal(r.status, 200);
  assert.equal(w2.refunds.length, 1);
}

async function checkFailures() {
  const w = world();
  w.throwOn = "grant";
  let r = await send(w, txnEvent("f1", "txn_f"));
  assert.equal(r.status, 500);
  assert.equal(w.done.has("f1"), false);
  assert.equal(w.calls.includes("markEvent"), false);

  // bad signature, missing header, tampered body: 400, db never called
  const w2 = world();
  const body = JSON.stringify(txnEvent("f2", "txn_f2"));
  r = await send(w2, JSON.parse(body), { signature: "ts=1;h1=deadbeef" });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: "Bad signature." });
  r = await send(w2, JSON.parse(body), { signature: null });
  assert.equal(r.status, 400);
  const sig = await sign(body);
  r = await send(w2, JSON.parse(body), { body: body.replace("txn_f2", "txn_xx"), signature: sig });
  assert.equal(r.status, 400);
  assert.equal(w2.calls.length, 0);

  // signed but unparsable
  r = await send(w2, {}, { body: "not json", signature: await sign("not json") });
  assert.equal(r.status, 400);
  assert.equal(w2.calls.length, 0);

  // unknown event type: 200, not marked-required but harmless
  r = await send(w2, { event_id: "f3", event_type: "customer.created", occurred_at: "x", data: {} });
  assert.equal(r.status, 200);
  assert.equal(w2.grants.length, 0);
}

(async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    await checkPacks();
    await checkPlan();
    await checkSubscriptions();
    await checkRefunds();
    await checkFailures();
  } finally {
    console.error = quiet;
  }
  console.log("paddle-webhook checks: all passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
