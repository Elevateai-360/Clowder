// Supabase Edge Function `mobile` (Deno). The phone's side of the monitoring relay: pairing, the feed,
// commands. The phone has no Supabase session; it sends a device token in `x-clowder-device`.
// This function uses the service role, so logic.ts scopes every read and write by the device's own
// owner, desktop and id. The gateway's JWT check is off (config.toml, verify_jwt = false).
// Nothing here logs a token, a code or a body.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle, newToken, type CommandRow, type Deps, type DeviceRow, type PairingRow } from "./logic.ts";
import { serviceKey } from "../_shared/supabase.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-clowder-device, authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

const MAX_BODY = 4096;

const rate: Deps["rate"] = new Map();

const PAIRING = "id, owner, desktop_id, code_hash, state, device_name, platform, device_id, token_delivered, expires_at";
const DEVICE = "id, owner, desktop_id, token_hash, revoked_at, last_seen_at";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { error: "Use POST." });

  const url = Deno.env.get("SUPABASE_URL");
  const key = serviceKey();
  if (!url || !key) return json(500, { error: "Server is not configured." });
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return json(413, { error: "Too large." });
    body = JSON.parse(text);
  } catch {
    body = {};
  }

  const fail = (op: string, error: { code?: string } | null) => {
    if (error) {
      console.error("mobile:", op, error.code ?? "error");
      throw new Error(`${op} failed`);
    }
  };

  const deps: Deps = {
    now: () => Date.now(),
    randomToken: newToken,
    rate,
    pairingByCodeHash: async (hash) => {
      const { data, error } = await db.from("mobile_pairings").select(PAIRING).eq("code_hash", hash).maybeSingle();
      fail("pairingByCodeHash", error);
      return data as PairingRow | null;
    },
    pairingById: async (id) => {
      const { data, error } = await db.from("mobile_pairings").select(PAIRING).eq("id", id).maybeSingle();
      fail("pairingById", error);
      return data as PairingRow | null;
    },
    claimPairing: async (id, deviceName, platform) => {
      const { data, error } = await db
        .from("mobile_pairings")
        .update({ state: "claimed", device_name: deviceName, platform })
        .eq("id", id)
        .eq("state", "pending")
        .select("id");
      fail("claimPairing", error);
      return (data?.length ?? 0) > 0;
    },
    deliverToken: async (pairingId, tokenHash) => {
      const { data, error } = await db.rpc("mobile_deliver_token", { pairing_id: pairingId, token_hash: tokenHash });
      fail("deliverToken", error);
      return data as { device_id: string; desktop_id: string } | null;
    },
    deviceByTokenHash: async (hash) => {
      const { data, error } = await db.from("mobile_devices").select(DEVICE).eq("token_hash", hash).maybeSingle();
      fail("deviceByTokenHash", error);
      return data as DeviceRow | null;
    },
    touchDevice: async (id) => {
      const { error } = await db.from("mobile_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", id);
      fail("touchDevice", error);
    },
    snapshot: async (owner, desktopId) => {
      const { data, error } = await db
        .from("mobile_snapshots")
        .select("payload, published_at")
        .eq("owner", owner)
        .eq("desktop_id", desktopId)
        .maybeSingle();
      fail("snapshot", error);
      return data as { payload: unknown; published_at: string } | null;
    },
    events: async (owner, desktopId, limit) => {
      const { data, error } = await db
        .from("mobile_events")
        .select("id, kind, agent, title, body, ref, at")
        .eq("owner", owner)
        .eq("desktop_id", desktopId)
        .order("at", { ascending: false })
        .limit(limit);
      fail("events", error);
      return data ?? [];
    },
    commands: async (deviceId, limit) => {
      const { data, error } = await db
        .from("mobile_commands")
        .select("*")
        .eq("device_id", deviceId)
        .order("created_at", { ascending: false })
        .limit(limit);
      fail("commands", error);
      return (data ?? []) as CommandRow[];
    },
    commandByOp: async (deviceId, opId) => {
      const { data, error } = await db.from("mobile_commands").select("*").eq("device_id", deviceId).eq("op_id", opId).maybeSingle();
      fail("commandByOp", error);
      return data as CommandRow | null;
    },
    insertCommand: async (c) => {
      const { data, error } = await db.from("mobile_commands").insert(c).select("*").maybeSingle();
      if (error?.code === "23505") return null; // same (device, opId) landed first
      fail("insertCommand", error);
      return data as CommandRow | null;
    },
    updateDevice: async (id, patch) => {
      const { error } = await db.from("mobile_devices").update(patch).eq("id", id);
      fail("updateDevice", error);
    },
    revokeDevice: async (id) => {
      // one SQL function shared with the desktop's Unpair: revokes, clears the push token, expires queued commands
      const { error } = await db.rpc("mobile_device_revoke_core", { id });
      fail("revokeDevice", error);
    },
  };

  try {
    const reply = await handle(new URL(req.url).pathname, body, req.headers.get("x-clowder-device"), deps);
    return json(reply.status, reply.body);
  } catch {
    return json(500, { error: "Something went wrong." });
  }
});
