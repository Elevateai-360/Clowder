// Supabase Edge Function `credits` (Deno). Provisions and caps each crewmate's OpenRouter key and
// reports balances. All the rules live in logic.ts; this file only wires it to the real world.
//
// Secrets (supabase secrets set ...): OPENROUTER_PROVISIONING_KEY, optional CREDITS_MARKUP (default 1.25).
// SUPABASE_URL and the service key are provided by the platform: SUPABASE_SERVICE_ROLE_KEY, or
// SUPABASE_SECRET_KEYS when the project's legacy keys are turned off. The first one present wins.
// The gateway's JWT check is off (config.toml, verify_jwt = false): this function checks the
// caller itself with auth.getUser.
//
// The OpenRouter client is in ../_shared/openrouter.ts, the service key lookup in ../_shared/supabase.ts.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle, type CreditsState, type Deps, type UserCreditsState } from "./logic.ts";
import { openrouterClient } from "../_shared/openrouter.ts";
import { serviceKey } from "../_shared/supabase.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

/** EdgeRuntime.waitUntil, when this runtime has it: work that may finish after the response. */
function background(): Deps["background"] {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (typeof rt?.waitUntil !== "function") return undefined;
  return (work) => rt.waitUntil!(work);
}

function markup(): number {
  const n = Number(Deno.env.get("CREDITS_MARKUP") ?? "1.25");
  return Number.isFinite(n) && n >= 1 ? n : 1.25;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { error: "Use POST." });

  const url = Deno.env.get("SUPABASE_URL");
  const key = serviceKey();
  if (!url || !key) return json(500, { error: "Server is not configured." });
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return json(401, { error: "Sign in first." });
  const { data: auth, error: authError } = await admin.auth.getUser(jwt);
  if (authError || !auth?.user) return json(401, { error: "Sign in first." });

  let action: unknown;
  try {
    action = (await req.json())?.action;
  } catch {
    action = undefined;
  }
  if (action !== "key" && action !== "status") return json(400, { error: "Unknown action." });

  const rpc = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await admin.rpc(name, args);
    if (error) {
      console.error("credits:", name, error.code ?? "error");
      throw new Error(`${name} failed`);
    }
    return data as T;
  };

  const deps: Deps = {
    markup: markup(),
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    background: background(),
    openrouter: openrouterClient(Deno.env.get("OPENROUTER_PROVISIONING_KEY"), fetch),
    user: {
      state: (uid) => rpc<UserCreditsState>("user_credits_state", { uid }),
      saveKey: (a) =>
        rpc("user_credits_save_key", { uid: a.uid, hash: a.hash, secret: a.secret, month: a.month, month_start_usage: a.monthStartUsage }),
      setDisabled: (uid, disabled) => rpc("user_credits_set_disabled", { uid, disabled }),
      setMonth: (uid, month, startUsage) => rpc("user_credits_set_month", { uid, month, start_usage: startUsage }),
      takeLease: (uid, seconds) => rpc<string | null>("user_credits_take_lease", { uid, seconds }),
      releaseLease: (uid, token) => rpc("user_credits_release_lease", { uid, token }),
    },
    db: {
      state: (uid) => rpc<CreditsState>("credits_state", { uid }),
      saveKey: (a) =>
        rpc("credits_save_key", { crew: a.crew, uid: a.uid, hash: a.hash, secret: a.secret, month: a.month, month_start_usage: a.monthStartUsage }),
      setDisabled: (crew, uid, disabled) => rpc("credits_set_disabled", { crew, uid, disabled }),
      setMonth: (crew, uid, month, startUsage) => rpc("credits_set_month", { crew, uid, month, start_usage: startUsage }),
      takeLease: (crew, seconds) => rpc<string | null>("credits_take_lease", { crew, seconds }),
      releaseLease: (crew, token) => rpc("credits_release_lease", { crew, token }),
      orphanKeys: (max) => rpc("credits_orphan_keys", { max }),
    },
  };

  const reply = await handle({ uid: auth.user.id, action }, deps);
  return json(reply.status, reply.body);
});
