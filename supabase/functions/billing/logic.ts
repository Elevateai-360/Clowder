// Pure rules for the `billing` Edge Function: what a signed-in person may buy or change, and the
// recovery of payments the webhook missed. No Deno or npm imports. index.ts supplies the real database
// and Paddle. Who and what is credited is decided later by the webhook from the custom_data written here.

import { applySubscription, applyTransaction, type ApplyDeps } from "../_shared/apply.ts";
import type { Paddle, PaddleConfig, PaddleItem } from "../_shared/paddle.ts";

export type BillingState = {
  crew_id: string | null;
  role?: string;
  seats?: number;
  /** A count of the crew's members. */
  members?: number;
  subscription?: { paddle_subscription_id: string; status: string; seats: number } | null;
  comped?: boolean;
  paddle_customer_id: string | null;
};

export type Unapplied = { paddle_transaction_id: string; kind: string; user_id: string; crew_id: string | null };

export type BillingDeps = {
  /** null when any Paddle secret is missing. */
  setup: { cfg: PaddleConfig; paddle: Paddle; apply: ApplyDeps } | null;
  db: {
    state(uid: string): Promise<BillingState>;
    recordCheckout(a: { txn: string; kind: string; uid: string; crew: string | null; pack: number | null; seats: number | null }): Promise<void>;
    unapplied(uid: string): Promise<Unapplied[]>;
  };
};

export type Reply = { status: number; body: unknown };

const MSG_NOT_SET_UP = "Payments aren't set up yet.";
const MSG_CAPTAIN = "Only the captain can do that.";
const MSG_HAS_PLAN = "Your crew already has the Crew plan.";
const MSG_COMPED = "This crew's plan is set up by Clowder. Contact us to change it.";
const MSG_REMOVE = "Remove a crewmate first.";
const MSG_START_PLAN = "Start the Crew plan first.";
const MSG_PACK = "Unknown pack.";
const MSG_NOTHING = "Nothing to manage yet.";
const MSG_FAILED = "Something went wrong. Try again in a moment.";
const msgSeats = (n: number) => `Pick at least ${n} seats: one for everyone in the crew.`;

const refuse = (status: number, error: string): Reply => ({ status, body: { error } });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCaptain = (st: BillingState) => !!st.crew_id && st.role === "owner";
const live = (st: BillingState) => !!st.subscription && st.subscription.status !== "canceled";

/** The plan once, plus one seat item per member beyond the two the plan includes. */
function planItems(cfg: PaddleConfig, seats: number): PaddleItem[] {
  const items: PaddleItem[] = [{ priceId: cfg.prices.plan, quantity: 1 }];
  if (seats - 2 > 0) items.push({ priceId: cfg.prices.seat, quantity: seats - 2 });
  return items;
}

export async function handle(req: { uid: string; body: unknown }, deps: BillingDeps): Promise<Reply> {
  if (!deps.setup) return refuse(503, MSG_NOT_SET_UP);
  const setup = deps.setup;
  const body = isObj(req.body) ? req.body : {};
  try {
    switch (body.action) {
      case "checkout":
        return await checkout(req.uid, body, deps, setup);
      case "seats":
        return await seats(req.uid, body, deps, setup);
      case "portal":
        return await portal(req.uid, deps, setup);
      case "status":
        return await recover(req.uid, deps, setup);
      default:
        return refuse(400, "Unknown action.");
    }
  } catch (e) {
    // The step only: Paddle's errors carry no body, and nothing here holds a secret.
    console.error("billing:", e instanceof Error ? e.message : "unknown error");
    return refuse(502, MSG_FAILED);
  }
}

type Setup = NonNullable<BillingDeps["setup"]>;

