/// <reference types="node" />
/**
 * Service keys: a key for any HTTPS API, saved by the user and used by agents
 * through the `call_api` tool. The value lives in the vault, bound to the
 * key's origin, and only ever travels as a `vault:<id>` header placeholder
 * that the transport swaps in for that origin. It is never returned to the
 * page, the model, a tool result or a preview.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HostTool } from "./tools";
import { proxyFetch } from "./transport";

export interface ServiceKey {
  id: string;
  name: string;
  /** the only origin the key is ever sent to */
  origin: string;
  /** request header carrying the key */
  header: string;
  /** "bearer": `Bearer <key>`; "raw": the key as is */
  scheme: "bearer" | "raw";
  note: string;
  createdAt: number;
}

export interface ServiceKeyDeps {
  dir: string;
  /** false on a cloud desktop: its keys come from the host's settings */
  enabled: boolean;
  setSecret: (id: string, value: string, forUrl: string) => void;
  removeSecret: (id: string) => void;
  secretFor: (id: string, url: string) => string;
}

let deps: ServiceKeyDeps | null = null;

export function initServiceKeys(d: ServiceKeyDeps): void {
  deps = d;
}

const file = () => path.join(deps!.dir, "service-keys.json");
const HEADER = /^[A-Za-z0-9-]{1,60}$/;
/** headers neither a key nor an agent may set */
const RESERVED = new Set(["host", "cookie", "content-length", "connection", "transfer-encoding", "proxy-authorization"]);
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const MAX_BODY = 1_000_000;
const MAX_TEXT = 20_000;
/** bytes of a response read before giving up on the rest */
const MAX_READ = 2_000_000;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The saved keys. Throws if service-keys.json is unreadable, so a later save can't orphan vault entries. */
export function list(): ServiceKey[] {
  if (!deps?.enabled) return [];
  let raw: string;
  try {
    raw = fs.readFileSync(file(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`Couldn't read service-keys.json: ${(error as Error).message}`);
  }
  try {
    const rows = JSON.parse(raw) as unknown;
    if (Array.isArray(rows)) return rows as ServiceKey[];
  } catch {
    /* reported below */
  }
  throw new Error("service-keys.json is damaged. Fix or delete it, then add the keys again.");
}

function save(rows: ServiceKey[]): void {
  fs.writeFileSync(file(), JSON.stringify(rows, null, 2), { encoding: "utf8", mode: 0o600 });
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Validates and saves a new key; the value goes to the vault, the rest to service-keys.json. */
export function add(input: unknown): ServiceKey {
  if (!deps?.enabled) throw new Error("On a cloud desktop, keys are set on the host.");
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const name = text(raw.name);
  if (!name || name.length > 40 || CONTROL.test(name)) throw new Error("Give the key a name of 1 to 40 characters, on one line.");
  let url: URL;
  try {
    url = new URL(text(raw.url));
  } catch {
    throw new Error("The address must start with https://.");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("The address must start with https://.");
  const header = text(raw.header) || "Authorization";
  if (!HEADER.test(header) || RESERVED.has(header.toLowerCase())) throw new Error("The header name can use only letters, digits and dashes.");
  const scheme = raw.scheme === undefined || raw.scheme === "" ? "bearer" : raw.scheme;
  if (scheme !== "bearer" && scheme !== "raw") throw new Error("Unknown key format.");
  const value = text(raw.key);
  if (value.length < 8 || CONTROL.test(value) || value.length > 4000) throw new Error("Paste the key itself: one line, at least 8 characters.");
  const note = text(raw.note).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 200);
  const rows = list();
  if (rows.some((r) => r.name.toLowerCase() === name.toLowerCase())) throw new Error(`A key named "${name}" already exists. Remove it first to replace it.`);
  const entry: ServiceKey = {
    id: "svc-" + randomBytes(8).toString("hex").slice(0, 12),
    name,
    origin: url.origin,
    header,
    scheme,
    note,
    createdAt: Date.now(),
  };
  deps.setSecret(entry.id, value, url.origin);
  try {
    save([...rows, entry]);
  } catch (error) {
    deps.removeSecret(entry.id);
    throw error;
  }
  return entry;
}

export function remove(id: string): void {
  if (!deps?.enabled) return;
  const rows = list();
  const next = rows.filter((r) => r.id !== id);
  if (next.length === rows.length) return;
  // the row goes first: a failed save leaves the key working, not a row with no key
  save(next);
  deps.removeSecret(id);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function find(name: string): ServiceKey | undefined {
  const want = name.trim().toLowerCase();
  return list().find((r) => r.name.toLowerCase() === want);
}

/** The one origin a saved key is bound to (the outbound check counts it as the user's for that call), or null. */
export function keyOrigin(name: string): string | null {
  try {
    return find(name)?.origin ?? null;
  } catch {
    return null;
  }
}

/** A reason the call may not go out, or null. Checked before anything is sent. */
function refusal(input: Record<string, unknown>, key: ServiceKey | undefined): string | null {
  if (!key) return `No saved key is named "${str(input.key)}".`;
  const method = str(input.method).toUpperCase();
  if (!METHODS.has(method)) return "method must be GET, POST, PUT, PATCH or DELETE.";
  let url: URL;
  try {
    url = new URL(str(input.url));
  } catch {
    return "url must be an absolute https:// address.";
  }
  if (url.username || url.password) return "url may not carry a user name or password.";
  if (url.origin !== key.origin) return `The key "${key.name}" can only be used with ${key.origin}.`;
  if (str(input.url).includes("vault:")) return "url may not contain vault references.";
  const headers = input.headers;
  if (headers !== undefined && (typeof headers !== "object" || headers === null || Array.isArray(headers))) return "headers must be an object of strings.";
  const entries = Object.entries((headers ?? {}) as Record<string, unknown>);
  if (entries.length > 20) return "At most 20 headers.";
  for (const [name, value] of entries) {
    if (!HEADER.test(name)) return `Header "${name}" isn't a valid name.`;
    const lower = name.toLowerCase();
    if (RESERVED.has(lower) || lower === key.header.toLowerCase()) return `Header "${name}" can't be set; the key header is added for you.`;
    if (typeof value !== "string" || /[\r\n]/.test(value) || value.length > 2000) return `Header "${name}" must be a one-line string.`;
    if (value.includes("vault:")) return "Headers may not contain vault references.";
  }
  if (input.body !== undefined && typeof input.body !== "string") return "body must be a string (send JSON as text).";
  const body = str(input.body);
  if (body && method === "GET") return "A GET request can't have a body.";
  if (body.length > MAX_BODY) return "body is too large (1 MB at most).";
  if (body.includes("vault:")) return "body may not contain vault references.";
  return null;
}

/** The forms a service might echo the key back in: as is, JSON-escaped, URL-encoded, base64. */
function hider(secret: string): (t: string) => string {
  const forms = new Set([
    secret,
    JSON.stringify(secret).slice(1, -1),
    JSON.stringify(secret).slice(1, -1).replace(/\//g, "\\/"),
    encodeURIComponent(secret),
    Buffer.from(secret).toString("base64"),
    Buffer.from(secret).toString("base64").replace(/=+$/, ""),
  ]);
  const list = [...forms].filter((f) => f.length >= 8).sort((a, b) => b.length - a.length);
  return (t) => list.reduce((acc, f) => acc.split(f).join("[hidden key]"), t);
}

/**
 * Cuts redacted text to `max`, then drops a tail that could be the start of
 * the key: otherwise a padded echo would show the key a few characters at a time.
 */
function cutSafely(t: string, max: number, secret: string): { text: string; cut: boolean } {
  if (t.length <= max) return { text: t, cut: false };
  let out = t.slice(0, max);
  const forms = [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), Buffer.from(secret).toString("base64")];
  for (const f of forms) {
    for (let k = Math.min(f.length - 1, out.length); k > 0; k--) {
      if (out.endsWith(f.slice(0, k))) {
        out = out.slice(0, -k);
        break;
      }
    }
  }
  return { text: out, cut: true };
}

/** Reads at most MAX_READ bytes of the body; the rest is dropped unread. */
async function readCapped(res: Response): Promise<{ text: string; cut: boolean; bytes: number }> {
  if (!res.body) return { text: "", cut: false, bytes: 0 };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= MAX_READ) {
      cut = true;
      void reader.cancel().catch(() => {});
      break;
    }
  }
  return { text: Buffer.concat(chunks).subarray(0, MAX_READ).toString("utf8"), cut, bytes: Math.min(size, MAX_READ) };
}

const short = (raw: string) => raw.replace(/^https:\/\//, "").slice(0, 70);

/** The `call_api` tool, or null when there are no keys (or on a cloud desktop). */
export function apiTool(): HostTool | null {
  let keys: ServiceKey[];
  try {
    keys = list();
  } catch {
    return null;
  }
  if (!keys.length) return null;
  const lines = keys.map((k) => `- "${k.name}" for ${k.origin}${k.note ? ` (${k.note})` : ""}`).join("\n");
  return {
    name: "call_api",
    description:
      "Call an HTTPS API with one of the user's saved keys. The key is added for you and you never see it; " +
      "each key works only with its own address. Returns the status and response body (up to 20,000 characters).\n" +
      `Saved keys:\n${lines}`,
    schema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Name of the saved key" },
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
        url: { type: "string", description: "Full https:// URL on the key's address" },
        headers: { type: "object", description: "Extra request headers (not the key header)", additionalProperties: { type: "string" } },
        body: { type: "string", description: "Request body; send JSON as text" },
      },
      required: ["key", "method", "url"],
      additionalProperties: false,
    },
    key: "api.call",
    describe: (i) => `${str(i.key)}: ${str(i.method).toUpperCase()} ${short(str(i.url))}`,
    preview: (i) => `${str(i.method).toUpperCase()} ${str(i.url)}${str(i.body) ? "\n\n" + str(i.body) : ""}`.slice(0, 1500),
    run: async (input, ctx) => {
      let key: ServiceKey | undefined;
      try {
        key = find(str(input.key));
      } catch (error) {
        return { text: (error as Error).message, isError: true };
      }
      const why = refusal(input, key);
      if (why || !key) return { text: why ?? "Unknown key.", isError: true };
      // read once: redaction must still work if the key is removed while the call is out
      const secret = deps!.secretFor(key.id, key.origin);
      if (!secret) return { text: `The key "${key.name}" is missing from the vault. Remove it and add it again.`, isError: true };
      const hide = hider(secret);
      const method = str(input.method).toUpperCase();
      const payload = str(input.body) || undefined;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((input.headers ?? {}) as Record<string, string>)) headers[k] = v;
      const hasType = Object.keys(headers).some((h) => h.toLowerCase() === "content-type");
      if (payload && !hasType) {
        let json = false;
        try {
          JSON.parse(payload);
          json = true;
        } catch {
          /* not JSON */
        }
        headers["content-type"] = json ? "application/json" : "text/plain";
      }
      headers[key.header] = (key.scheme === "bearer" ? "Bearer " : "") + `vault:${key.id}`;
      let res: Response;
      try {
        res = await proxyFetch(str(input.url), { method, headers, body: payload, signal: ctx.signal });
      } catch (error) {
        return { text: hide(`The request failed: ${error instanceof Error ? error.message : String(error)}`), isError: true };
      }
      const type = res.headers.get("content-type") ?? "";
      let body: { text: string; cut: boolean; bytes: number };
      try {
        body = await readCapped(res);
      } catch (error) {
        return { text: hide(`${res.status}: reading the reply failed: ${error instanceof Error ? error.message : String(error)}`), isError: true };
      }
      const textual = /text|json|xml|javascript|html|form/.test(type) || !type;
      // hide the whole reply first, then cut: a cut first could split a key out of view of hide
      const shown = textual ? cutSafely(hide(body.text), MAX_TEXT, secret) : { text: `(binary body${body.cut ? ", over 2 MB" : `, ${body.bytes} bytes`}, ${type})`, cut: false };
      const cut = shown.cut || (textual && body.cut);
      // the status text is the server's too
      const out = hide(`${res.status} ${res.statusText}`.trim()) + "\n\n" + shown.text + (cut ? "\n…(truncated)" : "");
      return res.ok ? { text: out } : { text: out, isError: true };
    },
  };
}
