/// <reference types="node" />
/**
 * Devices sharing one workspace through the user's Postgres: this computer,
 * other desktops, and cloud desktops (the same app running headless in Docker).
 *
 *  - heartbeat: each device writes last_seen every 30 s, with what it can do
 *  - claims: before running a routine or task, a device claims it, so two
 *    devices never run the same job
 *  - memory: notes, lessons and playbooks files travel between devices
 *  - kv: small shared settings (the Bot API's key hashes) travel too
 *
 * Without a database every claim succeeds on a desktop: one device, nothing to share.
 */
import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { memoryRoot } from "./memory";
import { dbPool } from "./sync";

export type DeviceKind = "desktop" | "cloud";

export interface DeviceSelf {
  id: string;
  name: string;
  kind: DeviceKind;
  paused: boolean;
  revoked: boolean;
}

export interface DeviceRow {
  id: string;
  name: string;
  kind: DeviceKind;
  appVersion: string | null;
  lastSeen: number;
  online: boolean;
  paused: boolean;
  revoked: boolean;
  info: Record<string, unknown>;
  self: boolean;
}

interface Deps {
  dir: string;
  self: { id: string; name: string; kind: DeviceKind };
  appVersion: string;
  /** what this device reports about itself (accounts it has keys for, what it's running…) */
  info: () => Record<string, unknown>;
  /** a shared setting changed on another device */
  onKv: (id: string, doc: unknown) => void;
  log: (line: string) => void;
}

const BEAT_MS = 30_000;
const ONLINE_MS = 2 * 60_000;
const MEMORY_FILE = /^(MEMORY\.md|learned\.json|topics\/[a-z0-9 _-]{1,60}\.md)$/;

let deps: Deps | null = null;
let selfState = { paused: false, revoked: false };
let timer: NodeJS.Timeout | undefined;
let beating: Promise<void> | null = null;
const pendingKv = new Map<string, unknown>();

interface MemIndex {
  /** "<botId>/<rel>" → mtime (ms) last pushed or pulled */
  files: Record<string, number>;
  pulledAt?: string;
  kvPulledAt?: string;
}
let memIndex: MemIndex = { files: {} };
const memIndexPath = () => path.join(deps!.dir, "memory-sync.json");

export function initDevices(d: Deps): void {
  deps = d;
  try {
    const saved = JSON.parse(fs.readFileSync(memIndexPath(), "utf8")) as Partial<MemIndex>;
    memIndex = { files: saved.files ?? {}, pulledAt: saved.pulledAt, kvPulledAt: saved.kvPulledAt };
  } catch {
    memIndex = { files: {} };
  }
  timer = setInterval(() => void beat(), BEAT_MS);
  setTimeout(() => void beat(), 4_000);
}

export function stopDevices(): void {
  clearInterval(timer);
}

export function self(): DeviceSelf {
  return { ...deps!.self, ...selfState };
}

/** One heartbeat: say we're here, read our pause/disconnect flags, move memory and shared settings. */
export function beat(): Promise<void> {
  beating ??= run().finally(() => {
    beating = null;
  });
  return beating;
}

async function run(): Promise<void> {
  const db = dbPool();
  if (!db || !deps) return;
  try {
    const r = await db.query<{ paused: boolean; revoked: boolean }>(
      `insert into clowder_devices (id, name, app_version, last_seen, kind, info) values ($1, $2, $3, now(), $4, $5::jsonb)
       on conflict (id) do update set name = excluded.name, app_version = excluded.app_version, last_seen = now(), kind = excluded.kind, info = excluded.info
       returning paused, revoked`,
      [deps.self.id, deps.self.name, deps.appVersion, deps.self.kind, JSON.stringify(deps.info())],
    );
    const row = r.rows[0];
    if (row) {
      if (row.revoked && !selfState.revoked) deps.log("devices: this device was disconnected from the workspace");
      selfState = { paused: row.paused, revoked: row.revoked };
    }
    if (selfState.revoked) return;
    await syncMemory(db);
    await syncKv(db);
    await db.query("delete from clowder_claims where expires_at < now() - interval '1 day'");
  } catch (error) {
    deps.log(`devices: heartbeat failed: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`);
  }
}

