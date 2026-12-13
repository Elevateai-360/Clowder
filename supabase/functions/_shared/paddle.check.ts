/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { paddleClient, paddleConfig, parseSub, parseTxn, verifySignature, type PaddleConfig } from "./paddle.ts";
import { openrouterClient } from "./openrouter.ts";
import { NotConfiguredError } from "../credits/logic.ts";

const cfg: PaddleConfig = {
  apiBase: "https://sandbox-api.paddle.com",
  apiKey: "pdl_key",
  prices: { plan: "pri_plan", seat: "pri_seat", pack10: "pri_p10", pack25: "pri_p25" },
};

const sign = (secret: string, ts: number, body: string) => createHmac("sha256", secret).update(`${ts}:${body}`).digest("hex");

async function checkSignatures() {
  const now = 1_800_000_000_000;
  const ts = now / 1000;
  const body = '{"event_type":"x"}';
  const good = sign("s3cret", ts, body);
  assert.equal(await verifySignature(`ts=${ts};h1=${good}`, body, "s3cret", now), true);
  assert.equal(await verifySignature(`ts=${ts};h1=${good}`, body.replace("x", "y"), "s3cret", now), false);
  assert.equal(await verifySignature(`ts=${ts};h1=${good}`, body, "other", now), false);
  assert.equal(await verifySignature(null, body, "s3cret", now), false);
  assert.equal(await verifySignature("garbage", body, "s3cret", now), false);
  // 301 s old -> rejected, 300 s old -> fine; also too far in the future
  const old = ts - 301;
  assert.equal(await verifySignature(`ts=${old};h1=${sign("s3cret", old, body)}`, body, "s3cret", now), false);
  const edge = ts - 300;
  assert.equal(await verifySignature(`ts=${edge};h1=${sign("s3cret", edge, body)}`, body, "s3cret", now), true);
  const fut = ts + 301;
  assert.equal(await verifySignature(`ts=${fut};h1=${sign("s3cret", fut, body)}`, body, "s3cret", now), false);
  // two h1 values, one right
  assert.equal(await verifySignature(`ts=${ts};h1=${"0".repeat(64)};h1=${good}`, body, "s3cret", now), true);
  assert.equal(await verifySignature(`ts=${ts};h1=${"0".repeat(64)};h1=${"1".repeat(64)}`, body, "s3cret", now), false);
  // non-hex / wrong length h1
  assert.equal(await verifySignature(`ts=${ts};h1=zz`, body, "s3cret", now), false);
}

function checkConfig() {
  const env: Record<string, string> = {
    PADDLE_API_KEY: "k", PADDLE_WEBHOOK_SECRET: "w", PADDLE_PRICE_PLAN: "a", PADDLE_PRICE_SEAT: "b",
    PADDLE_PRICE_PACK_10: "c", PADDLE_PRICE_PACK_25: "d",
  };
  const get = (k: string) => env[k];
  const c = paddleConfig(get)!;
  assert.equal(c.apiBase, "https://sandbox-api.paddle.com");
  assert.deepEqual(c.prices, { plan: "a", seat: "b", pack10: "c", pack25: "d" });
  assert.equal(paddleConfig((k) => (k === "PADDLE_ENV" ? "live" : env[k]))!.apiBase, "https://api.paddle.com");
  assert.equal(paddleConfig((k) => (k === "PADDLE_PRICE_PACK_25" ? undefined : env[k])), null);
  assert.equal(paddleConfig((k) => (k === "PADDLE_API_KEY" ? "" : env[k])), null);
}

function checkParsing() {
  const sub = (items: unknown[], extra: Record<string, unknown> = {}) => ({
    id: "sub_1", status: "active", customer_id: "ctm_1", custom_data: { crew: "c1" }, updated_at: "2026-12-13T00:00:00Z",
    current_billing_period: { ends_at: "2027-01-13T00:00:00Z" }, items, ...extra,
  });
  const none = parseSub(sub([{ price: { id: "pri_plan" }, quantity: 1 }]), cfg);
  assert.equal(none.seats, 2);
  assert.equal(none.periodEnd, "2027-01-13T00:00:00Z");
  assert.equal(none.cancelAtPeriodEnd, false);
  assert.equal(none.customerId, "ctm_1");
  assert.deepEqual(none.customData, { crew: "c1" });
  const three = parseSub(sub([{ price: { id: "pri_plan" }, quantity: 1 }, { price_id: "pri_seat", quantity: 3 }]), cfg);
  assert.equal(three.seats, 5);
  const cancel = parseSub(sub([], { scheduled_change: { action: "cancel", effective_at: "x" } }), cfg);
  assert.equal(cancel.cancelAtPeriodEnd, true);
  assert.equal(parseSub(sub([], { scheduled_change: { action: "pause" } }), cfg).cancelAtPeriodEnd, false);
  assert.throws(() => parseSub(null, cfg));

  const t = parseTxn({
    id: "txn_1", status: "completed", origin: "web", subscription_id: "sub_1", customer_id: "ctm_1",
    custom_data: { kind: "pack" }, items: [{ price: { id: "pri_p10" } }, { price_id: "pri_p25" }],
    details: { totals: { grand_total: "1000" } },
  });
  assert.deepEqual(t, {
    id: "txn_1", status: "completed", origin: "web", subscriptionId: "sub_1", customerId: "ctm_1",
    customData: { kind: "pack" }, priceIds: ["pri_p10", "pri_p25"], totalCents: 1000,
  });
  const t2 = parseTxn({ id: "txn_2", status: "billed", origin: "api", totals: { grand_total: "2900" }, items: [] });
  assert.equal(t2.totalCents, 2900);
  assert.equal(t2.subscriptionId, null);
  assert.equal(t2.customData, null);
  assert.throws(() => parseTxn({ status: "x" }));
}

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (c: Call) => Response): { fn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const c = { url: String(url), init: init ?? {} };
    calls.push(c);
    return respond(c);
  }) as typeof fetch;
  return { fn, calls };
}
const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

