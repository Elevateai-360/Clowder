// Supabase Edge Function `mobile-push` (Deno). Called by the database trigger on mobile_events
// (migration 20261215100100) with header `x-push-secret`; sends Android pushes through FCM.
// The gateway's JWT check is off (config.toml, verify_jwt = false); the shared secret stands in.
// Secrets: MOBILE_PUSH_SECRET, FCM_SERVICE_ACCOUNT (the service account JSON). Unset means 503.
// Nothing here logs a push token or message content.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle, type DeviceRow, type PushDeps } from "./logic.ts";
import { makeFcm, parseServiceAccount } from "./fcm.ts";
import { serviceKey } from "../_shared/supabase.ts";

const sa = parseServiceAccount(Deno.env.get("FCM_SERVICE_ACCOUNT"));
const fcmSend = sa ? makeFcm(sa) : null;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Use POST." });

  const url = Deno.env.get("SUPABASE_URL");
  const key = serviceKey();
  if (!url || !key) return json(500, { error: "Server is not configured." });
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const deps: PushDeps = {
    expectedSecret: Deno.env.get("MOBILE_PUSH_SECRET") || null,
    fcmReady: fcmSend !== null,
    devices: async (owner, desktopId) => {
      const { data, error } = await db
        .from("mobile_devices")
        .select("id, owner, desktop_id, platform, push_token, notify, revoked_at")
        .eq("owner", owner)
        .eq("desktop_id", desktopId)
        .eq("platform", "android")
        .is("revoked_at", null)
        .not("push_token", "is", null);
      if (error) {
        console.error("mobile-push: devices", error.code ?? "error");
        throw new Error("devices failed");
      }
      return (data ?? []) as DeviceRow[];
    },
    send: async (push) => {
      try {
        return await fcmSend!(push);
      } catch {
        return "failed";
      }
    },
    clearPushToken: async (deviceId, token) => {
      // only if the stored token is still the one FCM rejected (the phone may have re-registered)
      const { error } = await db.from("mobile_devices").update({ push_token: null }).eq("id", deviceId).eq("push_token", token);
      if (error) console.error("mobile-push: clearPushToken", error.code ?? "error");
    },
  };

  try {
    const reply = await handle(body, req.headers.get("x-push-secret"), deps);
    return json(reply.status, reply.body);
  } catch {
    return json(500, { error: "Something went wrong." });
  }
});
