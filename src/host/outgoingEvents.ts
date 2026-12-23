/// <reference types="node" />
/**
 * Outgoing events: Clowder tells other apps (Zapier, n8n, a script) when a
 * run finishes, an approval is waiting, a task changes or an automation fails.
 *
 * Settings → Bot API & webhooks → Outgoing events. Each endpoint has its own
 * signing secret, shown once and kept in the vault (bound to the endpoint's
 * origin, so it can only ever be used for that address).
 *
 * Each delivery is a POST with:
 *   Clowder-Event-Id: <event id>
 *   Clowder-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>
 *   Content-Type: application/json
 *   User-Agent: Clowder-Webhooks/1
 *
 * Rules:
 * - https only, except http://localhost, http://127.0.0.1 and http://[::1]
 * - redirects aren't followed, a delivery times out after 10 s, the reply body is ignored
 * - any 2xx is delivered; anything else retries after 1 min, 5 min, 30 min, 2 h, 6 h,
 *   12 h and 24 h, then is dropped with a line in the delivery log
 * - the queue is saved in an owner-only file and survives a restart
 * - an endpoint only gets events raised after it was added
 * - the secret never reaches a log; the log shows the endpoint's host and path only
 */
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

export const EVENT_TYPES = ["run.finished", "approval.needed", "task.changed", "automation.failed"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Minutes to wait before each retry; after the last one fails, the delivery is dropped. */
export const RETRY_AFTER_MS = [1, 5, 30, 120, 360, 720, 1440].map((m) => m * 60_000);
const TIMEOUT_MS = 10_000;
const MAX_BODY = 64 * 1024;
const MAX_QUEUE = 1000;
/** the queue file stays under this; the oldest deliveries go first */
export const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
/** queue and log writes are batched to at most one a second (endpoint changes are written at once) */
const SAVE_EVERY_MS = 1000;
const LOG_KEEP = 50;
const MAX_ENDPOINTS = 20;

export interface Endpoint {
  id: string;
  url: string;
  events: EventType[];
  /** run.finished carries the first line of the result only when this is on */
  includeResult: boolean;
  enabled: boolean;
  createdAt: number;
}

export interface DeliveryLine {
  at: number;
  event: string;
  eventId: string;
  /** "delivered", "retrying", "dropped" or "failed" (a test event) */
  status: "delivered" | "retrying" | "dropped" | "failed";
  attempts: number;
  /** what went wrong, with no text from the other side: "HTTP 500", "timed out", "ECONNREFUSED" */
  note?: string;
}

/** What the page sees: no full address (its query may hold a token), never the secret. */
export interface EndpointView {
  id: string;
  /** host and path only */
  display: string;
  events: EventType[];
  includeResult: boolean;
  enabled: boolean;
  createdAt: number;
  pending: number;
  log: DeliveryLine[];
}

interface Queued {
  id: string;
  endpointId: string;
  eventId: string;
  type: string;
  body: string;
  attempts: number;
  nextAt: number;
  /** a test event is tried once and never retried */
  test?: boolean;
}

interface Saved {
  endpoints: Endpoint[];
  queue: Queued[];
  log: Record<string, DeliveryLine[]>;
}

export interface PostResult {
  /** the HTTP status, or 0 when nothing came back */
  status: number;
  /** a short code for a failure with no status: "timed out", "ECONNREFUSED" */
  error?: string;
}

export interface OutgoingDeps {
  dir: string;
  setSecret: (id: string, value: string, forUrl: string) => void;
  removeSecret: (id: string) => void;
  /** the secret, only for an address on the origin it is bound to */
  secretFor: (id: string, url: string) => string;
  log?: (line: string) => void;
  now?: () => number;
  /** sends one delivery; tests replace it (the real one never follows a redirect) */
  post?: (url: string, headers: Record<string, string>, body: string) => Promise<PostResult>;
  /** schedules the next look at the queue; tests drive it by hand */
  schedule?: (fn: () => void, ms: number) => () => void;
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const vaultId = (endpointId: string) => `outgoing-${endpointId}`;

/** Checks an endpoint address; returns it normalised, or throws with a plain reason. */
export function checkUrl(raw: unknown): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new Error("Enter the full address, starting with https://.");
  }
  if (url.username || url.password) throw new Error("Put any key in a header or the path, not before the address.");
  if (url.protocol === "http:" && !LOCAL.has(url.hostname)) throw new Error("Use https://. Plain http:// only works for localhost, 127.0.0.1 and [::1].");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Use https://.");
  if (url.href.length > 2000) throw new Error("That address is too long.");
  url.hash = "";
  return url.href;
}

