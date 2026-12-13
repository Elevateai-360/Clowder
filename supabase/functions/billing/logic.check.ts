/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { handle, type BillingDeps, type BillingState, type Unapplied } from "./logic.ts";
import type { PaddleConfig, PaddleItem, PaddleSub, PaddleTxn } from "../_shared/paddle.ts";

const CREW = "11111111-1111-4111-8111-111111111111";
const BOSS = "22222222-2222-4222-8222-222222222222";
const KIT = "33333333-3333-4333-8333-333333333333";
const cfg: PaddleConfig = { apiBase: "x", apiKey: "k", prices: { plan: "pri_plan", seat: "pri_seat", pack10: "pri_10", pack25: "pri_25" } };

type World = {
  state: BillingState;
  unapplied: Unapplied[];
  txns: Map<string, PaddleTxn>;
  subs: Map<string, PaddleSub>;
  created: { items: PaddleItem[]; customData: Record<string, unknown>; customerId?: string }[];
  recorded: { txn: string; kind: string; uid: string; crew: string | null; pack: number | null; seats: number | null }[];
  updates: { sub: string; items: PaddleItem[] }[];
  portals: { customer: string; subs: string[] }[];
  grants: string[];
  subsApplied: string[];
  failTxn: Set<string>;
  setup: boolean;
};

function captainState(over: Partial<BillingState> = {}): BillingState {
  return {
    crew_id: CREW, role: "owner", seats: 2, members: 2,
    subscription: null, comped: false, paddle_customer_id: null, ...over,
  };
}

function world(over: Partial<World> = {}): World {
  return {
    state: captainState(), unapplied: [], txns: new Map(), subs: new Map(), created: [], recorded: [], updates: [],
    portals: [], grants: [], subsApplied: [], failTxn: new Set(), setup: true, ...over,
  };
}

const liveSub = { paddle_subscription_id: "sub_1", status: "active", seats: 3 };

function deps(w: World): BillingDeps {
  if (!w.setup) return { setup: null, db: null as never };
  const paddle = {
    createTransaction: async (items: PaddleItem[], customData: Record<string, unknown>, customerId?: string) => {
      w.created.push({ items, customData, customerId });
      return { id: `txn_${w.created.length}`, checkoutUrl: `https://pay.example/txn_${w.created.length}` };
    },
    getTransaction: async (id: string) => {
      if (w.failTxn.has(id)) throw new Error("paddle down");
      return w.txns.get(id) ?? null;
    },
    getSubscription: async (id: string) => w.subs.get(id) ?? null,
    updateItems: async (sub: string, items: PaddleItem[]) => { w.updates.push({ sub, items }); },
    portalUrl: async (customer: string, subs: string[]) => { w.portals.push({ customer, subs }); return "https://portal.example/x"; },
  };
  const apply = {
    cfg,
    markup: 1.25,
    paddle,
    openrouter: {} as never,
    db: {
      grant: async (a: { txn: string }) => { if (w.grants.includes(a.txn)) return "duplicate" as const; w.grants.push(a.txn); return "user" as const; },
      subscription: async (a: { sub: string }) => { w.subsApplied.push(a.sub); return "applied" as const; },
      crewForSubscription: async () => null,
    } as never,
  };
  return {
    setup: { cfg, paddle, apply },
    db: {
      state: async () => w.state,
      recordCheckout: async (a) => { w.recorded.push(a); },
      unapplied: async () => w.unapplied,
    },
  };
}

let failures = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n    ", (e as Error).message); }
}

const call = (w: World, uid: string, body: unknown) => handle({ uid, body }, deps(w));
const err = (r: { body: unknown }) => (r.body as { error: string }).error;

