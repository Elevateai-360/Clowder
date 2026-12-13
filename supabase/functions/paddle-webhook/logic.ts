// The paddle-webhook rules: verify, de-duplicate, route by event type. Pure (no Deno imports).

import { applyRefund, applySubscription, applyTransaction, type ApplyDeps } from "../_shared/apply.ts";
import { parseSub, parseTxn, verifySignature } from "../_shared/paddle.ts";

export type WebhookDeps = ApplyDeps & {
  secret: string;
  nowMs: number;
  eventDone(id: string): Promise<boolean>;
  markEvent(id: string): Promise<void>;
};

export type Reply = { status: number; body: unknown };

const SUB_EVENTS = new Set([
  "subscription.created",
  "subscription.updated",
  "subscription.canceled",
  "subscription.past_due",
  "subscription.activated",
  "subscription.resumed",
  "subscription.paused",
]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export async function handleWebhook(req: { rawBody: string; signature: string | null }, deps: WebhookDeps): Promise<Reply> {
  if (!(await verifySignature(req.signature, req.rawBody, deps.secret, deps.nowMs))) {
    return { status: 400, body: { error: "Bad signature." } };
  }
  let event: unknown;
  try {
    event = JSON.parse(req.rawBody);
  } catch {
    return { status: 400, body: { error: "Bad request." } };
  }
  if (!isObj(event) || !str(event.event_id) || !str(event.event_type)) {
    return { status: 400, body: { error: "Bad request." } };
  }
  const id = str(event.event_id);
  const type = str(event.event_type);

  try {
    if (await deps.eventDone(id)) return { status: 200, body: { ok: true, duplicate: true } };

    if (type === "transaction.completed") {
      const r = await applyTransaction(parseTxn(event.data), deps);
      if (r === "no_target" || r === "ignored") console.error("paddle-webhook: transaction", r);
    } else if (SUB_EVENTS.has(type)) {
      const sub = parseSub(event.data, deps.cfg);
      const r = await applySubscription(sub, str(event.occurred_at), deps);
      if (r === "conflict") console.error("paddle-webhook: duplicate subscription, cancel manually:", sub.id);
      else if (r === "no_crew") console.error("paddle-webhook: subscription", r);
    } else if (type === "adjustment.created" || type === "adjustment.updated") {
      const d = isObj(event.data) ? event.data : {};
      const totals = isObj(d.totals) ? d.totals : {};
      const total = Number.parseInt(String(totals.total ?? "0"), 10);
      await applyRefund(
        { id: str(d.id), transactionId: str(d.transaction_id), action: str(d.action), status: str(d.status), totalCents: Number.isFinite(total) ? total : 0 },
        deps,
      );
    } else {
      return { status: 200, body: { ok: true, ignored: true } };
    }
    await deps.markEvent(id);
    return { status: 200, body: { ok: true } };
  } catch (e) {
    console.error("paddle-webhook:", e instanceof Error ? e.message : "error");
    return { status: 500, body: { error: "Something went wrong. Try again in a moment." } };
  }
}
