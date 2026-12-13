/// <reference types="node" />
/**
 * Local-first persistence with Postgres sync.
 *
 * The page sends its whole persisted state here; it is written atomically to
 * userData/state.json (the local cache, which works offline and has no browser
 * quota). When a database is configured, a loop diffs the cache against what
 * was last synced, pushes changed rows, and pulls rows other devices wrote.
 * Conflicts resolve per row, last writer wins. Deletions only propagate for
 * rows this device has actually seen, and a burst of deletions is held until
 * the user confirms it, so a reset or a bug can't wipe the database.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { eventsAfter, record } from "./audit";
import { cleanError, migrate, parseTarget, type DbTarget } from "./db";
import { SYNCED_SETTINGS, usageId, type DbStatus, type RemoteChange, type SyncTable } from "./protocol";

type Snapshot = Record<string, unknown>;

interface Entity {
  table: SyncTable;
  key: string[];
  doc: unknown;
  seq?: number;
}

interface IndexEntry {
  /** content hash, or "deleted" */
  h: string;
  /** logical update time (ms) used for last-writer-wins */
  u: number;
  /** present in a snapshot the page saved (only those may be deleted) */
  seen?: boolean;
  d?: boolean;
  /** when a pulled row was applied; a page save already in flight may still carry the old copy */
  r?: number;
}

interface SyncIndex {
  entries: Record<string, IndexEntry>;
  pulledAt: Partial<Record<SyncTable, string>>;
  auditSeq: number;
  lastSyncAt?: number;
}

export interface SyncDeps {
  dir: string;
  device: { id: string; name: string; kind?: "desktop" | "cloud" };
  appVersion: string;
  getUrl: () => string;
  /** connections and MCP servers: whether this device holds the secret */
  hasSecret: (id: string, hint?: { kind?: string; baseUrl?: string; url?: string }) => boolean;
  emitStatus: (s: DbStatus) => void;
  emitRemote: (changes: RemoteChange[]) => void;
  log: (line: string) => void;
}

const TABLE_KEYS: Record<SyncTable, string[]> = {
  bots: ["id"],
  threads: ["id"],
  messages: ["thread_id", "id"],
  automations: ["id"],
  usage: ["id"],
  settings: ["id"],
};
const ORDER: SyncTable[] = ["settings", "bots", "threads", "messages", "automations", "usage"];
const DELETE_GUARD = 25;

let deps: SyncDeps;
let snapshot: Snapshot | null = null;
let index: SyncIndex = { entries: {}, pulledAt: {}, auditSeq: 0 };
let pool: pg.Pool | null = null;
let poolUrl = "";
let target: DbTarget | null = null;
let status: DbStatus = { phase: "off", pending: 0 };
let dirty = true;
let timer: NodeJS.Timeout | undefined;
let backoff = 5_000;
let nextTry = 0;
let lastPull = 0;
let heldDeletes = 0;
let allowDeletes = false;
let writeTimer: NodeJS.Timeout | undefined;

/* ----------------------------------------------------------- local cache */

const statePath = () => path.join(deps.dir, "state.json");
const indexPath = () => path.join(deps.dir, "sync-index.json");