async function main() {
  await test("missing Paddle config answers 503", async () => {
    const w = world({ setup: false });
    const r = await call(w, BOSS, { action: "portal" });
    assert.equal(r.status, 503);
    assert.equal(err(r), "Payments aren't set up yet.");
  });

  await test("an unknown action is refused", async () => {
    const r = await call(world(), BOSS, { action: "nope" });
    assert.equal(r.status, 400);
    const r2 = await call(world(), BOSS, null);
    assert.equal(r2.status, 400);
  });

  await test("a crewmate cannot start the plan", async () => {
    const w = world({ state: captainState({ role: "member" }) });
    const r = await call(w, KIT, { action: "checkout", item: "crew_plan", seats: 3 });
    assert.equal(r.status, 403);
    assert.equal(err(r), "Only the captain can do that.");
    assert.equal(w.created.length, 0);
  });

  await test("someone with no crew cannot start the plan", async () => {
    const w = world({ state: { crew_id: null, paddle_customer_id: null } });
    const r = await call(w, KIT, { action: "checkout", item: "crew_plan", seats: 2 });
    assert.equal(r.status, 403);
    assert.equal(err(r), "Only the captain can do that.");
  });

  await test("a comped crew is refused the plan", async () => {
    const w = world({ state: captainState({ comped: true, seats: 5 }) });
    const r = await call(w, BOSS, { action: "checkout", item: "crew_plan", seats: 5 });
    assert.equal(r.status, 403);
    assert.equal(err(r), "This crew's plan is set up by Clowder. Contact us to change it.");
  });

  await test("a crew with a live subscription is refused the plan again", async () => {
    const w = world({ state: captainState({ subscription: liveSub }) });
    const r = await call(w, BOSS, { action: "checkout", item: "crew_plan", seats: 3 });
    assert.equal(r.status, 409);
    assert.equal(err(r), "Your crew already has the Crew plan.");
  });

  await test("a canceled subscription can be replaced", async () => {
    const w = world({ state: captainState({ subscription: { ...liveSub, status: "canceled" } }) });
    const r = await call(w, BOSS, { action: "checkout", item: "crew_plan", seats: 2 });
    assert.equal(r.status, 200);
  });

  await test("too few seats gives the exact message", async () => {
    const w = world({ state: captainState({ members: 3 }) });
    const r = await call(w, BOSS, { action: "checkout", item: "crew_plan", seats: 2 });
    assert.equal(r.status, 400);
    assert.equal(err(r), "Pick at least 3 seats: one for everyone in the crew.");
    const one = await call(world(), BOSS, { action: "checkout", item: "crew_plan", seats: 1 });
    assert.equal(err(one), "Pick at least 2 seats: one for everyone in the crew.");
    const frac = await call(world(), BOSS, { action: "checkout", item: "crew_plan", seats: 2.5 });
    assert.equal(frac.status, 400);
  });

  await test("crew_plan with 4 seats: plan x1 and seat x2, recorded, customer passed", async () => {
    const w = world({ state: captainState({ members: 3, paddle_customer_id: "ctm_9" }) });
    const r = await call(w, BOSS, { action: "checkout", item: "crew_plan", seats: 4 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { url: "https://pay.example/txn_1" });
    assert.deepEqual(w.created[0].items, [{ priceId: "pri_plan", quantity: 1 }, { priceId: "pri_seat", quantity: 2 }]);
    assert.deepEqual(w.created[0].customData, { kind: "crew_plan", user_id: BOSS, crew_id: CREW });
    assert.equal(w.created[0].customerId, "ctm_9");
    assert.deepEqual(w.recorded, [{ txn: "txn_1", kind: "crew_plan", uid: BOSS, crew: CREW, pack: null, seats: 4 }]);
  });

  await test("crew_plan with 2 seats leaves out the seat item", async () => {
    const w = world();
    await call(w, BOSS, { action: "checkout", item: "crew_plan", seats: 2 });
    assert.deepEqual(w.created[0].items, [{ priceId: "pri_plan", quantity: 1 }]);
    assert.equal(w.created[0].customerId, undefined);
  });

  await test("crew_credits needs the captain and a live plan or a comped crew", async () => {
    const lapsed = world();
    const r = await call(lapsed, BOSS, { action: "checkout", item: "crew_credits", pack: 10 });
    assert.equal(r.status, 409);
    assert.equal(err(r), "Start the Crew plan first.");
    const canceled = world({ state: captainState({ subscription: { ...liveSub, status: "canceled" } }) });
    assert.equal(err(await call(canceled, BOSS, { action: "checkout", item: "crew_credits", pack: 10 })), "Start the Crew plan first.");
    const mate = world({ state: captainState({ role: "member", subscription: liveSub }) });
    assert.equal(err(await call(mate, KIT, { action: "checkout", item: "crew_credits", pack: 10 })), "Only the captain can do that.");

    const live = world({ state: captainState({ subscription: liveSub }) });
    const ok = await call(live, BOSS, { action: "checkout", item: "crew_credits", pack: 25 });
    assert.equal(ok.status, 200);
    assert.deepEqual(live.created[0].items, [{ priceId: "pri_25", quantity: 1 }]);
    assert.deepEqual(live.created[0].customData, { kind: "crew_credits", user_id: BOSS, crew_id: CREW });
    assert.deepEqual(live.recorded[0], { txn: "txn_1", kind: "crew_credits", uid: BOSS, crew: CREW, pack: 25, seats: null });

    const comped = world({ state: captainState({ comped: true }) });
    assert.equal((await call(comped, BOSS, { action: "checkout", item: "crew_credits", pack: 10 })).status, 200);
  });

  await test("my_credits is open to anyone signed in, and only packs 10 and 25", async () => {
    const w = world({ state: { crew_id: null, paddle_customer_id: null } });
    const r = await call(w, KIT, { action: "checkout", item: "my_credits", pack: 10 });
    assert.equal(r.status, 200);
    assert.deepEqual(w.created[0].items, [{ priceId: "pri_10", quantity: 1 }]);
    assert.deepEqual(w.created[0].customData, { kind: "my_credits", user_id: KIT });
    assert.deepEqual(w.recorded[0], { txn: "txn_1", kind: "my_credits", uid: KIT, crew: null, pack: 10, seats: null });

    for (const pack of [5, 0, 10.5, "10", undefined, null]) {
      const bad = world();
      const b = await call(bad, BOSS, { action: "checkout", item: "my_credits", pack });
      assert.equal(b.status, 400, String(pack));
      assert.equal(err(b), "Unknown pack.");
      assert.equal(bad.created.length, 0);
    }
  });

  await test("seats: captain with a live subscription only", async () => {
    const mate = world({ state: captainState({ role: "member", subscription: liveSub }) });
    assert.equal(err(await call(mate, KIT, { action: "seats", seats: 4 })), "Only the captain can do that.");
    const none = world();
    assert.equal(err(await call(none, BOSS, { action: "seats", seats: 4 })), "Start the Crew plan first.");
    assert.equal(none.updates.length, 0);
    const comped = world({ state: captainState({ comped: true, members: 2 }) });
    const c = await call(comped, BOSS, { action: "seats", seats: 4 });
    assert.equal(c.status, 403);
    assert.equal(err(c), "This crew's plan is set up by Clowder. Contact us to change it.");
    assert.equal(comped.updates.length, 0);
  });

  await test("seats: fewer than members, or fewer than 2, is refused", async () => {
    const w = world({ state: captainState({ members: 3, subscription: liveSub }) });
    const r = await call(w, BOSS, { action: "seats", seats: 2 });
    assert.equal(r.status, 400);
    assert.equal(err(r), "Remove a crewmate first.");
    const solo = world({ state: captainState({ members: 1, subscription: liveSub }) });
    const one = await call(solo, BOSS, { action: "seats", seats: 1 });
    assert.equal(one.status, 400);
    assert.equal(err(one), "Pick at least 2 seats: one for everyone in the crew.");
    assert.equal(w.updates.length + solo.updates.length, 0);
  });

  await test("seats: sends plan x1 plus seat x(n-2), leaving out zero, writes nothing locally", async () => {
    const w = world({ state: captainState({ members: 3, subscription: liveSub }) });
    const r = await call(w, BOSS, { action: "seats", seats: 5 });
    assert.deepEqual(r.body, { ok: true });
    assert.deepEqual(w.updates, [{ sub: "sub_1", items: [{ priceId: "pri_plan", quantity: 1 }, { priceId: "pri_seat", quantity: 3 }] }]);
    const w2 = world({ state: captainState({ members: 2, subscription: liveSub }) });
    await call(w2, BOSS, { action: "seats", seats: 2 });
    assert.deepEqual(w2.updates[0].items, [{ priceId: "pri_plan", quantity: 1 }]);
    assert.equal(w.recorded.length + w.grants.length + w.subsApplied.length, 0);
  });

  await test("portal: no customer is a 400; the captain's subscription is passed along", async () => {
    const none = world();
    const r = await call(none, BOSS, { action: "portal" });
    assert.equal(r.status, 400);
    assert.equal(err(r), "Nothing to manage yet.");

    const cap = world({ state: captainState({ subscription: liveSub, paddle_customer_id: "ctm_1" }) });
    const ok = await call(cap, BOSS, { action: "portal" });
    assert.deepEqual(ok.body, { url: "https://portal.example/x" });
    assert.deepEqual(cap.portals, [{ customer: "ctm_1", subs: ["sub_1"] }]);

    const mate = world({ state: captainState({ role: "member", subscription: liveSub, paddle_customer_id: "ctm_2" }) });
    await call(mate, KIT, { action: "portal" });
    assert.deepEqual(mate.portals, [{ customer: "ctm_2", subs: [] }]);

    const ended = world({ state: captainState({ subscription: { ...liveSub, status: "canceled" }, paddle_customer_id: "ctm_1" }) });
    await call(ended, BOSS, { action: "portal" });
    assert.deepEqual(ended.portals, [{ customer: "ctm_1", subs: [] }], "a canceled subscription is not passed");
  });

  const packTxn = (id: string, status: string): PaddleTxn => ({
    id, status, origin: "api", subscriptionId: null, customerId: "ctm_1",
    customData: { kind: "my_credits", user_id: BOSS }, priceIds: ["pri_10"], totalCents: 1000,
  });
  const row = (id: string, kind: string): Unapplied => ({ paddle_transaction_id: id, kind, user_id: BOSS, crew_id: null });

  await test("status applies a completed unapplied pack once and skips a ready one", async () => {
    const w = world({ unapplied: [row("txn_a", "my_credits"), row("txn_b", "my_credits")] });
    w.txns.set("txn_a", packTxn("txn_a", "completed"));
    w.txns.set("txn_b", packTxn("txn_b", "ready"));
    const r = await call(w, BOSS, { action: "status" });
    assert.deepEqual(r.body, { applied: 1 });
    assert.deepEqual(w.grants, ["txn_a"]);
    const again = await call(w, BOSS, { action: "status" });
    assert.deepEqual(again.body, { applied: 0 }, "the second pass finds it a duplicate");
    assert.deepEqual(w.grants, ["txn_a"]);
  });

  await test("status skips a failing row and carries on", async () => {
    const w = world({ unapplied: [row("txn_a", "my_credits"), row("txn_b", "my_credits")] });
    w.txns.set("txn_a", packTxn("txn_a", "completed"));
    w.txns.set("txn_b", packTxn("txn_b", "completed"));
    w.failTxn.add("txn_a");
    const r = await call(w, BOSS, { action: "status" });
    assert.deepEqual(r.body, { applied: 1 });
    assert.deepEqual(w.grants, ["txn_b"]);
  });

  await test("status for a crew plan also applies the subscription", async () => {
    const w = world({ unapplied: [row("txn_p", "crew_plan")] });
    w.txns.set("txn_p", {
      id: "txn_p", status: "completed", origin: "api", subscriptionId: "sub_1", customerId: "ctm_1",
      customData: { kind: "crew_plan", user_id: BOSS, crew_id: CREW }, priceIds: ["pri_plan"], totalCents: 2900,
    });
    w.subs.set("sub_1", { id: "sub_1", status: "active", customerId: "ctm_1", customData: { crew_id: CREW }, seats: 2, periodEnd: null, cancelAtPeriodEnd: false, updatedAt: "2026-12-13T10:00:00Z" });
    const r = await call(w, BOSS, { action: "status" });
    assert.deepEqual(r.body, { applied: 1 });
    assert.deepEqual(w.subsApplied, ["sub_1"]);
  });

  await test("an unexpected failure answers the generic message", async () => {
    const w = world();
    const d = deps(w);
    d.setup!.paddle.createTransaction = async () => { throw new Error("boom"); };
    const r = await handle({ uid: BOSS, body: { action: "checkout", item: "my_credits", pack: 10 } }, d);
    assert.equal(r.status, 502);
    assert.equal(err(r), "Something went wrong. Try again in a moment.");
  });

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall billing checks passed");
}
main();
