// Supabase Edge Function `community` (Deno). The website's /community/ board posts here.
// The rules are in logic.ts; this file wires them to the database and to Resend.
//
// Secrets: RESEND_API_KEY (optional: without it new posts are only stored), CONTACT_TO and
// CONTACT_FROM (shared with `contact`). Visitors aren't signed in, so the gateway's JWT check is off
// (config.toml); the origin allowlist, the trap field and the per-IP hourly limits stand in.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleCommunity, type NewPost, type PublicPost } from "./logic.ts";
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

const PUBLIC_COLUMNS = "id, created_at, kind, title, body, platform, app_version, author, status, reply, votes";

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

function resendSender(): ((p: NewPost & { id: string }) => Promise<boolean>) | null {
  const key = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  if (!key) return null;
  const to = (Deno.env.get("CONTACT_TO") ?? "hello@mail.elevateai360.com").trim();
  const from = (Deno.env.get("CONTACT_FROM") ?? "Clowder website <onboarding@resend.dev>").trim();
  return async (p) => {
    const label = p.kind === "bug" ? "Bug" : "Idea";
    const meta = [p.author && `From: ${p.author}`, p.email && `Email: ${p.email}`, p.platform && `Platform: ${p.platform}`, p.app_version && `Version: ${p.app_version}`, `Post id: ${p.id}`]
      .filter(Boolean) as string[];
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        ...(p.email ? { reply_to: p.email } : {}),
        subject: `Clowder community ${label.toLowerCase()}: ${p.title.slice(0, 90)}`,
        text: `${p.title}\n\n${p.body}\n\n${meta.join("\n")}`,
        html: `<h2>${esc(label)}: ${esc(p.title)}</h2><p style="white-space:pre-wrap">${esc(p.body)}</p><p>${meta.map(esc).join("<br>")}</p>`,
      }),
    });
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
    const out = await handleCommunity(raw, ipHash, {
      hash: sha256,
      async list(q) {
        const { data, error } = await db.rpc("community_list", {
          p_kind: q.kind, p_status: q.status, p_sort: q.sort, p_q: q.q, p_limit: q.limit, p_offset: q.offset, p_voter: q.voter,
        });
        if (error) throw error;
        const rows = (data ?? []) as Array<PublicPost & { total: number }>;
        return { posts: rows.map(({ total: _t, ...p }) => p), total: rows.length ? Number(rows[0].total) : 0 };
      },
      async counts() {
        const { data, error } = await db.rpc("community_counts");
        if (error) throw error;
        return (data ?? []) as Array<{ kind: string; status: string; n: number }>;
      },
      async recentPosts(hash, since) {
        const { count, error } = await db.from("community_posts").select("id", { count: "exact", head: true }).eq("ip_hash", hash).gte("created_at", since);
        if (error) throw error;
        return count ?? 0;
      },
      async recentVotes(hash, since) {
        const { count, error } = await db.from("community_votes").select("post_id", { count: "exact", head: true }).eq("ip_hash", hash).gte("created_at", since);
        if (error) throw error;
        return count ?? 0;
      },
      async save(p) {
        const { data, error } = await db
          .from("community_posts")
          .insert({ kind: p.kind, title: p.title, body: p.body, platform: p.platform, app_version: p.app_version, author: p.author, email: p.email, ip_hash: p.ipHash })
          .select(PUBLIC_COLUMNS)
          .single();
        if (error) throw error;
        return { ...(data as Omit<PublicPost, "voted">), voted: false };
      },
      async vote(postId, voter, hash, up) {
        const { data, error } = await db.rpc("community_vote", { p_post: postId, p_voter: voter, p_ip: hash, p_up: up });
        if (error) throw error;
        const row = (data ?? [])[0] as { vote_count: number; has_voted: boolean } | undefined;
        return row ? { votes: row.vote_count, voted: row.has_voted } : null;
      },
      async markEmailed(id) {
        await db.from("community_posts").update({ emailed: true }).eq("id", id);
      },
      email: resendSender(),
      now: () => new Date(),
    });
    return new Response(JSON.stringify(out.body), { status: out.status, headers });
  } catch (err) {
    console.error("community: failed", err instanceof Error ? err.message : "unknown");
    return new Response(JSON.stringify({ error: "The board is having a moment. Try again shortly." }), { status: 500, headers });
  }
});
