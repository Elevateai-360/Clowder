// Paddle Billing helpers shared by the `billing` and `paddle-webhook` functions. Pure: no Deno or npm
// imports (Web Crypto through globalThis.crypto), so the checks can run under Node.
//
// API (https://developer.paddle.com/api-reference):
//   POST /transactions                        -> data.id, data.checkout.url
//   GET  /transactions/{id}, /subscriptions/{id}
//   PATCH /subscriptions/{id}  { items, proration_billing_mode }
//   POST /customers/{id}/portal-sessions      -> data.urls.general.overview
// Webhook signature header: `Paddle-Signature: ts=<unix seconds>;h1=<hex hmac of "ts:body">`.

export type PaddleConfig = {
  apiBase: string;
  apiKey: string;
  prices: { plan: string; seat: string; pack10: string; pack25: string };
};

export type PaddleTxn = {
  id: string;
  status: string;
  origin: string;
  subscriptionId: string | null;
  customerId: string | null;
  customData: Record<string, unknown> | null;
  priceIds: string[];
  totalCents: number;
};

export type PaddleSub = {
  id: string;
  status: string;
  customerId: string | null;
  customData: Record<string, unknown> | null;
  seats: number;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  updatedAt: string;
};

export type PaddleItem = { priceId: string; quantity: number };

export type Paddle = {
  createTransaction(items: PaddleItem[], customData: Record<string, unknown>, customerId?: string): Promise<{ id: string; checkoutUrl: string }>;
  getTransaction(id: string): Promise<PaddleTxn | null>;
  getSubscription(id: string): Promise<PaddleSub | null>;
  updateItems(subId: string, items: PaddleItem[]): Promise<void>;
  portalUrl(customerId: string, subscriptionIds: string[]): Promise<string>;
};

const MAX_SKEW_SECONDS = 300;
const TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------- signature

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time for equal lengths; unequal lengths are rejected up front (length is not secret). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(header: string | null, rawBody: string, secret: string, nowMs: number): Promise<boolean> {
  if (!header || !secret) return false;
  let ts: string | null = null;
  const sigs: string[] = [];
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "ts") ts = v;
    else if (k === "h1") sigs.push(v.toLowerCase());
  }
  if (!ts || !/^\d{1,15}$/.test(ts) || sigs.length === 0) return false;
  if (!Number.isFinite(nowMs) || Math.abs(nowMs / 1000 - Number(ts)) > MAX_SKEW_SECONDS) return false;
  try {
    const key = await globalThis.crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = toHex(await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(`${ts}:${rawBody}`)));
    let match = false;
    for (const s of sigs) if (safeEqual(s, expected)) match = true;
    return match;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- config

/** null when any Paddle secret is missing. The sandbox API is used unless PADDLE_ENV=live. */
export function paddleConfig(env: (k: string) => string | undefined): PaddleConfig | null {
  const get = (k: string) => (env(k) ?? "").trim();
  const apiKey = get("PADDLE_API_KEY");
  const plan = get("PADDLE_PRICE_PLAN");
  const seat = get("PADDLE_PRICE_SEAT");
  const pack10 = get("PADDLE_PRICE_PACK_10");
  const pack25 = get("PADDLE_PRICE_PACK_25");
  if (!apiKey || !get("PADDLE_WEBHOOK_SECRET") || !plan || !seat || !pack10 || !pack25) return null;
  const apiBase = get("PADDLE_ENV") === "live" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
  return { apiBase, apiKey, prices: { plan, seat, pack10, pack25 } };
}

// ---------------------------------------------------------------- parsing

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function priceOf(item: unknown): string | null {
  if (!isObj(item)) return null;
  return str(item.price_id) ?? (isObj(item.price) ? str(item.price.id) : null);
}

function customData(v: unknown): Record<string, unknown> | null {
  return isObj(v) ? v : null;
}