async function checkClient() {
  const f = fakeFetch(() => ok({ id: "txn_9", checkout: { url: "https://pay.example/c" } }, 201));
  const p = paddleClient(cfg, f.fn);
  const made = await p.createTransaction([{ priceId: "pri_plan", quantity: 1 }, { priceId: "pri_seat", quantity: 2 }], { crew: "c1" }, "ctm_1");
  assert.deepEqual(made, { id: "txn_9", checkoutUrl: "https://pay.example/c" });
  assert.equal(f.calls[0].url, "https://sandbox-api.paddle.com/transactions");
  assert.equal(f.calls[0].init.method, "POST");
  assert.equal((f.calls[0].init.headers as Record<string, string>).Authorization, "Bearer pdl_key");
  const sent = JSON.parse(String(f.calls[0].init.body));
  assert.deepEqual(sent.items, [{ price_id: "pri_plan", quantity: 1 }, { price_id: "pri_seat", quantity: 2 }]);
  assert.deepEqual(sent.custom_data, { crew: "c1" });
  assert.equal(sent.customer_id, "ctm_1");
  assert.equal(sent.collection_mode, "automatic");

  // no customer id -> none sent
  await p.createTransaction([{ priceId: "pri_p10", quantity: 1 }], {});
  assert.equal("customer_id" in JSON.parse(String(f.calls[1].init.body)), false);

  // 500 carries status only, never the body
  const bad = paddleClient(cfg, fakeFetch(() => new Response("SECRET-BODY pdl_key", { status: 500 })).fn);
  await assert.rejects(bad.createTransaction([], {}), (e: Error) => e.message.includes("500") && !e.message.includes("SECRET"));
  await assert.rejects(bad.getTransaction("txn_1"), (e: Error) => e.message.includes("500") && !e.message.includes("SECRET"));

  // 404 -> null
  const nf = paddleClient(cfg, fakeFetch(() => new Response("{}", { status: 404 })).fn);
  assert.equal(await nf.getTransaction("txn_x"), null);
  assert.equal(await nf.getSubscription("sub_x"), null);

  // get + update + portal
  const g = fakeFetch((c) =>
    c.url.endsWith("/portal-sessions")
      ? ok({ urls: { general: { overview: "https://portal/x" } } }, 201)
      : c.init.method === "PATCH"
        ? ok({})
        : ok({ id: "sub_1", status: "active", customer_id: "ctm_1", items: [{ price: { id: "pri_seat" }, quantity: 1 }] }),
  );
  const pg = paddleClient(cfg, g.fn);
  assert.equal((await pg.getSubscription("sub_1"))!.seats, 3);
  assert.equal(g.calls[0].url, "https://sandbox-api.paddle.com/subscriptions/sub_1");
  await pg.updateItems("sub_1", [{ priceId: "pri_plan", quantity: 1 }, { priceId: "pri_seat", quantity: 2 }]);
  assert.equal(g.calls[1].init.method, "PATCH");
  const patch = JSON.parse(String(g.calls[1].init.body));
  assert.equal(patch.proration_billing_mode, "prorated_immediately");
  assert.deepEqual(patch.items, [{ price_id: "pri_plan", quantity: 1 }, { price_id: "pri_seat", quantity: 2 }]);
  assert.equal(await pg.portalUrl("ctm_1", ["sub_1"]), "https://portal/x");
  assert.equal(g.calls[2].url, "https://sandbox-api.paddle.com/customers/ctm_1/portal-sessions");
  assert.deepEqual(JSON.parse(String(g.calls[2].init.body)), { subscription_ids: ["sub_1"] });
}

async function checkOpenrouter() {
  const none = openrouterClient(undefined, (async () => new Response("{}")) as typeof fetch);
  await assert.rejects(none.get("h"), NotConfiguredError);
  const f = fakeFetch((c) =>
    c.init.method === "POST" ? new Response(JSON.stringify({ data: { hash: "h1" }, key: "sk-or-x" }), { status: 201 }) : new Response("", { status: 404 }),
  );
  const or = openrouterClient("pk", f.fn);
  assert.deepEqual(await or.create("n", 1), { hash: "h1", key: "sk-or-x" });
  assert.equal(f.calls[0].url, "https://openrouter.ai/api/v1/keys");
  assert.equal(JSON.parse(String(f.calls[0].init.body)).limit_reset, null);
  assert.equal(await or.get("a b"), null);
  assert.equal(f.calls[1].url, "https://openrouter.ai/api/v1/keys/a%20b");
  await or.update("h", { disabled: true }); // 404 on disable is fine
  await assert.rejects(or.update("h", { limitUsd: 1 }));
}

async function main() {
  await checkSignatures();
  checkConfig();
  checkParsing();
  await checkClient();
  await checkOpenrouter();
  console.log("paddle checks passed");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
