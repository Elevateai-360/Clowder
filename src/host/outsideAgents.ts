/// <reference types="node" />
/**
 * Outside agents (MCP): Claude Code, Claude desktop or Codex talking to the
 * running Clowder through `Clowder --mcp-server` (electron/outside-mcp.cjs).
 *
 * That stdio server is a thin client. It reads `outside-agent-token.json` from
 * userData (owner-only), then challenges this endpoint before sending the
 * token: it sends a random nonce to `/instance`, and only this app, which holds
 * the instance key written beside the token, can answer HMAC(instanceKey,
 * nonce). A program that took the port and replays an old answer gets no
 * token. So no token ever sits in another app's config, and it's never handed
 * to some other program. `/instance` isn't served while outside agents are off.
 *
 * On Windows the token file's privacy rests on the %APPDATA% folder's ACL (only
 * the user and SYSTEM); 0600 is applied too, which matters on macOS and Linux.
 *
 * Every call is checked here, whatever the stdio server says:
 * - the feature must be on (the setting is read on every call; unreadable = off)
 * - the token must match
 * - the tool must be on the allowlist (read, draft, stop; never send, run or approve)
 * Every call, allowed or refused, goes to the activity log (last 200), with a
 * short summary of its arguments and never a message body.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { isOutsideTool } from "../lib/outsideTools";

const MAX_BODY = 256 * 1024;
const KEEP = 200;

export interface OutsideActivity {
  at: number;
  tool: string;
  /** a short summary of the arguments; message text only as a length */
  args: string;
  result: "ok" | "failed" | "refused";
  note?: string;
  client?: string;
}

export interface OutsideStatus {
  enabled: boolean;
  running: boolean;
  port: number;
}

export interface OutsideDeps {
  dir: string;
  /** the page runs the tool against its state */
  askPage: (tool: string, args: Record<string, unknown>, client: string) => Promise<{ ok: boolean; text: string; data?: unknown }>;
  log?: (line: string) => void;
  audit?: (summary: string) => void;
  /** a new activity line, for an open Settings panel */
  onActivity?: (entry: OutsideActivity) => void;
}

export const TOKEN_FILE = "outside-agent-token.json";
const SETTINGS_FILE = "outside-agents.json";
const ACTIVITY_FILE = "outside-activity.json";

/** Arguments, made safe to keep: ids and small numbers as they are, free text only as a length. */
export function summarizeArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args).slice(0, 8)) {
    const key = k.replace(/[^\w-]/g, "").slice(0, 30);
    if (typeof v === "number" || typeof v === "boolean") parts.push(`${key}=${v}`);
    else if (typeof v === "string") {
      // text and descriptions are bodies; ids, names and statuses are short and safe
      if (/^(text|description|message|body|content)$/i.test(key) || v.length > 60 || /\s{2,}|\n/.test(v)) parts.push(`${key}: ${v.length} chars`);
      else parts.push(`${key}=${v.replace(/[^\w .:@#/-]/g, "").slice(0, 60)}`);
    } else if (v !== undefined && v !== null) parts.push(`${key}: (${Array.isArray(v) ? "list" : typeof v})`);
  }
  return parts.join(", ");
}

/** the client's own name for itself (unverified), cleaned; the page decides whether it may be shown */
const cleanClient = (v: unknown) => (typeof v === "string" ? v.replace(/[^\w .()-]/g, "").trim().slice(0, 40) : "");
const shownClient = (name: string) => (name ? `Outside agent (${name})` : "Outside agent");

export class OutsideAgents {
  private server: http.Server | null = null;
  private port = 0;
  private instance = "";
  /** proves this app is the one beside the token; new each time it starts listening */
  private instanceKey = "";
  private token = "";
  private activityList: OutsideActivity[] = [];
  /** calls without the right token: one in-memory line per minute with a count, never saved */
  private strangers: { minute: number; line: OutsideActivity } | null = null;

