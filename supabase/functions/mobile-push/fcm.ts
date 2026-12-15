// FCM HTTP v1 client for `mobile-push`. Web Crypto only, no Deno or jsr imports. The service account
// JSON never leaves this module; nothing here logs a token, an access token or message content.

import type { Push, SendResult } from "./logic.ts";

export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export function parseServiceAccount(raw: string | null | undefined): ServiceAccount | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<ServiceAccount>;
    if (typeof j.project_id === "string" && typeof j.client_email === "string" && typeof j.private_key === "string") {
      return { project_id: j.project_id, client_email: j.client_email, private_key: j.private_key };
    }
  } catch {
    // fall through
  }
  return null;
}

function b64url(bytes: Uint8Array | string): string {
  const u = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signJwt(sa: ServiceAccount, nowSec: number): Promise<string> {
  const pem = sa.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claims}`));
  return `${head}.${claims}.${b64url(new Uint8Array(sig))}`;
}

export function makeFcm(sa: ServiceAccount, fetchFn: typeof fetch = fetch, now: () => number = Date.now) {
  let cached: { token: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string | null> {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    const jwt = await signJwt(sa, Math.floor(now() / 1000));
    const res = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!j.access_token) return null;
    cached = { token: j.access_token, expiresAt: now() + (j.expires_in ?? 3600) * 1000 };
    return cached.token;
  }

  return async function send(push: Push): Promise<SendResult> {
    const at = await accessToken();
    if (!at) return "failed";
    const res = await fetchFn(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: { token: push.token, notification: { title: push.title, body: push.body }, data: push.data, android: { priority: "HIGH" } },
      }),
    });
    if (res.ok) return "ok";
    if (res.status === 401) cached = null;
    let status = "";
    let msg = "";
    try {
      const e = ((await res.json()) as { error?: { status?: string; message?: string; details?: { errorCode?: string }[] } }).error;
      status = e?.status ?? "";
      msg = e?.message ?? "";
      if (e?.details?.some((d) => d.errorCode === "UNREGISTERED")) status = "UNREGISTERED";
    } catch {
      // no JSON body
    }
    if (res.status === 404 && status === "UNREGISTERED") return "unregistered";
    if (res.status === 400 && status === "INVALID_ARGUMENT" && /token/i.test(msg)) return "unregistered";
    console.error("mobile-push: fcm", res.status, status || "error");
    return "failed";
  };
}
