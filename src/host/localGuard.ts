/// <reference types="node" />
/**
 * The bar every HTTP server Clowder opens on this computer meets (Bot API, the MCP bridge, the sign-in callbacks):
 *
 * - the Host header names the loopback address (so a website can't reach it through DNS rebinding), or a name the
 *   server is exposed under on purpose (the Bot API over Tailscale, or a cloud desktop's public address);
 * - a browser's cross-site request is refused (an Origin that isn't its own, or Sec-Fetch-Site: cross-site);
 * - tokens are compared in constant time;
 * - tokens never come from the query string, with two exceptions: the one-shot sign-in callbacks (the browser brings
 *   the code there; they check `state`, take one reply that finishes, and close: serveCallback), and the Bot API's
 *   webhook secrets (?token=, because many webhook senders can only be given an address; a secret only starts its own
 *   automation with the body as data).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type http from "node:http";

type Headers = http.IncomingHttpHeaders;

const LOOPBACK = /^(?:127\.0\.0\.1|localhost|\[::1\])$/i;

/** "127.0.0.1:4747" → { name: "127.0.0.1", port: 4747 }; null when it isn't a plain host[:port]. */
function parseHost(host: string | undefined): { name: string; port?: number } | null {
  const m = /^(\[[0-9a-f:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(String(host ?? "").trim());
  if (!m) return null;
  return { name: m[1]!.toLowerCase(), ...(m[2] ? { port: Number(m[2]) } : {}) };
}

/** True when the Host header is this computer's loopback address (on `port`, when given). */
export function loopbackHost(host: string | undefined, port?: number): boolean {
  const h = parseHost(host);
  if (!h || !LOOPBACK.test(h.name)) return false;
  return port === undefined || h.port === port;
}

/** True when the Host header is loopback, or matches one of the names this server is exposed under on purpose. */
export function hostAllowed(host: string | undefined, opts: { port?: number; also?: (name: string) => boolean } = {}): boolean {
  if (loopbackHost(host, opts.port)) return true;
  const h = parseHost(host);
  return !!h && !!opts.also?.(h.name);
}

/** A Tailscale name (machine.tailnet.ts.net): issued by Tailscale, so a website can't point one at this computer. */
export const tailnetName = (name: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/i.test(name);

/**
 * True when a browser sent this from another site: an Origin that isn't one of `own` (none by default, so any Origin
 * at all), or Sec-Fetch-Site saying cross-site or same-site.
 */
export function crossSite(headers: Headers, own: string[] = []): boolean {
  const origin = headers.origin;
  if (origin !== undefined && !own.includes(String(origin))) return true;
  const site = String(headers["sec-fetch-site"] ?? "").toLowerCase();
  return site === "cross-site" || site === "same-site";
}

/** Compare a given token with the expected one in constant time (lengths may differ: both are hashed first). */
export function sameToken(given: string, expected: string): boolean {
  if (!expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b) && given.length === expected.length;
}

/** The Bearer token from the Authorization header only; never the query string. */
export function bearerToken(headers: Headers): string {
  const h = String(headers.authorization ?? "");
  return /^bearer\s+/i.test(h) ? h.replace(/^bearer\s+/i, "").trim() : "";
}

export type Gate = { ok: true } | { ok: false; status: number; why: string };

/** A callback gate; reopen() lets the next reply in after one that didn't finish the sign-in. */
export interface CallbackGate {
  (req: http.IncomingMessage, url: URL): Gate;
  reopen(): void;
}

/**
 * A one-shot sign-in callback on 127.0.0.1:port. A reply passes only when it is a GET navigation (not a page's fetch
 * or image) to the loopback address, carries the expected `state` (when the flow has one we control), and is the
 * first that did: every later reply is refused, and the caller closes the server once the first is handled.
 */
export function callbackGate(port: number, state: string | null): CallbackGate {
  let used = false;
  const gate = (req: http.IncomingMessage, url: URL): Gate => {
    if (!loopbackHost(req.headers.host, port)) return { ok: false, status: 403, why: "That address isn't this computer's." };
    if (req.method !== "GET") return { ok: false, status: 405, why: "Use GET." };
    // a browser marks a web page's own requests (fetch, images, forms in a frame); the sign-in redirect is a navigation
    const mode = req.headers["sec-fetch-mode"];
    if (mode !== undefined && mode !== "navigate") return { ok: false, status: 403, why: "Only the sign-in page's redirect is accepted." };
    if (req.headers.origin !== undefined && req.headers.origin !== "null") return { ok: false, status: 403, why: "Only the sign-in page's redirect is accepted." };
    if (state !== null && !sameToken(url.searchParams.get("state") ?? "", state)) return { ok: false, status: 400, why: "That sign-in reply wasn't for this attempt." };
    if (used) return { ok: false, status: 409, why: "This sign-in reply was already used." };
    used = true;
    return { ok: true };
  };
  return Object.assign(gate, { reopen: () => void (used = false) });
}

/** What a sign-in callback made of one reply: the page to show, and whether the sign-in is over. */
export interface CallbackReply {
  page: string;
  /** true: the attempt ends (signed in, or a real answer like "cancelled"); false: keep listening for the next reply */
  done: boolean;
  message?: string;
}

/**
 * The HTTP server for a one-shot sign-in callback (not yet listening). Replies the gate refuses get `refused(why)` and
 * change nothing; a reply that isn't done (no code, a code that didn't work) shows its page and lets the next one in,
 * so a stray or forged reply can't end the user's sign-in. The first reply that is done calls onDone once its page is
 * sent; the caller then closes the server.
 */
export function serveCallback(opts: {
  port: number;
  path: string;
  state: string | null;
  handle: (url: URL) => Promise<CallbackReply>;
  refused: (why: string) => string;
  onDone: (message?: string) => void;
}): http.Server {
  const gate = callbackGate(opts.port, opts.state);
  const html = (res: http.ServerResponse, status: number) => res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" });
  return createServer((req, res) => {
    const at = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);
    if (at.pathname !== opts.path) {
      res.writeHead(404, { connection: "close" }).end();
      return;
    }
    const pass = gate(req, at);
    if (!pass.ok) {
      html(res, pass.status).end(opts.refused(pass.why));
      return;
    }
    opts
      .handle(at)
      .catch((e: unknown): CallbackReply => ({ page: opts.refused(e instanceof Error ? e.message : String(e)), done: false }))
      .then((reply) => {
        html(res, 200);
        if (reply.done) res.end(reply.page, () => opts.onDone(reply.message));
        else {
          gate.reopen();
          res.end(reply.page);
        }
      });
  });
}
