// OpenRouter key management client (moved out of credits/index.ts). Pure: the key and fetch are
// arguments, so it runs under Deno and Node.
//
// https://openrouter.ai/docs/features/provisioning-api-keys
//   POST  /api/v1/keys         { name, limit }  -> 201 { data: { hash, ... }, key }   (key shown once)
//   GET   /api/v1/keys/{hash}                   -> { data: { usage, limit, disabled, ... } }
//   PATCH /api/v1/keys/{hash}  { limit?, disabled? } -> { data: ... }

import { NotConfiguredError, type Deps } from "../credits/logic.ts";

const OPENROUTER = "https://openrouter.ai/api/v1/keys";

export function openrouterClient(key: string | undefined, fetchFn: typeof fetch): Deps["openrouter"] {
  // Writes (create, update) use a short timeout so one started near the sync deadline can't
  // outlast the 20 s lease by much.
  async function orFetch(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<Response> {
    if (!key) throw new NotConfiguredError();
    return await fetchFn(`${OPENROUTER}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  return {
    async create(name, limitUsd) {
      const res = await orFetch("", { method: "POST", body: JSON.stringify({ name, limit: limitUsd, limit_reset: null }) }, 4_000);
      if (!res.ok) throw new Error(`OpenRouter create failed (${res.status})`);
      const body = await res.json();
      const hash = body?.data?.hash;
      const secret = body?.key;
      if (typeof hash !== "string" || typeof secret !== "string") throw new Error("OpenRouter create: unexpected response");
      return { hash, key: secret };
    },
    async get(hash) {
      const res = await orFetch(`/${encodeURIComponent(hash)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`OpenRouter get failed (${res.status})`);
      const d = (await res.json())?.data;
      if (!d || typeof d.usage !== "number") throw new Error("OpenRouter get: unexpected response");
      return { usageUsd: d.usage, limitUsd: typeof d.limit === "number" ? d.limit : null, disabled: d.disabled === true };
    },
    async update(hash, patch) {
      const body: Record<string, unknown> = {};
      // Limits are total, never a repeating allowance.
      if (patch.limitUsd !== undefined) {
        body.limit = patch.limitUsd;
        body.limit_reset = null;
      }
      if (patch.disabled !== undefined) body.disabled = patch.disabled;
      const res = await orFetch(`/${encodeURIComponent(hash)}`, { method: "PATCH", body: JSON.stringify(body) }, 4_000);
      // A key that is already gone needs no disabling.
      if (res.status === 404 && patch.disabled === true) return;
      if (!res.ok) throw new Error(`OpenRouter update failed (${res.status})`);
    },
  };
}
