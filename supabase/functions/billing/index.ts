// Supabase Edge Function `billing` (Deno). Opens Paddle checkouts, changes seats, opens the billing
// portal and recovers payments the webhook missed. The rules are in logic.ts; this file only wires
// them to the real world.
//
// Secrets: PADDLE_ENV, PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, PADDLE_PRICE_PLAN, PADDLE_PRICE_SEAT,
// PADDLE_PRICE_PACK_10, PADDLE_PRICE_PACK_25, OPENROUTER_PROVISIONING_KEY, optional CREDITS_MARKUP.
// The gateway's JWT check is off (config.toml, verify_jwt = false): this function checks the caller
// itself with auth.getUser.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle, type BillingDeps, type BillingState, type Unapplied } from "./logic.ts";
import { paddleClient, paddleConfig } from "../_shared/paddle.ts";
import { openrouterClient } from "../_shared/openrouter.ts";
import { applyDb } from "../_shared/apply_db.ts";
import { serviceKey } from "../_shared/supabase.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function markup(): number {
  const n = Number(Deno.env.get("CREDITS_MARKUP") ?? "1.25");
  return Number.isFinite(n) && n >= 1 ? n : 1.25;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { error: "Use POST." });

  const env = (k: string) => Deno.env.get(k);
  const url = env("SUPABASE_URL");
  const key = serviceKey();
  if (!url || !key) return json(500, { error: "Server is not configured." });
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return json(401, { error: "Sign in first." });
  const { data: auth, error: authError } = await admin.auth.getUser(jwt);
  if (authError || !auth?.user) return json(401, { error: "Sign in first." });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = undefined;
  }

  const rpc = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await admin.rpc(name, args);
    if (error) {
      console.error("billing:", name, error.code ?? "error");
      throw new Error(`${name} failed`);
    }
    return data as T;
  };

  const cfg = paddleConfig(env);
  const paddle = cfg ? paddleClient(cfg, fetch) : null;
  const deps: BillingDeps = {
    setup:
      cfg && paddle
        ? {
            cfg,
            paddle,
            apply: { cfg, paddle, markup: markup(), openrouter: openrouterClient(env("OPENROUTER_PROVISIONING_KEY"), fetch), db: applyDb(rpc) },
          }
        : null,
    db: {
      state: (uid) => rpc<BillingState>("billing_state", { uid }),
      recordCheckout: async (a) => {
        await rpc("billing_record_checkout", { txn: a.txn, kind: a.kind, uid: a.uid, crew: a.crew, pack: a.pack, seats: a.seats });
      },
      unapplied: (uid) => rpc<Unapplied[]>("billing_unapplied", { uid }),
    },
  };

  const reply = await handle({ uid: auth.user.id, body }, deps);
  return json(reply.status, reply.body);
});
