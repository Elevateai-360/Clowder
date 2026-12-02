/// <reference types="node" />
/**
 * Bot API and webhooks: a small HTTP server on 127.0.0.1 (this computer only).
 *
 *   POST /v1/bots/<botId>/messages   Authorization: Bearer <agent key>   {"text": "..."}
 *        → {"reply": "..."}   The agent answers from its instructions, with no tools.
 *   POST /v1/hooks/<hookId>          Authorization: Bearer <hook secret> (or ?token=)
 *        → 202   Runs the automation the hook belongs to, with the body as input.
 *
 * Off until you turn it on. Keys and secrets are shown once; only their
 * SHA-256 is stored. Each key is limited to 30 requests a minute.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { tailnetCaller } from "./tailscale";

interface Saved {
  enabled: boolean;
  port: number;
  keys: Record<string, string>;
  hooks: Record<string, { hash: string; automationId: string }>;
}

export interface ApiStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  error?: string;
  /** agents that have a key */
  bots: string[];
  hooks: { hookId: string; automationId: string }[];
}

interface Deps {
  dir: string;
  /** an agent answers one message (no tools) */
  ask: (botId: string, text: string) => Promise<string>;
  /** an automation runs with what the other app sent */
  hook: (automationId: string, payload: string) => Promise<boolean>;
  audit: (summary: string) => void;
  log: (line: string) => void;
  /** cloud desktop: listen on every interface at this port, always on (the host adds HTTPS) */
  publicPort?: number;
  /** a desktop shares its key and secret hashes so a cloud desktop accepts the same ones */
  onShare?: (shared: { keys: Record<string, string>; hooks: Saved["hooks"] }) => void;
}

const MAX_BODY = 64 * 1024;
const PER_MINUTE = 30;

let deps: Deps | null = null;
let saved: Saved = { enabled: false, port: 4747, keys: {}, hooks: {} };
let server: http.Server | null = null;
let lastError: string | undefined;
const hits = new Map<string, number[]>();

const file = () => path.join(deps!.dir, "bot-api.json");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const validId = (id: string) => /^[\w-]{1,80}$/.test(id);

function persist(): void {
  fs.writeFileSync(file(), JSON.stringify(saved), { encoding: "utf8", mode: 0o600 });
  if (!deps?.publicPort) deps?.onShare?.({ keys: saved.keys, hooks: saved.hooks });
}

/** A desktop's key and secret hashes arrived (cloud desktop only). */
export function applyShared(doc: unknown): void {
  if (!deps?.publicPort || !doc || typeof doc !== "object") return;
  const d = doc as { keys?: unknown; hooks?: unknown };
  const hex = /^[0-9a-f]{64}$/;
  const keys: Record<string, string> = {};
  for (const [k, v] of Object.entries((d.keys as Record<string, unknown>) ?? {})) if (validId(k) && typeof v === "string" && hex.test(v)) keys[k] = v;
  const hooks: Saved["hooks"] = {};
  for (const [k, v] of Object.entries((d.hooks as Record<string, { hash?: unknown; automationId?: unknown }>) ?? {})) {
    if (validId(k) && v && typeof v.hash === "string" && hex.test(v.hash) && typeof v.automationId === "string" && validId(v.automationId)) hooks[k] = { hash: v.hash, automationId: v.automationId };
  }
  saved = { ...saved, keys, hooks };
  fs.writeFileSync(file(), JSON.stringify(saved), { encoding: "utf8", mode: 0o600 });
}

export function initBotApi(d: Deps): void {
  deps = d;
  try {
    saved = { ...saved, ...(JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<Saved>) };
  } catch {
    /* first run */
  }
  if (d.publicPort) {
    saved.port = d.publicPort;
    saved.enabled = true;
  }
  if (saved.enabled) void start();
}

export function apiStatus(): ApiStatus {
  return {
    enabled: saved.enabled,
    running: !!server?.listening,
    port: saved.port,
    error: lastError,
    bots: Object.keys(saved.keys),
    hooks: Object.entries(saved.hooks).map(([hookId, h]) => ({ hookId, automationId: h.automationId })),
  };
}

