// Supabase helpers shared by the Edge Functions. Deno only (reads Deno.env).

/**
 * The service key: SUPABASE_SECRET_KEYS first (a JSON object of named keys, {"default": "sb_secret_..."},
 * or a plain key), else the legacy SUPABASE_SERVICE_ROLE_KEY. The new keys win, so a stale legacy
 * value can't break every call once legacy keys are turned off.
 */
export function serviceKey(): string | null {
  const raw = (Deno.env.get("SUPABASE_SECRET_KEYS") ?? "").trim();
  if (raw) {
    if (!raw.startsWith("{")) return raw;
    try {
      const keys = JSON.parse(raw) as Record<string, unknown>;
      const pick = typeof keys.default === "string" ? keys.default : Object.values(keys).find((v) => typeof v === "string");
      if (typeof pick === "string" && pick) return pick;
    } catch {
      // fall through to the legacy key
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || null;
}