function atomicWrite(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function initSync(d: SyncDeps): void {
  deps = d;
  try {
    snapshot = JSON.parse(fs.readFileSync(statePath(), "utf8")) as Snapshot;
  } catch {
    snapshot = null;
  }
  try {
    const saved = JSON.parse(fs.readFileSync(indexPath(), "utf8")) as Partial<SyncIndex>;
    index = { entries: saved.entries ?? {}, pulledAt: saved.pulledAt ?? {}, auditSeq: saved.auditSeq ?? 0, lastSyncAt: saved.lastSyncAt };
  } catch {
    index = { entries: {}, pulledAt: {}, auditSeq: 0 };
  }
  timer = setInterval(() => void tick(), 5_000);
  if (deps.getUrl()) void tick(true);
}

/** The cached state for the page's first paint; null on a first run. */
export function loadSnapshot(): Snapshot | null {
  return snapshot;
}

export function saveSnapshot(next: Snapshot): void {
  if (!next || typeof next !== "object") return;
  snapshot = next;
  dirty = true;
  // coalesce: the page saves often while a reply streams
  writeTimer ??= setTimeout(flushSnapshot, 800);
}

export function flushSnapshot(): void {
  clearTimeout(writeTimer);
  writeTimer = undefined;
  if (!snapshot) return;
  try {
    atomicWrite(statePath(), JSON.stringify(snapshot));
  } catch (error) {
    deps.log(`state: write failed: ${String(error)}`);
  }
}

function saveIndex(): void {
  try {
    atomicWrite(indexPath(), JSON.stringify(index));
  } catch (error) {
    deps.log(`sync: index write failed: ${String(error)}`);
  }
}

/* ---------------------------------------------------------------- rows */

/** JSON with sorted keys, so a document hashes the same after a jsonb round trip. */
function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : stable(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`)
    .join(",")}}`;
}

const hashOf = (doc: unknown) => createHash("sha1").update(stable(doc)).digest("hex");
const keyOf = (table: SyncTable, key: string[]) => `${table}/${key.join("/")}`;

function entities(snap: Snapshot): Entity[] {
  const out: Entity[] = [];
  for (const bot of (snap.bots as { id: string }[] | undefined) ?? []) out.push({ table: "bots", key: [bot.id], doc: bot });
  const threads = (snap.threads as Record<string, { id: string; messages?: { id: string; streaming?: boolean }[] }> | undefined) ?? {};
  for (const thread of Object.values(threads)) {
    const { messages = [], ...rest } = thread;
    out.push({ table: "threads", key: [thread.id], doc: rest });
    messages.forEach((m, i) => {
      // a reply still streaming is pushed once it settles
      if (!m.streaming) out.push({ table: "messages", key: [thread.id, m.id], doc: m, seq: i });
    });
  }
  for (const a of (snap.automations as { id: string }[] | undefined) ?? []) out.push({ table: "automations", key: [a.id], doc: a });
  for (const u of (snap.usage as Parameters<typeof usageId>[0][] | undefined) ?? []) out.push({ table: "usage", key: [usageId(u)], doc: u });
  for (const name of SYNCED_SETTINGS) {
    let value = snap[name];
    if (value === undefined) continue;
    // a local folder path means nothing on another machine
    if (name === "prefs" && value && typeof value === "object") value = { ...(value as object), workingFolder: undefined };
    // whether a key or token is present is a fact about this device's vault
    // Clowder credits are per signed-in user and per desktop: that connection never syncs
    if (name === "connections" && Array.isArray(value))
      value = value.filter((c: { kind?: string }) => c.kind !== "credits").map((c: object) => ({ ...c, hasKey: undefined }));
    if (name === "mcpServers" && Array.isArray(value)) value = value.map((m: object) => ({ ...m, hasToken: undefined }));
    out.push({ table: "settings", key: [name], doc: { value } });
  }
  return out;
}

interface Change {
  table: SyncTable;
  key: string[];
  doc: unknown;
  seq?: number;
  deleted: boolean;
  h: string;
  u: number;
}

function diff(): { changes: Change[]; deletes: number } {
  if (!snapshot) return { changes: [], deletes: 0 };
  const now = Date.now();
  const current = new Map<string, Entity>();
  for (const e of entities(snapshot)) current.set(keyOf(e.table, e.key), e);
  const changes: Change[] = [];
  for (const [k, e] of current) {
    const entry = index.entries[k];
    if (entry) entry.seen = true;
    const h = hashOf(e.doc);
    if (entry?.r && now - entry.r < 5_000) continue;
    if (entry?.h !== h) changes.push({ ...e, deleted: false, h, u: Math.max(now, (entry?.u ?? 0) + 1) });
  }
  let deletes = 0;
  for (const [k, entry] of Object.entries(index.entries)) {
    if (entry.d || !entry.seen || current.has(k) || (entry.r && now - entry.r < 5_000)) continue;
    const [table, ...key] = k.split("/") as [SyncTable, ...string[]];
    // a streaming reply drops out of the list briefly; don't delete it
    if (table === "messages" && isStreaming(key)) continue;
    changes.push({ table, key, doc: {}, deleted: true, h: "deleted", u: Math.max(now, entry.u + 1) });
    deletes++;
  }
  return { changes, deletes };
}

function isStreaming(key: string[]): boolean {
  const threads = (snapshot?.threads as Record<string, { messages?: { id: string; streaming?: boolean }[] }> | undefined) ?? {};
  return !!threads[key[0]!]?.messages?.some((m) => m.id === key[1] && m.streaming);
}

/* ----------------------------------------------------------- database */

function setStatus(patch: Partial<DbStatus>): void {
  status = { ...status, ...patch };
  deps.emitStatus(status);
}

export function getStatus(): DbStatus {
  return { ...status, held: heldDeletes || undefined };
}

async function ensurePool(url: string): Promise<pg.Pool> {
  if (pool && poolUrl === url) return pool;
  await closePool();
  target = parseTarget(url);
  const next = new pg.Pool(target.config);
  // an idle client dropping (laptop sleeps, Wi-Fi changes) must not crash main
  next.on("error", (error) => deps.log(`db: idle client error: ${cleanError(error, url)}`));
  setStatus({ phase: "connecting", target: target.label, tls: target.tls, error: undefined });
  try {
    await next.query("select 1");
    await migrate(next);
    await next.query(
      `insert into clowder_devices (id, name, app_version, last_seen, kind) values ($1, $2, $3, now(), $4)
       on conflict (id) do update set name = excluded.name, app_version = excluded.app_version, last_seen = now(), kind = excluded.kind`,
      [deps.device.id, deps.device.name, deps.appVersion, deps.device.kind ?? "desktop"],
    );
  } catch (error) {
    await next.end().catch(() => undefined);
    throw error;
  }
  pool = next;
  poolUrl = url;
  return next;
}

async function closePool(): Promise<void> {
  const old = pool;
  pool = null;
  poolUrl = "";
  if (old) await old.end().catch(() => undefined);
}

async function push(db: pg.Pool, changes: Change[]): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("begin");
    for (const table of ORDER) {
      const rows = changes.filter((c) => c.table === table);
      for (let i = 0; i < rows.length; i += 200) {
        const batch = rows.slice(i, i + 200);
        const keys = TABLE_KEYS[table];
        const cols = [...keys, ...(table === "messages" ? ["seq"] : []), "doc", "deleted", "updated_at", "device"];
        const params: unknown[] = [];
        const tuples = batch.map((c) => {
          const values = [...c.key, ...(table === "messages" ? [c.seq ?? 0] : []), JSON.stringify(c.doc), c.deleted, c.u, deps.device.id];
          const start = params.length;
          params.push(...values);
          return `(${values.map((_, j) => `$${start + j + 1}${cols[j] === "doc" ? "::jsonb" : ""}`).join(", ")})`;
        });
        const updates = cols
          .filter((c) => !keys.includes(c))
          .map((c) => `${c} = excluded.${c}`)
          .join(", ");
        await client.query(
          `insert into clowder_${table} (${cols.join(", ")}) values ${tuples.join(", ")}
           on conflict (${keys.join(", ")}) do update set ${updates}, synced_at = now()
           where clowder_${table}.updated_at <= excluded.updated_at`,
          params,
        );
      }
    }
    const events = eventsAfter(index.auditSeq);
    for (let i = 0; i < events.length; i += 200) {
      const batch = events.slice(i, i + 200);
      const params: unknown[] = [];
      const tuples = batch.map((e) => {
        const values = [e.device, e.seq, new Date(e.at).toISOString(), e.kind, e.runId ?? null, e.agentId ?? null, e.threadId ?? null, e.tool ?? null, e.decision ?? null, e.decidedBy ?? null, e.outcome ?? null, e.summary, e.durationMs ?? null, e.prev, e.hash];
        const start = params.length;
        params.push(...values);
        return `(${values.map((_, j) => `$${start + j + 1}`).join(", ")})`;
      });
      await client.query(
        `insert into clowder_audit (device, seq, at, kind, run_id, agent_id, thread_id, tool, decision, decided_by, outcome, summary, duration_ms, prev_hash, hash)
         values ${tuples.join(", ")} on conflict (device, seq) do nothing`,
        params,
      );
    }
    await client.query("commit");
    if (events.length) index.auditSeq = events.at(-1)!.seq;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function pull(db: pg.Pool): Promise<RemoteChange[]> {
  const out: RemoteChange[] = [];
  for (const table of ORDER) {
    const keys = TABLE_KEYS[table];
    const since = index.pulledAt[table];
    const result = await db.query<Record<string, unknown>>(
      `select ${keys.join(", ")}, ${table === "messages" ? "seq, " : ""}doc, deleted, updated_at::text as u, device, synced_at::text as s
       from clowder_${table}
       ${since ? "where synced_at > $1::timestamptz - interval '2 seconds'" : ""}
       order by synced_at`,
      since ? [since] : [],
    );
    for (const row of result.rows) {
      const key = keys.map((k) => String(row[k]));
      const k = keyOf(table, key);
      const deleted = row.deleted === true;
      const u = Number(row.u);
      let doc = deleted ? null : row.doc;
      const h = deleted ? "deleted" : hashOf(doc);
      const local = index.entries[k];
      if (local && (local.h === h || local.u > u)) continue;
      if (doc && table === "settings") doc = adoptSettings(key[0]!, doc as { value: unknown });
      index.entries[k] = { h, u, d: deleted, seen: local?.seen, r: Date.now() };
      out.push({ table, key, doc, ...(table === "messages" ? { seq: Number(row.seq) } : {}) });
    }
    const last = result.rows.at(-1);
    if (last) index.pulledAt[table] = String(last.s);
  }
  return out;
}

/** Keys and tokens never sync; mark what this device can actually use. */
function adoptSettings(name: string, doc: { value: unknown }): { value: unknown } {
  if (name === "connections" && Array.isArray(doc.value)) {
    // this device's own Clowder credits connection never syncs, so a pulled list must not drop it
    const mine = ((snapshot as { connections?: { kind?: string }[] } | null)?.connections ?? []).filter((c) => c.kind === "credits");
    const theirs = doc.value.filter((c: { kind?: string }) => c.kind !== "credits");
    return { value: [...theirs.map((c: { id: string; kind?: string; baseUrl?: string }) => ({ ...c, hasKey: c.kind === "demo" || deps.hasSecret(c.id, c) })), ...mine] };
  }
  if (name === "mcpServers" && Array.isArray(doc.value)) {
    return { value: doc.value.map((m: { id: string; url?: string }) => ({ ...m, hasToken: deps.hasSecret(m.id, m) })) };
  }
  return doc;
}

/** Fold pulled rows into the local cache too, so a restart before the page saves keeps them. */
function applyToSnapshot(changes: RemoteChange[]): void {
  if (!snapshot || !changes.length) return;
  const snap = snapshot as Record<string, unknown> & {
    bots?: { id: string }[];
    threads?: Record<string, { id: string; messages: { id: string; at?: number }[] }>;
    automations?: { id: string }[];
    usage?: Parameters<typeof usageId>[0][];
  };
  for (const c of changes) {
    const id = c.key.at(-1)!;
    if (c.table === "bots" || c.table === "automations") {
      const list = (snap[c.table] ?? []) as { id: string }[];
      const rest = list.filter((x) => x.id !== id);
      snap[c.table] = c.doc ? [...rest, c.doc as { id: string }] : rest;
    } else if (c.table === "threads") {
      const threads = { ...(snap.threads ?? {}) };
      if (c.doc) threads[id] = { ...(c.doc as object), messages: threads[id]?.messages ?? [] } as never;
      else delete threads[id];
      snap.threads = threads;
    } else if (c.table === "messages") {
      const threads = { ...(snap.threads ?? {}) };
      const thread = threads[c.key[0]!];
      if (thread) {
        const rest = thread.messages.filter((m) => m.id !== id);
        const messages = c.doc ? [...rest, c.doc as { id: string; at?: number }] : rest;
        messages.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
        threads[c.key[0]!] = { ...thread, messages };
        snap.threads = threads;
      }
    } else if (c.table === "usage") {
      const rest = (snap.usage ?? []).filter((u) => usageId(u) !== id);
      snap.usage = c.doc ? [...rest, c.doc as Parameters<typeof usageId>[0]] : rest;
    } else if (c.table === "settings" && c.doc) {
      const value = (c.doc as { value: unknown }).value;
      snap[id] =
        id === "prefs" && value && typeof value === "object"
          ? { ...(value as object), workingFolder: (snap.prefs as { workingFolder?: unknown } | undefined)?.workingFolder }
          : value;
    }
  }
  flushSnapshot();
}

let running: Promise<void> | null = null;

function tick(force = false): Promise<void> {
  // a forced sync waits for one already in flight, then runs its own
  if (running) return force ? running.then(() => tick(true)) : running;
  running = runTick(force).finally(() => {
    running = null;
  });
  return running;
}

async function runTick(force: boolean): Promise<void> {
  const url = deps.getUrl();
  if (!url) {
    if (status.phase !== "off") setStatus({ phase: "off", target: undefined, tls: undefined, pending: 0, error: undefined });
    return;
  }
  if (!force && Date.now() < nextTry) return;
  const pullDue = Date.now() - lastPull > 30_000;
  if (!force && !dirty && !pullDue) return;
  try {
    const db = await ensurePool(url);
    const remote = await pull(db);
    lastPull = Date.now();
    if (remote.length) {
      applyToSnapshot(remote);
      deps.emitRemote(remote);
    }
    dirty = false;
    const { changes, deletes } = diff();
    let send = changes;
    if (deletes > DELETE_GUARD && !allowDeletes) {
      send = changes.filter((c) => !c.deleted);
      heldDeletes = deletes;
    } else {
      heldDeletes = 0;
      allowDeletes = false;
    }
    if (send.length || eventsAfter(index.auditSeq).length) {
      await push(db, send);
      for (const c of send) index.entries[keyOf(c.table, c.key)] = { h: c.h, u: c.u, d: c.deleted, seen: !c.deleted };
    }
    index.lastSyncAt = Date.now();
    saveIndex();
    backoff = 5_000;
    nextTry = 0;
    setStatus({ phase: "online", lastSyncAt: index.lastSyncAt, pending: heldDeletes, error: heldDeletes ? `${heldDeletes} deletions are waiting for you to confirm.` : undefined });
  } catch (error) {
    const message = cleanError(error, url);
    const network = /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ECONNRESET|timeout|Connection terminated/i.test(message);
    deps.log(`db: sync failed: ${message}`);
    if (!network) await closePool();
    nextTry = Date.now() + backoff;
    backoff = Math.min(backoff * 2, 5 * 60_000);
    dirty = true;
    setStatus({ phase: network ? "offline" : "error", error: message, pending: diffCount() });
  }
}

function diffCount(): number {
  try {
    return diff().changes.length;
  } catch {
    return 0;
  }
}

/* -------------------------------------------------------------- control */

/** Check a connection string works (connect, migrate) before it is saved. */
export async function testUrl(url: string): Promise<{ label: string; tls: string; version: number }> {
  const t = parseTarget(url);
  const probe = new pg.Pool({ ...t.config, max: 1 });
  probe.on("error", () => undefined);
  try {
    await probe.query("select 1");
    const version = await migrate(probe);
    return { label: t.label, tls: t.tls, version };
  } catch (error) {
    throw new Error(cleanError(error, url));
  } finally {
    await probe.end().catch(() => undefined);
  }
}

export async function syncNow(): Promise<DbStatus> {
  await tick(true);
  return getStatus();
}

export async function confirmDeletes(): Promise<DbStatus> {
  allowDeletes = true;
  record({ kind: "db", decidedBy: "user", summary: `Confirmed ${heldDeletes} held deletions` });
  return syncNow();
}

export async function disconnect(): Promise<void> {
  await closePool();
  index.pulledAt = {};
  // a different database later starts from a clean slate
  index.entries = {};
  index.auditSeq = 0;
  saveIndex();
  setStatus({ phase: "off", target: undefined, tls: undefined, pending: 0, error: undefined, lastSyncAt: undefined });
}

export async function stopSync(): Promise<void> {
  clearInterval(timer);
  flushSnapshot();
  saveIndex();
  await closePool();
}

/** The open database pool (null while sync is off or offline), for device status, job claims and memory sync. */
export function dbPool(): pg.Pool | null {
  return pool;
}