export async function listDevices(): Promise<DeviceRow[]> {
  const db = dbPool();
  if (!db || !deps) return [];
  const r = await db.query<{ id: string; name: string; kind: string; app_version: string | null; last_seen: Date; paused: boolean; revoked: boolean; info: Record<string, unknown> }>(
    "select id, name, kind, app_version, last_seen, paused, revoked, info from clowder_devices order by kind desc, last_seen desc",
  );
  return r.rows.map((x) => ({
    id: x.id,
    name: x.name,
    kind: x.kind === "cloud" ? "cloud" : "desktop",
    appVersion: x.app_version,
    lastSeen: new Date(x.last_seen).getTime(),
    online: Date.now() - new Date(x.last_seen).getTime() < ONLINE_MS,
    paused: x.paused,
    revoked: x.revoked,
    info: x.info ?? {},
    self: x.id === deps!.self.id,
  }));
}

/** Is another desktop (not this device, not a cloud) online right now? */
export async function desktopOnline(): Promise<boolean> {
  const db = dbPool();
  if (!db || !deps) return deps?.self.kind !== "cloud";
  try {
    const r = await db.query(
      "select 1 from clowder_devices where kind = 'desktop' and not revoked and id <> $1 and last_seen > now() - interval '2 minutes' limit 1",
      [deps.self.id],
    );
    return (r.rowCount ?? 0) > 0;
  } catch {
    // can't tell: a cloud desktop stays out of the way, a desktop carries on
    return deps.self.kind !== "cloud";
  }
}

/** Take a job for this device. True if it's ours (or, on a desktop, there's no database to share it through). */
export async function claim(job: string, ttlSeconds: number): Promise<boolean> {
  if (!deps || selfState.revoked) return false;
  const db = dbPool();
  if (!db) return deps.self.kind !== "cloud";
  const ttl = Math.max(30, Math.min(7 * 86_400, Math.round(ttlSeconds)));
  try {
    const r = await db.query(
      `insert into clowder_claims (job, device, expires_at) values ($1, $2, now() + ($3 || ' seconds')::interval)
       on conflict (job) do update set device = excluded.device, claimed_at = now(), expires_at = excluded.expires_at
       where clowder_claims.expires_at < now() or clowder_claims.device = excluded.device
       returning device`,
      [String(job).slice(0, 300), deps.self.id, String(ttl)],
    );
    return (r.rowCount ?? 0) > 0;
  } catch (error) {
    deps.log(`devices: claim failed: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`);
    return deps.self.kind !== "cloud";
  }
}

export async function release(job: string): Promise<void> {
  const db = dbPool();
  if (!db || !deps) return;
  await db.query("delete from clowder_claims where job = $1 and device = $2", [String(job).slice(0, 300), deps.self.id]).catch(() => undefined);
}

export async function setDevice(id: string, patch: { paused?: boolean; revoked?: boolean }): Promise<DeviceRow[]> {
  const db = dbPool();
  if (!db) throw new Error("Connect a database first (Settings → Import & export).");
  if (typeof patch.paused === "boolean") await db.query("update clowder_devices set paused = $2 where id = $1", [id, patch.paused]);
  if (typeof patch.revoked === "boolean") await db.query("update clowder_devices set revoked = $2, paused = false where id = $1", [id, patch.revoked]);
  return listDevices();
}

/** Forget a device that's disconnected or long gone. */
export async function removeDevice(id: string): Promise<DeviceRow[]> {
  const db = dbPool();
  if (!db) throw new Error("Connect a database first.");
  await db.query("delete from clowder_devices where id = $1 and id <> $2 and (revoked or last_seen < now() - interval '10 minutes')", [id, deps!.self.id]);
  return listDevices();
}

/* ------------------------------------------------------- shared settings */

/** Share a small setting with the other devices (sent with the next heartbeat). */
export function putKv(id: string, doc: unknown): void {
  pendingKv.set(id, doc);
  void beat();
}

