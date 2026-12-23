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
 *
 * Only programs reach it (src/host/localGuard.ts): the Host must be this computer's loopback address, its Tailscale
 * name, or a cloud desktop's public address; browser requests are refused. Agent keys only come in the Authorization
 * header. Webhook secrets may also come as ?token=, because many apps that send webhooks can only be given an address;
 * a webhook secret only starts its own automation, and only with the body as data.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { tailnetCaller } from "./tailscale";
import { bearerToken, crossSite, hostAllowed, tailnetName } from "./localGuard";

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
  /** cloud desktop: the public address's host name (CLOWDER_PUBLIC_URL); without one, any Host is accepted there */
  publicHost?: string;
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
    if (!d.publicHost) d.log("bot api: CLOWDER_PUBLIC_URL isn't set, so the Host check is off (any address is accepted)");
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

/** `ask` failing with this: the agent is held back (its ChatGPT plan share), answered 429 with Retry-After */
export class BotApiWait extends Error {
  constructor(message: string, readonly retryAfter: number) {
    super(message);
  }
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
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


/** " from someone@ over Tailscale" when the call came across the tailnet */
const from = (req: http.IncomingMessage) => {
  const who = tailnetCaller(req.headers);
  return who ? ` from ${who} over Tailscale` : "";
};

/**
 * The Host names this server answers to: loopback, a Tailscale name (Tailscale Serve keeps the caller's Host), and on a
 * cloud desktop its public address or a bare IP (the platform's health checks); any, when no public address is
 * configured there, since it listens publicly on purpose. No website can rebind a Tailscale name or an IP to us.
 */
function hostOk(host: string | undefined): boolean {
  const pub = deps?.publicPort ? (deps.publicHost ?? "").toLowerCase() : "";
  if (deps?.publicPort && !pub) return true;
  const ip = (name: string) => /^(\d{1,3}\.){3}\d{1,3}$|^\[[0-9a-f:]+\]$/i.test(name);
  return hostAllowed(host, { also: (name) => tailnetName(name) || (!!pub && (name === pub || ip(name))) });
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (!hostOk(req.headers.host)) return send(res, 403, { error: "Wrong address." });
  // only programs, never a web page in a browser (any Origin at all is refused)
  if (crossSite(req.headers)) return send(res, 403, { error: "Browser requests aren't allowed." });
  if (req.method === "GET" && url.pathname === "/v1/health") return send(res, 200, { ok: true });
  if (req.method !== "POST") return send(res, 405, { error: "Use POST." });

  const bot = url.pathname.match(/^\/v1\/bots\/([\w-]{1,80})\/messages$/);
  if (bot) {
    const botId = bot[1]!;
    const hash = saved.keys[botId];
    if (!hash || !same(sha(bearerToken(req.headers)), hash)) return send(res, 401, { error: "Wrong or missing key." });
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
      if (error instanceof BotApiWait) return send(res, 429, { error: error.message, retryAfter: error.retryAfter }, { "retry-after": String(error.retryAfter) });
      return send(res, 502, { error: error instanceof Error ? error.message : "The agent couldn't answer." });
    }
  }

  const hook = url.pathname.match(/^\/v1\/hooks\/([\w-]{1,80})$/);
  if (hook) {
    const h = saved.hooks[hook[1]!];
    // the one place a secret may come in the address: many webhook senders can't set headers
    const given = bearerToken(req.headers) || url.searchParams.get("token") || "";
    if (!h || !same(sha(given), h.hash)) return send(res, 401, { error: "Wrong or missing secret." });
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
