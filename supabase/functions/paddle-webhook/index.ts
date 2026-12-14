// Supabase Edge Function `paddle-webhook` (Deno). Receives Paddle's events and applies them.
// The rules are in logic.ts and ../_shared/apply.ts; this file only wires them to the real world.
//
// Secrets: PADDLE_WEBHOOK_SECRET, PADDLE_API_KEY, PADDLE_ENV, PADDLE_PRICE_*, OPENROUTER_PROVISIONING_KEY,
// optional CREDITS_MARKUP. Paddle can't send a Supabase JWT, so the gateway's JWT check is off
// (config.toml); the signature is the check, behind an allowlist of Paddle's webhook IPs (ips.ts).

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleWebhook } from "./logic.ts";
import { paddleClient, paddleConfig } from "../_shared/paddle.ts";
import { openrouterClient } from "../_shared/openrouter.ts";
import { serviceKey } from "../_shared/supabase.ts";
import { applyDb } from "../_shared/apply_db.ts";
import { clientIp, ipAllowed, paddleIps } from "./ips.ts";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function markup(): number {
  const n = Number(Deno.env.get("CREDITS_MARKUP") ?? "1.25");
  return Number.isFinite(n) && n >= 1 ? n : 1.25;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Use POST." });

  const env = (k: string) => Deno.env.get(k);
  const cfg = paddleConfig(env);
  const secret = (env("PADDLE_WEBHOOK_SECRET") ?? "").trim();
  if (!cfg || !secret) return json(503, { error: "Payments aren't set up yet." });

  // Only Paddle's own addresses (fetched live from its /ips endpoint) may call this.
  let paddleCidrs: string[];
  try {
    paddleCidrs = await paddleIps(cfg.apiBase, fetch, Date.now());
  } catch (e) {
    console.error("paddle-webhook: ip list", String(e));
    return json(503, { error: "Try again in a moment." }); // Paddle retries
  }
  if (!ipAllowed(clientIp(req.headers.get("x-forwarded-for")), paddleCidrs)) {
    return json(403, { error: "Forbidden." });
  }

  const url = env("SUPABASE_URL");
  const key = serviceKey();
  if (!url || !key) return json(500, { error: "Server is not configured." });
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // The raw text, before any parsing: the signature covers these exact bytes.
  const rawBody = await req.text();

  const rpc = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await admin.rpc(name, args);
    if (error) {
      console.error("paddle-webhook:", name, error.code ?? "error");
      throw new Error(`${name} failed`);
    }
    return data as T;
  };

  const reply = await handleWebhook(
    { rawBody, signature: req.headers.get("Paddle-Signature") },
    {
      secret,
      nowMs: Date.now(),
      cfg,
      markup: markup(),
      paddle: paddleClient(cfg, fetch),
      openrouter: openrouterClient(env("OPENROUTER_PROVISIONING_KEY"), fetch),
      eventDone: (id) => rpc<boolean>("paddle_event_done", { event_id: id }),
      markEvent: async (id) => {
        await rpc("paddle_event_mark", { event_id: id });
      },
      db: applyDb(rpc),
    },
  );
  return json(reply.status, reply.body);
});