export function parseTxn(data: unknown): PaddleTxn {
  if (!isObj(data)) throw new Error("Paddle transaction: unexpected response");
  const id = str(data.id);
  if (!id) throw new Error("Paddle transaction: unexpected response");
  const totals = isObj(data.details) && isObj(data.details.totals) ? data.details.totals : isObj(data.totals) ? data.totals : {};
  const cents = Number.parseInt(String(totals.grand_total ?? "0"), 10);
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    id,
    status: str(data.status) ?? "",
    origin: str(data.origin) ?? "",
    subscriptionId: str(data.subscription_id),
    customerId: str(data.customer_id),
    customData: customData(data.custom_data),
    priceIds: items.map(priceOf).filter((p): p is string => p !== null),
    totalCents: Number.isFinite(cents) ? cents : 0,
  };
}

export function parseSub(data: unknown, cfg: PaddleConfig): PaddleSub {
  if (!isObj(data)) throw new Error("Paddle subscription: unexpected response");
  const id = str(data.id);
  if (!id) throw new Error("Paddle subscription: unexpected response");
  const items = Array.isArray(data.items) ? data.items : [];
  let extra = 0;
  for (const item of items) {
    if (priceOf(item) === cfg.prices.seat && isObj(item) && typeof item.quantity === "number") extra += item.quantity;
  }
  const period = isObj(data.current_billing_period) ? data.current_billing_period : null;
  const change = isObj(data.scheduled_change) ? data.scheduled_change : null;
  return {
    id,
    status: str(data.status) ?? "",
    customerId: str(data.customer_id),
    customData: customData(data.custom_data),
    seats: 2 + extra,
    periodEnd: period ? str(period.ends_at) : null,
    cancelAtPeriodEnd: change?.action === "cancel",
    updatedAt: str(data.updated_at) ?? "",
  };
}

// ---------------------------------------------------------------- client

export function paddleClient(cfg: PaddleConfig, fetchFn: typeof fetch): Paddle {
  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    return await fetchFn(`${cfg.apiBase}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }
  // Errors carry the step and status only: Paddle's body can echo customer data.
  const fail = (step: string, res: Response) => new Error(`Paddle ${step} failed (${res.status})`);
  const lines = (items: PaddleItem[]) => items.map((i) => ({ price_id: i.priceId, quantity: i.quantity }));

  return {
    async createTransaction(items, customData, customerId) {
      const body: Obj = { items: lines(items), custom_data: customData, collection_mode: "automatic" };
      if (customerId) body.customer_id = customerId;
      const res = await call("/transactions", { method: "POST", body });
      if (!res.ok) throw fail("create transaction", res);
      const d = (await res.json())?.data;
      const id = isObj(d) ? str(d.id) : null;
      const url = isObj(d) && isObj(d.checkout) ? str(d.checkout.url) : null;
      if (!id || !url) throw new Error("Paddle create transaction: unexpected response");
      return { id, checkoutUrl: url };
    },
    async getTransaction(id) {
      const res = await call(`/transactions/${encodeURIComponent(id)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw fail("get transaction", res);
      return parseTxn((await res.json())?.data);
    },
    async getSubscription(id) {
      const res = await call(`/subscriptions/${encodeURIComponent(id)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw fail("get subscription", res);
      return parseSub((await res.json())?.data, cfg);
    },
    async updateItems(subId, items) {
      const res = await call(`/subscriptions/${encodeURIComponent(subId)}`, {
        method: "PATCH",
        body: { items: lines(items), proration_billing_mode: "prorated_immediately" },
      });
      if (!res.ok) throw fail("update subscription", res);
    },
    async portalUrl(customerId, subscriptionIds) {
      const res = await call(`/customers/${encodeURIComponent(customerId)}/portal-sessions`, {
        method: "POST",
        body: { subscription_ids: subscriptionIds },
      });
      if (!res.ok) throw fail("portal session", res);
      const d = (await res.json())?.data;
      const url = isObj(d) && isObj(d.urls) && isObj(d.urls.general) ? str(d.urls.general.overview) : null;
      if (!url) throw new Error("Paddle portal session: unexpected response");
      return url;
    },
  };
}
