// The RPC-backed `db` half of ApplyDeps, shared by `paddle-webhook` and `billing` (payment
// recovery). Pure: the caller supplies `rpc` (the service-role client), so there is no Deno import.

import type { ApplyDeps } from "./apply.ts";

export type Rpc = <T>(name: string, args: Record<string, unknown>) => Promise<T>;

export function applyDb(rpc: Rpc): ApplyDeps["db"] {
  return {
    grant: (a) => rpc("paddle_grant", { txn: a.txn, kind: a.kind, uid: a.uid, crew: a.crew, cents: a.cents, customer: a.customer }),
    subscription: (a) =>
      rpc("paddle_subscription", {
        sub: a.sub,
        crew: a.crew,
        customer: a.customer,
        status: a.status,
        seats: a.seats,
        period_end: a.periodEnd,
        cancel_at_period_end: a.cancelAtPeriodEnd,
        occurred_at: a.occurredAt,
      }),
    crewForSubscription: (sub) => rpc<string | null>("paddle_crew_for_subscription", { sub }),
    grantForTxn: (txn) => rpc("paddle_grant_for_txn", { txn }),
    pool: (pool, id) => rpc("paddle_pool", { pool, id }),
    setKeyDisabled: async (pool, id, uid) => {
      if (pool === "crew") await rpc("credits_set_disabled", { crew: id, uid, disabled: true });
      else await rpc("user_credits_set_disabled", { uid, disabled: true });
    },
    refund: (adjustment, txn, cents) => rpc<number>("paddle_refund", { adjustment, txn, cents }),
  };
}
