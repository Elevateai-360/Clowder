// Supabase Edge Function `contact` (Deno). The website's /contact/ form posts here.
// The rules are in logic.ts; this file wires them to the database and to Resend.
//
// Secrets: RESEND_API_KEY (optional: without it messages are only stored), CONTACT_TO (default
// hello@mail.elevateai360.com), CONTACT_FROM (a sender on a domain verified in Resend, e.g.
// "Clowder website <contact@elevateai360.com>"). Visitors aren't signed in, so the gateway's JWT check
// is off (config.toml); the origin allowlist, the trap field and the per-IP hourly limit stand in.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleContact, type ContactInput } from "./logic.ts";
import { serviceKey } from "../_shared/supabase.ts";

const ORIGINS = new Set([
  "https://www.clowder.elevateai360.com",
  "https://clowder.elevateai360.com",
  "https://clowder-website.vercel.app",
  "http://127.0.0.1:5300",
  "http://127.0.0.1:5301",
  "http://127.0.0.1:4400",
  "http://localhost:5300",
]);

function cors(origin: string | null): Record<string, string> {
  const allow = origin && ORIGINS.has(origin) ? origin : "https://www.clowder.elevateai360.com";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function resendSender(): ((m: ContactInput) => Promise<boolean>) | null {
  const key = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  if (!key) return null;
  const to = (Deno.env.get("CONTACT_TO") ?? "hello@mail.elevateai360.com").trim();
  const from = (Deno.env.get("CONTACT_FROM") ?? "Clowder website <onboarding@resend.dev>").trim();
  return async (m) => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: m.email,
        subject: `Clowder contact: ${m.name.slice(0, 80)}`,
        text: `${m.message}\n\nFrom: ${m.name} <${m.email}>`,
        html: `<p style="white-space:pre-wrap">${esc(m.message)}</p><p>From: ${esc(m.name)} &lt;${esc(m.email)}&gt;</p>`,
      }),
    });
    if (!res.ok) console.error("contact: resend rejected", res.status, (await res.text()).slice(0, 500));
    return res.ok;
  };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const headers = { ...cors(origin), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Use POST." }), { status: 405, headers });
  if (origin && !ORIGINS.has(origin)) return new Response(JSON.stringify({ error: "Not allowed." }), { status: 403, headers });

  let raw: unknown;
  try {
    const text = await req.text();
    if (text.length > 20000) return new Response(JSON.stringify({ error: "Too long." }), { status: 413, headers });
    raw = JSON.parse(text);
  } catch {
    return new Response(JSON.stringify({ error: "Send JSON." }), { status: 400, headers });
  }

  const key = serviceKey();
  const url = Deno.env.get("SUPABASE_URL");
  if (!key || !url) return new Response(JSON.stringify({ error: "Not set up." }), { status: 500, headers });
  const db = createClient(url, key, { auth: { persistSession: false } });

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  const ipHash = ip ? await sha256(ip) : null;

  try {
    const out = await handleContact(raw, ipHash, {
      async recentFrom(hash, since) {
        const { count, error } = await db.from("contact_messages").select("id", { count: "exact", head: true }).eq("ip_hash", hash).gte("created_at", since);
        if (error) throw error;
        return count ?? 0;
      },
      async save(m) {
        const { data, error } = await db.from("contact_messages").insert({ name: m.name, email: m.email, message: m.message, ip_hash: m.ipHash }).select("id").single();
        if (error) throw error;
        return data.id as string;
      },
      async markEmailed(id) {
        await db.from("contact_messages").update({ emailed: true }).eq("id", id);
      },
      email: resendSender(),
      now: () => new Date(),
    });
    return new Response(JSON.stringify(out.body), { status: out.status, headers });
  } catch (err) {
    console.error("contact: failed", err instanceof Error ? err.message : "unknown");
    return new Response(JSON.stringify({ error: "Couldn't send. Try again, or email hello@mail.elevateai360.com." }), { status: 500, headers });
  }
});
