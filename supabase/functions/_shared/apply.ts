// Applies Paddle payments, subscriptions and refunds to our own tables. Pure: every effect goes
// through ApplyDeps, so the checks can run under Node with fakes. Who and what is credited comes
// only from custom_data written by the `billing` function, or from our own tables.

import { sendableLimit, spentCents, type Deps } from "../credits/logic.ts";
import type { Paddle, PaddleConfig, PaddleSub, PaddleTxn } from "./paddle.ts";

export type Pool = "crew" | "user";

export type ApplyDeps = {
  db: {
    grant(a: { txn: string; kind: string; uid: string | null; crew: string | null; cents: number; customer: string | null }): Promise<"crew" | "user" | "duplicate" | "no_target">;
    subscription(a: {
      sub: string;
      crew: string | null;
      customer: string | null;
      status: string;
      seats: number;
      periodEnd: string | null;
      cancelAtPeriodEnd: boolean;
      occurredAt: string;
    }): Promise<"applied" | "stale" | "conflict" | "no_crew">;
    crewForSubscription(sub: string): Promise<string | null>;
    grantForTxn(txn: string): Promise<{ pool: Pool; id: string; cents: number } | null>;
    pool(pool: Pool, id: string): Promise<{ granted_cents: number; keys: { user_id: string; key_hash: string; disabled: boolean }[] }>;
    setKeyDisabled(pool: Pool, id: string, uid: string): Promise<void>;
    refund(adjustment: string, txn: string, cents: number): Promise<number>;
  };
  openrouter: Deps["openrouter"];
  paddle: Paddle;
  cfg: PaddleConfig;
  markup: number;
};

export const PLAN_MONTHLY_CENTS = 1000;
// Paddle origins of a Crew plan billing period: the first payment is a transaction our billing
// function created (`api`; `web` if it was ever paid through a Paddle-hosted link), renewals are
// `subscription_recurring`. Proration (`subscription_update`) and the rest add nothing.
const FIRST_PLAN_ORIGINS = new Set(["api", "web"]);
const RENEWAL_ORIGIN = "subscription_recurring";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOrNull(v: unknown): string | null {
  return typeof v === "string" && UUID.test(v) ? v : null;
}

export async function applyTransaction(t: PaddleTxn, deps: ApplyDeps): Promise<"granted" | "duplicate" | "ignored" | "no_target"> {
  if (t.status !== "completed") return "ignored";
  const data = t.customData ?? {};
  const kind = data.kind;
  const uid = uuidOrNull(data.user_id);
  const { prices } = deps.cfg;

  let grantKind: string;
  let cents: number;
  let crew: string | null;

  if (kind === "crew_credits" || kind === "my_credits") {
    const price = t.priceIds.find((p) => p === prices.pack10 || p === prices.pack25);
    if (t.priceIds.length !== 1 || !price) {
      console.error("paddle-webhook: unknown pack price on", t.id);
      return "ignored";
    }
    grantKind = kind;
    cents = price === prices.pack10 ? 1000 : 2500;
    crew = kind === "crew_credits" ? uuidOrNull(data.crew_id) : null;
  } else if (
    t.subscriptionId &&
    t.priceIds.includes(prices.plan) &&
    (FIRST_PLAN_ORIGINS.has(t.origin) || t.origin === RENEWAL_ORIGIN)
  ) {
    grantKind = "crew_plan";
    cents = PLAN_MONTHLY_CENTS;
    crew = await deps.db.crewForSubscription(t.subscriptionId);
    // Only the first payment may name its crew in custom_data (it can arrive before
    // subscription.created). A renewal credits only a subscription that is ours, so a duplicate
    // subscription that got 'conflict' never earns monthly credits.
    if (!crew && FIRST_PLAN_ORIGINS.has(t.origin)) crew = uuidOrNull(data.crew_id);
    if (!crew) {
      console.error("paddle-webhook: refund manually:", t.id);
      return "no_target";
    }
  } else {
    return "ignored";
  }

  // A renewal may carry no custom_data; the plan grant needs no buyer. Credit packs do.
  if (!uid && grantKind !== "crew_plan") {
    console.error("paddle-webhook: no buyer on", t.id);
    return "no_target";
  }
  const result = await deps.db.grant({ txn: t.id, kind: grantKind, uid, crew, cents, customer: t.customerId });
  if (result === "duplicate") return "duplicate";
  if (result === "no_target") return "no_target";
  return "granted";
}

export async function applySubscription(s: PaddleSub, occurredAt: string, deps: ApplyDeps): Promise<"applied" | "stale" | "conflict" | "no_crew"> {
  return await deps.db.subscription({
    sub: s.id,
    crew: uuidOrNull(s.customData?.crew_id),
    customer: s.customerId,
    status: s.status,
    seats: s.seats,
    periodEnd: s.periodEnd,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    occurredAt,
  });
}

/** Removes the refunded credits (what is left, at most) and returns the cents removed. */
export async function applyRefund(
  a: { id: string; transactionId: string; action: string; status: string; totalCents: number },
  deps: ApplyDeps,
): Promise<number> {
  if (a.action !== "refund" || a.status !== "approved") return 0;
  const grant = await deps.db.grantForTxn(a.transactionId);
  if (!grant) return 0;
  const txn = await deps.paddle.getTransaction(a.transactionId);
  if (!txn || txn.totalCents <= 0 || a.totalCents <= 0) return 0;

  const pool = await deps.db.pool(grant.pool, grant.id);
  const usage = new Map<string, number>();
  let usageUsd = 0;
  for (const k of pool.keys) {
    const got = await deps.openrouter.get(k.key_hash);
    const u = got?.usageUsd ?? 0;
    usage.set(k.key_hash, u);
    usageUsd += u;
  }
  const remaining = Math.max(0, pool.granted_cents - spentCents(usageUsd, deps.markup));
  const proportional = Math.round((grant.cents * a.totalCents) / txn.totalCents);
  const cents = Math.min(proportional, grant.cents, remaining);

  const removed = cents > 0 ? await deps.db.refund(a.id, a.transactionId, cents) : 0;

  // Even when nothing is removed (a repeat), clamp: an earlier attempt may have stopped before it.
  for (const k of pool.keys) {
    if (k.disabled) continue;
    await deps.openrouter.update(k.key_hash, { disabled: true, limitUsd: sendableLimit(usage.get(k.key_hash) ?? 0) });
    await deps.db.setKeyDisabled(grant.pool, grant.id, k.user_id);
  }
  return removed;
}