  constructor(private readonly deps: OutsideDeps) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.path(ACTIVITY_FILE), "utf8")) as unknown;
      if (Array.isArray(raw)) this.activityList = raw.slice(-KEEP) as OutsideActivity[];
    } catch {
      /* none yet */
    }
    try {
      const t = JSON.parse(fs.readFileSync(this.path(TOKEN_FILE), "utf8")) as { token?: unknown };
      if (typeof t.token === "string" && t.token.length >= 32) this.token = t.token;
    } catch {
      /* made when first turned on */
    }
  }

  private path(name: string): string {
    return path.join(this.deps.dir, name);
  }

  private write(name: string, value: unknown): void {
    const file = this.path(name);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    // the mode above only applies to a new file
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* Windows: the userData folder's ACL keeps it private */
    }
  }

  /** Read fresh on every call: if it can't be read, it's off. */
  enabled(): boolean {
    try {
      return (JSON.parse(fs.readFileSync(this.path(SETTINGS_FILE), "utf8")) as { enabled?: unknown }).enabled === true;
    } catch {
      return false;
    }
  }

  status(): OutsideStatus {
    return { enabled: this.enabled(), running: !!this.server?.listening, port: this.port };
  }

  activity(): OutsideActivity[] {
    const list = [...this.activityList];
    if (this.strangers) list.push(this.strangers.line);
    return list.sort((a, b) => a.at - b.at).slice(-KEEP).reverse();
  }

  /** Something without the token knocked: counted, not saved (it could be anything on this computer). */
  private stranger(): void {
    const now = Date.now();
    const minute = Math.floor(now / 60_000);
    if (this.strangers?.minute === minute) {
      this.strangers.line.note = `${++this.count} calls without the right token this minute`;
      return;
    }
    this.count = 1;
    this.strangers = { minute, line: { at: now, tool: "?", args: "", result: "refused", note: "1 call without the right token this minute" } };
    this.deps.onActivity?.(this.strangers.line);
  }
  private count = 0;

  /** Starts listening if it was left on. */
  async init(): Promise<void> {
    if (this.enabled()) await this.listen().catch((e: unknown) => this.deps.log?.(`outside agents: couldn't listen: ${e instanceof Error ? e.message : String(e)}`));
  }

  async setEnabled(on: boolean): Promise<OutsideStatus> {
    this.write(SETTINGS_FILE, { enabled: on });
    if (on) await this.listen();
    // off: every call is refused at once (checked per call); the port stays so a turned-back-on app keeps its address
    this.deps.audit?.(on ? "Outside agents (MCP) turned on" : "Outside agents (MCP) turned off");
    return this.status();
  }

  /** A new token: the old one stops working now, and outside apps still running must restart. */
  rotate(): OutsideStatus {
    this.token = randomBytes(32).toString("hex");
    // a new identity too, so an answer recorded under the old instance key proves nothing
    this.instance = randomBytes(16).toString("hex");
    this.instanceKey = randomBytes(32).toString("hex");
    this.writeToken();
    this.deps.audit?.("Outside agents (MCP) token revoked and replaced");
    return this.status();
  }

  private writeToken(): void {
    if (!this.token) this.token = randomBytes(32).toString("hex");
    this.write(TOKEN_FILE, { token: this.token, instance: this.instance, instanceKey: this.instanceKey, port: this.port });
  }

  private note(entry: Omit<OutsideActivity, "at">): void {
    const line: OutsideActivity = { at: Date.now(), ...entry };
    this.activityList = [...this.activityList, line].slice(-KEEP);
    try {
      this.write(ACTIVITY_FILE, this.activityList);
    } catch {
      /* the next call saves it */
    }
    this.deps.onActivity?.(line);
  }

  private async listen(): Promise<void> {
    if (this.server?.listening) return;
    this.instance = randomBytes(16).toString("hex");
    this.instanceKey = randomBytes(32).toString("hex");
    const srv = http.createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) this.send(res, 500, { ok: false, message: "Something went wrong in Clowder." });
      });
    });
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => resolve());
    });
    this.server = srv;
    this.port = (srv.address() as AddressInfo).port;
    this.writeToken();
    this.deps.log?.(`outside agents: listening on 127.0.0.1:${this.port}`);
  }

  private send(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error("too large"));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  private tokenOk(req: http.IncomingMessage): boolean {
    const h = String(req.headers.authorization ?? "");
    const given = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
    const known = Buffer.from(this.token);
    return known.length > 0 && given.length === known.length && timingSafeEqual(given, known);
  }

  /** One request. Exposed for the checks. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // only a program on this computer, never a web page
    if (req.headers.origin || req.headers.host !== `127.0.0.1:${this.port}`) return this.send(res, 403, { ok: false, message: "Refused." });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/instance") {
      // off: nothing answers, not even who we are
      if (!this.enabled()) return this.send(res, 404, {});
      const nonce = url.searchParams.get("nonce") ?? "";
      if (!/^[0-9a-f]{32,128}$/.test(nonce)) return this.send(res, 400, {});
      return this.send(res, 200, { app: "clowder", instance: this.instance, proof: createHmac("sha256", this.instanceKey).update(nonce).digest("hex") });
    }
    if (req.method !== "POST" || url.pathname !== "/call" || url.search) return this.send(res, 404, { ok: false, message: "Not found." });

    // before reading anything it sent
    if (!this.tokenOk(req)) {
      this.stranger();
      return this.send(res, 401, { ok: false, message: "Wrong or old token. If you rotated it in Clowder, restart this app." });
    }
    let msg: { tool?: unknown; arguments?: unknown; client?: unknown };
    try {
      msg = JSON.parse((await this.readBody(req)) || "{}") as typeof msg;
    } catch {
      return this.send(res, 400, { ok: false, message: "Send JSON." });
    }
    const tool = typeof msg.tool === "string" ? msg.tool.replace(/[^\w.-]/g, "").slice(0, 60) : "?";
    const args = msg.arguments && typeof msg.arguments === "object" && !Array.isArray(msg.arguments) ? (msg.arguments as Record<string, unknown>) : {};
    const client = cleanClient(msg.client);
    const summary = summarizeArgs(args);
    const refuse = (status: number, message: string) => {
      this.note({ tool, args: summary, result: "refused", note: message, client: shownClient(client) });
      return this.send(res, status, { ok: false, message });
    };

    if (!this.enabled()) return refuse(403, "Outside agents are off in Clowder (Settings → Outside agents).");
    if (!isOutsideTool(tool)) return refuse(403, "That tool isn't offered. Outside agents may read, draft and stop; only the user starts or approves anything.");

    let r: { ok: boolean; text: string; data?: unknown };
    try {
      r = await this.deps.askPage(tool, args, client);
    } catch (error) {
      r = { ok: false, text: error instanceof Error ? error.message : "The app didn't answer." };
    }
    this.note({ tool, args: summary, result: r.ok ? "ok" : "failed", ...(r.ok ? {} : { note: r.text.slice(0, 160) }), client: shownClient(client) });
    return this.send(res, 200, { ok: r.ok, text: r.text, ...(r.data !== undefined ? { data: r.data } : {}) });
  }

  stop(): void {
    this.server?.close();
    this.server = null;
  }
}