/** Host and path, for the settings list and the delivery log. */
export function displayUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return "(bad address)";
  }
}

/** The Clowder-Signature header for one body at one time. */
export function signature(secret: string, body: string, unixSeconds: number): string {
  const mac = createHmac("sha256", secret).update(`${unixSeconds}.${body}`).digest("hex");
  return `t=${unixSeconds},v1=${mac}`;
}

/** The real delivery: one POST, no redirects, 10 s, reply body ignored. */
export function realPost(url: string, headers: Record<string, string>, body: string, timeoutMs = TIMEOUT_MS): Promise<PostResult> {
  return new Promise((resolve) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    let settled = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const done = (r: PostResult) => {
      if (settled) return;
      settled = true;
      if (limit) clearTimeout(limit);
      resolve(r);
    };
    let req: http.ClientRequest;
    try {
      req = lib.request(u, { method: "POST", headers: { ...headers, "content-length": String(Buffer.byteLength(body)) }, timeout: timeoutMs }, (res) => {
        // Node's http never follows a redirect; a 3xx is simply not a 2xx
        res.resume();
        done({ status: res.statusCode ?? 0 });
      });
    } catch {
      // a bad header value or the like throws before there's a request to time or destroy
      return done({ status: 0, error: "request refused" });
    }
    // a hard limit on the whole delivery: the socket timeout alone resets on every trickle of data
    limit = setTimeout(() => {
      req.destroy();
      done({ status: 0, error: "timed out" });
    }, timeoutMs);
    req.on("timeout", () => {
      req.destroy();
      done({ status: 0, error: "timed out" });
    });
    req.on("error", (e: NodeJS.ErrnoException) => done({ status: 0, error: e.code && /^E[A-Z_]+$/.test(e.code) ? e.code : "connection failed" }));
    req.end(body);
  });
}

const shortId = (prefix: string) => prefix + randomBytes(9).toString("base64url");

export class OutgoingEvents {
  private saved: Saved = { endpoints: [], queue: [], log: {} };
  /** endpoints with a delivery on the way: one at a time each, so a slow one never holds up the rest */
  private inFlight = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelTimer: (() => void) | null = null;
  private readonly now: () => number;
  private readonly post: NonNullable<OutgoingDeps["post"]>;
  private readonly schedule: NonNullable<OutgoingDeps["schedule"]>;