async function syncKv(db: pg.Pool): Promise<void> {
  for (const [id, doc] of pendingKv) {
    await db.query(
      `insert into clowder_kv (id, doc, updated_at, device) values ($1, $2::jsonb, $3, $4)
       on conflict (id) do update set doc = excluded.doc, updated_at = excluded.updated_at, device = excluded.device, synced_at = now()
       where clowder_kv.updated_at <= excluded.updated_at`,
      [id, JSON.stringify(doc), Date.now(), deps!.self.id],
    );
    pendingKv.delete(id);
  }
  const since = memIndex.kvPulledAt;
  const r = await db.query<{ id: string; doc: unknown; device: string; s: string }>(
    `select id, doc, device, synced_at::text as s from clowder_kv ${since ? "where synced_at > $1::timestamptz - interval '2 seconds'" : ""} order by synced_at`,
    since ? [since] : [],
  );
  for (const row of r.rows) if (row.device !== deps!.self.id) deps!.onKv(row.id, row.doc);
  const last = r.rows.at(-1);
  if (last) {
    memIndex.kvPulledAt = last.s;
    saveMemIndex();
  }
}

/* --------------------------------------------------------------- memory */

function saveMemIndex(): void {
  try {
    fs.writeFileSync(memIndexPath(), JSON.stringify(memIndex), "utf8");
  } catch {
    /* next beat retries */
  }
}

/** Every memory file this device has: "<botId>/<rel>" → mtime. */
function localMemory(): Map<string, number> {
  const out = new Map<string, number>();
  const root = memoryRoot();
  let bots: string[] = [];
  try {
    bots = fs.readdirSync(root).filter((b) => /^[\w-]{1,80}$/.test(b));
  } catch {
    return out;
  }
  for (const bot of bots) {
    const add = (rel: string) => {
      try {
        out.set(`${bot}/${rel}`, Math.floor(fs.statSync(path.join(root, bot, rel)).mtimeMs));
      } catch {
        /* gone */
      }
    };
    add("MEMORY.md");
    add("learned.json");
    try {
      for (const f of fs.readdirSync(path.join(root, bot, "topics"))) if (f.endsWith(".md")) add(`topics/${f}`);
    } catch {
      /* no topics */
    }
  }
  return out;
}

async function syncMemory(db: pg.Pool): Promise<void> {
  const root = memoryRoot();
  if (!root) return;
  // push what changed here
  for (const [key, mtime] of localMemory()) {
    if (memIndex.files[key] === mtime) continue;
    const [bot, ...rest] = key.split("/");
    const rel = rest.join("/");
    if (!MEMORY_FILE.test(rel)) continue;
    let content = "";
    try {
      content = fs.readFileSync(path.join(root, bot!, rel), "utf8");
    } catch {
      continue;
    }
    if (content.length > 400_000) continue;
    await db.query(
      `insert into clowder_memory (bot_id, path, content, updated_at, device) values ($1, $2, $3, $4, $5)
       on conflict (bot_id, path) do update set content = excluded.content, updated_at = excluded.updated_at, device = excluded.device, synced_at = now()
       where clowder_memory.updated_at <= excluded.updated_at`,
      [bot, rel, content, mtime, deps!.self.id],
    );
    memIndex.files[key] = mtime;
  }
  // pull what changed elsewhere
  const since = memIndex.pulledAt;
  const r = await db.query<{ bot_id: string; path: string; content: string; updated_at: string; device: string; s: string }>(
    `select bot_id, path, content, updated_at::text, device, synced_at::text as s from clowder_memory
     ${since ? "where synced_at > $1::timestamptz - interval '2 seconds'" : ""} order by synced_at`,
    since ? [since] : [],
  );
  const local = localMemory();
  for (const row of r.rows) {
    if (row.device === deps!.self.id || !/^[\w-]{1,80}$/.test(row.bot_id) || !MEMORY_FILE.test(row.path)) continue;
    const key = `${row.bot_id}/${row.path}`;
    const remote = Number(row.updated_at);
    if ((local.get(key) ?? 0) >= remote) continue;
    const file = path.join(root, row.bot_id, row.path);
    if (!path.resolve(file).startsWith(path.resolve(root) + path.sep)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, row.content, "utf8");
    const at = new Date(remote);
    fs.utimesSync(file, at, at);
    memIndex.files[key] = Math.floor(fs.statSync(file).mtimeMs);
  }
  const last = r.rows.at(-1);
  if (last) memIndex.pulledAt = last.s;
  saveMemIndex();
}