function limited(id: string): boolean {
  const now = Date.now();
  const list = (hits.get(id) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(id, list);
  return list.length > PER_MINUTE;
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        // stop keeping it, but let the request finish so the caller gets the error
        req.removeAllListeners("data");
        req.resume();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function bearer(req: http.IncomingMessage, url: URL): string {
  const h = String(req.headers.authorization ?? "");
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : (url.searchParams.get("token") ?? "");
}

/** " from someone@ over Tailscale" when the call came across the tailnet */
const from = (req: http.IncomingMessage) => {
  const who = tailnetCaller(req.headers);
  return who ? ` from ${who} over Tailscale` : "";
};

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  // only programs on this computer, never a web page in a browser
  if (req.headers.origin) return send(res, 403, { error: "Browser requests aren't allowed." });
  if (req.method === "GET" && url.pathname === "/v1/health") return send(res, 200, { ok: true });
  if (req.method !== "POST") return send(res, 405, { error: "Use POST." });

  const bot = url.pathname.match(/^\/v1\/bots\/([\w-]{1,80})\/messages$/);
  if (bot) {
    const botId = bot[1]!;
    const hash = saved.keys[botId];
    if (!hash || !same(sha(bearer(req, url)), hash)) return send(res, 401, { error: "Wrong or missing key." });
    if (limited("bot:" + botId)) return send(res, 429, { error: "Too many requests; wait a minute." });
    let text = "";
    try {
      const raw = await readBody(req);
      text = String((JSON.parse(raw || "{}") as { text?: unknown }).text ?? "").trim();
    } catch {
      return send(res, 400, { error: 'Send JSON like {"text": "..."} (at most 64 KB).' });
    }
    if (!text) return send(res, 400, { error: "Empty message." });
    deps!.audit(`Bot API message for ${botId} (${text.length} chars)${from(req)}`);
    try {
      return send(res, 200, { reply: await deps!.ask(botId, text.slice(0, 20_000)) });
    } catch (error) {
      return send(res, 502, { error: error instanceof Error ? error.message : "The agent couldn't answer." });
    }
  }

  const hook = url.pathname.match(/^\/v1\/hooks\/([\w-]{1,80})$/);
  if (hook) {
    const h = saved.hooks[hook[1]!];
    if (!h || !same(sha(bearer(req, url)), h.hash)) return send(res, 401, { error: "Wrong or missing secret." });
    if (limited("hook:" + hook[1])) return send(res, 429, { error: "Too many requests; wait a minute." });
    let payload = "";
    try {
      payload = await readBody(req);
    } catch {
      return send(res, 413, { error: "Body too large (64 KB max)." });
    }
    deps!.audit(`Webhook received for automation ${h.automationId} (${payload.length} bytes)${from(req)}`);
    const ok = await deps!.hook(h.automationId, payload).catch(() => false);
    return send(res, ok ? 202 : 404, ok ? { accepted: true } : { error: "That automation no longer exists or is off." });
  }

  return send(res, 404, { error: "Not found." });
}

async function start(): Promise<void> {
  await stop();
  lastError = undefined;
  server = http.createServer((req, res) => {
    handle(req, res).catch(() => send(res, 500, { error: "Something went wrong." }));
  });
  await new Promise<void>((resolve) => {
    server!.once("error", (e: NodeJS.ErrnoException) => {
      lastError = e.code === "EADDRINUSE" ? `Port ${saved.port} is in use; pick another.` : e.message;
      server = null;
      resolve();
    });
    const host = deps?.publicPort ? "0.0.0.0" : "127.0.0.1";
    server!.listen(saved.port, host, () => {
      deps?.log(`bot api: listening on ${host}:${saved.port}`);
      resolve();
    });
  });
}

async function stop(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise<void>((r) => s.close(() => r()));
}

export async function setEnabled(on: boolean, port?: number): Promise<ApiStatus> {
  if (deps?.publicPort) throw new Error("On a cloud desktop the Bot API is always on, at the host's address.");
  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Pick a port between 1024 and 65535.");
    saved.port = port;
  }
  saved.enabled = on;
  persist();
  if (on) await start();
  else await stop();
  deps?.audit(on ? `Bot API turned on (port ${saved.port})` : "Bot API turned off");
  return apiStatus();
}

/** A new key for one agent; the old one stops working. Shown once. */
export function newKey(botId: string): string {
  if (deps?.publicPort) throw new Error("Create keys in the desktop app; they reach the cloud desktop by themselves.");
  if (!validId(botId)) throw new Error("bad agent id");
  const key = "clw_" + randomBytes(24).toString("base64url");
  saved.keys[botId] = sha(key);
  persist();
  deps?.audit(`Bot API key created for ${botId}`);
  return key;
}

export function revokeKey(botId: string): ApiStatus {
  delete saved.keys[botId];
  persist();
  deps?.audit(`Bot API key revoked for ${botId}`);
  return apiStatus();
}

/** A webhook address and secret for one automation. Shown once. */
export function newHook(automationId: string): { hookId: string; secret: string; url: string } {
  if (!validId(automationId)) throw new Error("bad automation id");
  for (const [id, h] of Object.entries(saved.hooks)) if (h.automationId === automationId) delete saved.hooks[id];
  const hookId = "hk_" + randomBytes(9).toString("base64url");
  const secret = "whs_" + randomBytes(24).toString("base64url");
  saved.hooks[hookId] = { hash: sha(secret), automationId };
  persist();
  deps?.audit(`Webhook created for automation ${automationId}`);
  return { hookId, secret, url: `http://127.0.0.1:${saved.port}/v1/hooks/${hookId}` };
}

export function removeHooksFor(automationId: string): ApiStatus {
  for (const [id, h] of Object.entries(saved.hooks)) if (h.automationId === automationId) delete saved.hooks[id];
  persist();
  return apiStatus();
}

export function stopBotApi(): void {
  void stop();
}