async function checkout(uid: string, body: Record<string, unknown>, deps: BillingDeps, setup: Setup): Promise<Reply> {
  const item = body.item;
  if (item !== "crew_plan" && item !== "crew_credits" && item !== "my_credits") return refuse(400, "Unknown action.");

  let pack = 0;
  if (item !== "crew_plan") {
    if (body.pack !== 10 && body.pack !== 25) return refuse(400, MSG_PACK);
    pack = body.pack;
  }

  const st = await deps.db.state(uid);
  const { cfg, paddle } = setup;
  let items: PaddleItem[];
  let customData: Record<string, unknown>;
  let record: { crew: string | null; pack: number | null; seats: number | null };

  if (item === "crew_plan") {
    if (!isCaptain(st)) return refuse(403, MSG_CAPTAIN);
    if (st.comped) return refuse(403, MSG_COMPED);
    if (live(st)) return refuse(409, MSG_HAS_PLAN);
    const need = Math.max(2, st.members ?? 0);
    const want = body.seats;
    if (typeof want !== "number" || !Number.isInteger(want) || want < need) return refuse(400, msgSeats(need));
    items = planItems(cfg, want);
    customData = { kind: item, user_id: uid, crew_id: st.crew_id };
    record = { crew: st.crew_id, pack: null, seats: want };
  } else if (item === "crew_credits") {
    if (!isCaptain(st)) return refuse(403, MSG_CAPTAIN);
    if (!live(st) && !st.comped) return refuse(409, MSG_START_PLAN);
    items = [{ priceId: pack === 10 ? cfg.prices.pack10 : cfg.prices.pack25, quantity: 1 }];
    customData = { kind: item, user_id: uid, crew_id: st.crew_id };
    record = { crew: st.crew_id, pack, seats: null };
  } else {
    items = [{ priceId: pack === 10 ? cfg.prices.pack10 : cfg.prices.pack25, quantity: 1 }];
    customData = { kind: item, user_id: uid };
    record = { crew: null, pack, seats: null };
  }

  const made = await paddle.createTransaction(items, customData, st.paddle_customer_id ?? undefined);
  await deps.db.recordCheckout({ txn: made.id, kind: item, uid, ...record });
  return { status: 200, body: { url: made.checkoutUrl } };
}

async function seats(uid: string, body: Record<string, unknown>, deps: BillingDeps, setup: Setup): Promise<Reply> {
  const st = await deps.db.state(uid);
  if (!isCaptain(st)) return refuse(403, MSG_CAPTAIN);
  if (st.comped && !live(st)) return refuse(403, MSG_COMPED);
  if (!live(st) || !st.subscription) return refuse(409, MSG_START_PLAN);
  const want = body.seats;
  const members = st.members ?? 0;
  if (typeof want !== "number" || !Number.isInteger(want)) return refuse(400, msgSeats(Math.max(2, members)));
  if (want < members) return refuse(400, MSG_REMOVE);
  if (want < 2) return refuse(400, msgSeats(2));
  // Nothing is written here: the webhook applies the change when Paddle confirms it.
  await setup.paddle.updateItems(st.subscription.paddle_subscription_id, planItems(setup.cfg, want));
  return { status: 200, body: { ok: true } };
}

async function portal(uid: string, deps: BillingDeps, setup: Setup): Promise<Reply> {
  const st = await deps.db.state(uid);
  if (!st.paddle_customer_id) return refuse(400, MSG_NOTHING);
  // A canceled subscription has nothing left to manage; the portal still shows past payments.
  const subs = isCaptain(st) && live(st) && st.subscription ? [st.subscription.paddle_subscription_id] : [];
  return { status: 200, body: { url: await setup.paddle.portalUrl(st.paddle_customer_id, subs) } };
}

/** Applies payments Paddle completed but the webhook never delivered. A failing row is skipped. */
async function recover(uid: string, deps: BillingDeps, setup: Setup): Promise<Reply> {
  const rows = await deps.db.unapplied(uid);
  let applied = 0;
  for (const row of rows) {
    try {
      const txn = await setup.paddle.getTransaction(row.paddle_transaction_id);
      if (!txn || txn.status !== "completed") continue;
      let done = (await applyTransaction(txn, setup.apply)) === "granted";
      if (row.kind === "crew_plan" && txn.subscriptionId) {
        const sub = await setup.paddle.getSubscription(txn.subscriptionId);
        if (sub && (await applySubscription(sub, sub.updatedAt, setup.apply)) === "applied") done = true;
      }
      if (done) applied++;
    } catch (e) {
      console.error("billing: recovery skipped a payment:", e instanceof Error ? e.message : "unknown error");
    }
  }
  return { status: 200, body: { applied } };
}