  constructor(private readonly deps: OutgoingDeps) {
    this.now = deps.now ?? Date.now;
    this.post = deps.post ?? realPost;
    this.schedule =
      deps.schedule ??
      ((fn, ms) => {
        const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1));
        t.unref?.();
        return () => clearTimeout(t);
      });
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(), "utf8")) as Partial<Saved>;
      this.saved = {
        endpoints: Array.isArray(raw.endpoints) ? raw.endpoints : [],
        queue: Array.isArray(raw.queue) ? raw.queue : [],
        log: raw.log && typeof raw.log === "object" ? raw.log : {},
      };
    } catch {
      /* first run, or a damaged file: start empty */
    }
    this.wake();
  }

  private file(): string {
    return path.join(this.deps.dir, "outgoing-events.json");
  }

  /** Writes now (endpoint changes, and on quit). */
  private persist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    // write then rename, so a crash mid-write never loses the queue
    const tmp = this.file() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.saved), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file());
  }

  /** Writes within a second, batching a burst of events and deliveries into one write. */
  private persistSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        this.persist();
      } catch {
        /* the next change tries again */
      }
    }, SAVE_EVERY_MS);
    this.saveTimer.unref?.();
  }

  /** Any batched write, now. */
  flush(): void {
    if (this.saveTimer) this.persist();
  }

  private note(endpointId: string, line: DeliveryLine): void {
    const list = [...(this.saved.log[endpointId] ?? []), line].slice(-LOG_KEEP);
    this.saved.log[endpointId] = list;
  }

  /* ------------------------------------------------------------ endpoints */

  list(): EndpointView[] {
    return this.saved.endpoints.map((e) => ({
      id: e.id,
      display: displayUrl(e.url),
      events: [...e.events],
      includeResult: e.includeResult,
      enabled: e.enabled,
      createdAt: e.createdAt,
      pending: this.saved.queue.filter((q) => q.endpointId === e.id).length,
      log: [...(this.saved.log[e.id] ?? [])].reverse(),
    }));
  }

  /** Adds an endpoint; returns its signing secret, which is never shown again. */
  add(input: { url?: unknown; events?: unknown; includeResult?: unknown }): { endpoint: EndpointView; secret: string } {
    const url = checkUrl(input.url);
    const events = (Array.isArray(input.events) ? input.events : []).filter((e): e is EventType => EVENT_TYPES.includes(e as EventType));
    if (!events.length) throw new Error("Pick at least one event.");
    if (this.saved.endpoints.length >= MAX_ENDPOINTS) throw new Error(`At most ${MAX_ENDPOINTS} endpoints.`);
    const endpoint: Endpoint = { id: shortId("ep_"), url, events: [...new Set(events)], includeResult: input.includeResult === true, enabled: true, createdAt: this.now() };
    const secret = "whsec_" + randomBytes(32).toString("base64url");
    this.deps.setSecret(vaultId(endpoint.id), secret, url);
    this.saved.endpoints.push(endpoint);
    try {
      this.persist();
    } catch (error) {
      this.saved.endpoints.pop();
      this.deps.removeSecret(vaultId(endpoint.id));
      throw error;
    }
    this.deps.log?.(`outgoing events: endpoint added for ${displayUrl(url)}`);
    return { endpoint: this.list().find((e) => e.id === endpoint.id)!, secret };
  }

  update(id: string, patch: { enabled?: unknown; events?: unknown; includeResult?: unknown }): EndpointView[] {
    const e = this.saved.endpoints.find((x) => x.id === id);
    if (!e) throw new Error("That endpoint is gone.");
    if (typeof patch.enabled === "boolean") e.enabled = patch.enabled;
    if (typeof patch.includeResult === "boolean") e.includeResult = patch.includeResult;
    if (Array.isArray(patch.events)) {
      const events = patch.events.filter((x): x is EventType => EVENT_TYPES.includes(x as EventType));
      if (!events.length) throw new Error("Pick at least one event.");
      e.events = [...new Set(events)];
    }
    this.persist();
    if (e.enabled) this.wake();
    return this.list();
  }

  remove(id: string): EndpointView[] {
    if (!this.saved.endpoints.some((e) => e.id === id)) return this.list();
    this.saved.endpoints = this.saved.endpoints.filter((e) => e.id !== id);
    this.saved.queue = this.saved.queue.filter((q) => q.endpointId !== id);
    delete this.saved.log[id];
    this.persist();
    this.deps.removeSecret(vaultId(id));
    return this.list();
  }

  /* --------------------------------------------------------------- events */

  private bodyFor(eventId: string, type: string, at: number, data: Record<string, unknown>): string | null {
    let body = JSON.stringify({ id: eventId, type, at: new Date(at).toISOString(), data });
    if (Buffer.byteLength(body) > MAX_BODY) {
      // only free text can make it this big: drop it rather than the event
      const { result: _r, reason: _why, title: _t, ...rest } = data;
      body = JSON.stringify({ id: eventId, type, at: new Date(at).toISOString(), data: { ...rest, truncated: true } });
    }
    return Buffer.byteLength(body) > MAX_BODY ? null : body;
  }

  private enqueue(item: Queued): void {
    this.saved.queue.push(item);
    let bytes = this.saved.queue.reduce((n, q) => n + Buffer.byteLength(q.body), 0);
    while (this.saved.queue.length > MAX_QUEUE || (bytes > MAX_QUEUE_BYTES && this.saved.queue.length > 1)) {
      const dropped = this.saved.queue.shift()!;
      bytes -= Buffer.byteLength(dropped.body);
      this.note(dropped.endpointId, { at: this.now(), event: dropped.type, eventId: dropped.eventId, status: "dropped", attempts: dropped.attempts, note: "queue full" });
    }
  }

  /**
   * An event happened in the app. Each enabled endpoint that wants it gets its
   * own copy; `data.result` is kept only for endpoints that opted in.
   */
  raise(type: string, data: Record<string, unknown>): number {
    if (!EVENT_TYPES.includes(type as EventType)) return 0;
    const wanting = this.saved.endpoints.filter((e) => e.enabled && e.events.includes(type as EventType));
    if (!wanting.length) return 0;
    const at = this.now();
    const eventId = shortId("evt_");
    let queued = 0;
    for (const e of wanting) {
      const { result, ...rest } = data;
      // the first line only, even if the page sent more
      const line = typeof result === "string" ? (result.trim().split(/\r?\n/)[0] ?? "").slice(0, 500) : "";
      const body = this.bodyFor(eventId, type, at, e.includeResult && line ? { ...rest, result: line } : rest);
      if (!body) continue;
      this.enqueue({ id: shortId("dl_"), endpointId: e.id, eventId, type, body, attempts: 0, nextAt: at });
      queued++;
    }
    if (queued) {
      this.persistSoon();
      this.wake();
    }
    return queued;
  }

  /** Send test event: one try, right away; the result shows in the delivery log. */
  async sendTest(id: string): Promise<DeliveryLine> {
    const e = this.saved.endpoints.find((x) => x.id === id);
    if (!e) throw new Error("That endpoint is gone.");
    const at = this.now();
    const eventId = shortId("evt_");
    const body = this.bodyFor(eventId, "test", at, { message: "A test event from Clowder." })!;
    const item: Queued = { id: shortId("dl_"), endpointId: e.id, eventId, type: "test", body, attempts: 0, nextAt: at, test: true };
    return this.deliver(e, item);
  }

  /* ------------------------------------------------------------- delivery */

  private async deliver(e: Endpoint, item: Queued): Promise<DeliveryLine> {
    item.attempts++;
    const secret = this.deps.secretFor(vaultId(e.id), e.url);
    let r: PostResult;
    if (!secret) r = { status: 0, error: "signing secret missing" };
    else {
      const headers = {
        "content-type": "application/json",
        "user-agent": "Clowder-Webhooks/1",
        "clowder-event-id": item.eventId,
        "clowder-signature": signature(secret, item.body, Math.floor(this.now() / 1000)),
      };
      try {
        r = await this.post(e.url, headers, item.body);
      } catch {
        r = { status: 0, error: "connection failed" };
      }
    }
    const ok = r.status >= 200 && r.status < 300;
    const note = ok ? undefined : r.status ? `HTTP ${r.status}${r.status >= 300 && r.status < 400 ? " (redirects aren't followed)" : ""}` : r.error ?? "connection failed";
    const last = item.test || item.attempts > RETRY_AFTER_MS.length;
    const line: DeliveryLine = { at: this.now(), event: item.type, eventId: item.eventId, status: ok ? "delivered" : item.test ? "failed" : last ? "dropped" : "retrying", attempts: item.attempts, ...(note ? { note } : {}) };
    this.note(e.id, line);
    if (!ok && !item.test && last) this.deps.log?.(`outgoing events: dropped ${item.type} for ${displayUrl(e.url)} after ${item.attempts} tries (${note})`);
    if (!ok && !last) item.nextAt = this.now() + RETRY_AFTER_MS[item.attempts - 1]!;
    else this.saved.queue = this.saved.queue.filter((q) => q.id !== item.id);
    this.persistSoon();
    return line;
  }

  /** Delivers what's due: each endpoint one delivery at a time, endpoints side by side. */
  async pump(): Promise<void> {
    const now = this.now();
    const work: Promise<void>[] = [];
    for (const e of this.saved.endpoints) {
      if (!e.enabled || this.inFlight.has(e.id)) continue;
      if (this.saved.queue.some((q) => q.endpointId === e.id && q.nextAt <= now)) work.push(this.drain(e.id));
    }
    await Promise.all(work);
    this.arm();
  }

  private async drain(endpointId: string): Promise<void> {
    this.inFlight.add(endpointId);
    try {
      for (;;) {
        const e = this.saved.endpoints.find((x) => x.id === endpointId);
        if (!e?.enabled) break;
        const now = this.now();
        const due = this.saved.queue.filter((q) => q.endpointId === endpointId && q.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt)[0];
        if (!due) break;
        await this.deliver(e, due);
      }
    } finally {
      this.inFlight.delete(endpointId);
      // its next retry (or what came in meanwhile) is timed now that it's free
      this.arm();
    }
  }

  private wake(): void {
    void this.pump().catch(() => undefined);
  }

  /**
   * The next time something in the queue is due. For the timer, endpoints with a delivery on the
   * way are left out: their due item is already being handled, and counting it would re-arm at 0 ms
   * over and over until that delivery ends (drain() arms again when it does).
   */
  nextDue(skipInFlight = false): number | null {
    const live = new Set(this.saved.endpoints.filter((e) => e.enabled && !(skipInFlight && this.inFlight.has(e.id))).map((e) => e.id));
    const times = this.saved.queue.filter((q) => live.has(q.endpointId)).map((q) => q.nextAt);
    return times.length ? Math.min(...times) : null;
  }

  private arm(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const next = this.nextDue(true);
    if (next === null) return;
    this.cancelTimer = this.schedule(() => this.wake(), Math.max(0, next - this.now()));
  }

  /** App quitting: no more timers, and anything batched is written. */
  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    try {
      this.flush();
    } catch {
      /* nothing more to do on the way out */
    }
  }
}
