/// <reference types="node" />
/**
 * Share agent, main-process half: completes the page's payload with memory,
 * lessons/playbooks and file contents, scrubs secrets, packs it (gzipped
 * JSON), records the share and uploads the package.
 *
 * Storage layout (see supabase/migrations): agent-snapshots/<owner>/<share>/snapshot.json.gz
 * The database only lets the sender write there while the share is pending,
 * and only the sender or the addressed recipient read it.
 */
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SHARE_PARTS,
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  isSafeRelative,
  normalizeEmail,
  scrub,
  type AgentPayload,
  type AgentSnapshot,
  type SharePart,
  type ShareSummary,
} from "../lib/agentSnapshot";

export type SharePayload = AgentPayload;

export const BUCKET = "agent-snapshots";
/** the bucket's per-file limit is 50 MB; stay under it with room to spare */
export const MAX_PACKAGE = 45 * 1024 * 1024;
const MAX_FILES_TOTAL = 30 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_TOPICS = 200;

export interface ShareDeps {
  client: () => SupabaseClient | null;
  me: () => { id: string; email: string; name: string } | null;
  memoryDir: (botId: string) => string;
  loadLearned: (botId: string) => { lessons: unknown[]; playbooks: unknown[] };
  readFile: (rel: string, botId: string) => string;
  /** write inside the agent's own folder (refuses anything outside it) */
  writeFile: (rel: string, content: string, botId: string) => void;
  /** the agent's own folder, or null when it has none */
  rootFor: (botId: string) => string | null;
  appVersion: string;
}

export interface SentShare {
  id: string;
  recipient_email: string;
  agent_name: string;
  summary: ShareSummary;
  size_bytes: number;
  status: "pending" | "accepted" | "declined" | "revoked";
  created_at: string;
  responded_at: string | null;
}

function readMemory(dir: string): { core: string; topics: Record<string, string> } {
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return "";
    }
  };
  const topics: Record<string, string> = {};
  try {
    for (const name of fs.readdirSync(path.join(dir, "topics")).slice(0, MAX_TOPICS))
      if (name.endsWith(".md")) topics[name.slice(0, -3)] = read(path.join(dir, "topics", name));
  } catch {
    /* no topics yet */
  }
  return { core: read(path.join(dir, "MEMORY.md")), topics };
}

function cleanParts(parts: unknown): SharePart[] {
  return Array.isArray(parts) ? SHARE_PARTS.filter((p) => parts.includes(p)) : [];
}

/** Build the package: what preview shows and what send uploads. */
export function pack(deps: ShareDeps, payload: AgentPayload, rawParts: unknown): { gz: Buffer; summary: ShareSummary; snapshot: AgentSnapshot } {
  if (!payload?.agent?.id || typeof payload.agent.name !== "string") throw new Error("Nothing to share.");
  const parts = cleanParts(rawParts);
  const want = new Set(parts);
  const botId = payload.agent.id;
  const me = deps.me();

  let skippedFiles = 0;
  const files: { path: string; content: string }[] = [];
  if (want.has("files")) {
    let total = 0;
    const paths = Array.isArray(payload.filePaths) ? payload.filePaths : [];
    for (const rel of paths.slice(0, MAX_FILES)) {
      if (typeof rel !== "string" || !isSafeRelative(rel)) {
        skippedFiles++;
        continue;
      }
      try {
        const content = deps.readFile(rel, botId);
        const size = Buffer.byteLength(content);
        if (total + size > MAX_FILES_TOTAL) {
          skippedFiles++;
          continue;
        }
        total += size;
        files.push({ path: rel.replace(/\\/g, "/"), content });
      } catch {
        skippedFiles++; // gone, too big, binary, outside the folder
      }
    }
    skippedFiles += Math.max(0, paths.length - MAX_FILES);
  }

  const memory = want.has("memory") ? readMemory(deps.memoryDir(botId)) : undefined;
  const learned = want.has("learning") ? deps.loadLearned(botId) : undefined;

  const body = {
    parts,
    agent: payload.agent,
    skills: payload.skills ?? [],
    teammates: payload.teammates ?? {},
    ...(want.has("threads") ? { threads: payload.threads ?? [] } : {}),
    ...(want.has("automations") ? { automations: (payload.automations ?? []).map((a) => ({ ...a, enabled: false })) } : {}),
    ...(memory ? { memory } : {}),
    ...(learned ? { learned } : {}),
    ...(want.has("files") ? { files } : {}),
  };
  const { value, count } = scrub(body);
  const snapshot: AgentSnapshot = {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    createdAt: Date.now(),
    appVersion: deps.appVersion,
    // the sender's own name and email stay readable
    from: { name: me?.name ?? "", email: me?.email ?? "" },
    ...value,
    redactions: count,
  };
  const gz = gzipSync(Buffer.from(JSON.stringify(snapshot), "utf8"), { level: 9 });

  const core = snapshot.memory?.core ?? "";
  const summary: ShareSummary = {
    parts,
    threads: snapshot.threads?.length ?? 0,
    messages: snapshot.threads?.reduce((n, t) => n + t.messages.length, 0) ?? 0,
    memoryLines: core ? core.split("\n").filter((l) => l.trim()).length : 0,
    memoryTopics: snapshot.memory ? Object.keys(snapshot.memory.topics).length : 0,
    lessons: snapshot.learned?.lessons.length ?? 0,
    playbooks: snapshot.learned?.playbooks.length ?? 0,
    automations: snapshot.automations?.length ?? 0,
    files: files.length,
    skippedFiles,
    redactions: count,
    bytes: gz.length,
  };
  return { gz, summary, snapshot };
}

export function preview(deps: ShareDeps, payload: AgentPayload, parts: unknown): ShareSummary {
  return pack(deps, payload, parts).summary;
}

function signedIn(deps: ShareDeps) {
  const client = deps.client();
  const me = deps.me();
  if (!client || !me) throw new Error("Sign in to share agents.");
  return { client, me };
}

const friendly = (message: string) =>
  /fetch failed|network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message) ? "Couldn't reach Clowder's server. Check your connection and try again." : message;

export async function send(deps: ShareDeps, payload: AgentPayload, parts: unknown, rawEmail: unknown): Promise<SentShare> {
  const { client, me } = signedIn(deps);
  const email = typeof rawEmail === "string" ? normalizeEmail(rawEmail) : null;
  if (!email) throw new Error("That doesn't look like an email address.");
  const { gz, summary } = pack(deps, payload, parts);
  if (gz.length > MAX_PACKAGE)
    throw new Error(`This agent is ${(gz.length / 1048576).toFixed(0)} MB packed, over the ${MAX_PACKAGE / 1048576} MB limit. Leave out files or past threads and try again.`);

  const { data: row, error } = await client
    .from("agent_shares")
    .insert({ recipient_email: email, agent_name: payload.agent.name.slice(0, 80), summary, size_bytes: gz.length })
    .select("id, recipient_email, agent_name, summary, size_bytes, status, created_at, responded_at")
    .single();
  if (error || !row) throw new Error(friendly(error?.message ?? "Couldn't create the share."));

  const object = `${me.id}/${row.id}/snapshot.json.gz`;
  const { error: upError } = await client.storage.from(BUCKET).upload(object, gz, { contentType: "application/gzip", upsert: false });
  if (upError) {
    // don't leave a share behind that the recipient can't open
    await client.from("agent_shares").delete().eq("id", row.id);
    throw new Error(friendly(`Couldn't upload the agent: ${upError.message}`));
  }
  return row as SentShare;
}

export async function listSent(deps: ShareDeps): Promise<SentShare[]> {
  const { client, me } = signedIn(deps);
  const { data, error } = await client
    .from("agent_shares")
    .select("id, recipient_email, agent_name, summary, size_bytes, status, created_at, responded_at")
    .eq("owner_id", me.id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(friendly(error.message));
  return (data ?? []) as SentShare[];
}

/** Take back a share nobody has accepted yet, and delete its package. */
export async function revoke(deps: ShareDeps, id: unknown): Promise<void> {
  const { client, me } = signedIn(deps);
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Unknown share.");
  const { data, error } = await client.from("agent_shares").update({ status: "revoked" }).eq("id", id).select("id").maybeSingle();
  if (error) throw new Error(friendly(/already/.test(error.message) ? "It was already accepted or declined, so it can't be taken back." : error.message));
  if (!data) throw new Error("Unknown share.");
  await client.storage.from(BUCKET).remove([`${me.id}/${id}/snapshot.json.gz`]);
}

/* ================================================================ receiving */

/** A share someone sent to this user. */
export interface ReceivedShare extends SentShare {
  owner_id: string;
  owner_email: string;
  owner_name: string | null;
}

/** What the page needs to plan the import; memory, lessons and file contents stay here. */
export interface OpenedShare {
  snapshot: Omit<AgentSnapshot, "memory" | "learned" | "files"> & {
    memory?: { lines: number; topics: string[] };
    learned?: { lessons: number; playbooks: number };
    files?: { path: string; bytes: number }[];
  };
}

const MAX_UNPACKED = 200 * 1024 * 1024;
const opened = new Map<string, AgentSnapshot>();
const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

export async function listReceived(deps: ShareDeps): Promise<ReceivedShare[]> {
  const { client, me } = signedIn(deps);
  const { data, error } = await client
    .from("agent_shares")
    .select("id, owner_id, owner_email, owner_name, recipient_email, agent_name, summary, size_bytes, status, created_at, responded_at")
    .eq("recipient_email", me.email)
    .in("status", ["pending", "accepted"])
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(friendly(error.message));
  return (data ?? []) as ReceivedShare[];
}

/** Download and check a share's package. Kept here until it's added or the app closes. */
export async function open(deps: ShareDeps, id: unknown): Promise<OpenedShare> {
  const { client } = signedIn(deps);
  if (!isId(id)) throw new Error("Unknown share.");
  const { data: row, error } = await client.from("agent_shares").select("id, owner_id, status").eq("id", id).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!row || row.status === "revoked" || row.status === "declined") throw new Error("This share isn't available any more.");

  const { data: blob, error: dlError } = await client.storage.from(BUCKET).download(`${row.owner_id}/${id}/snapshot.json.gz`);
  if (dlError || !blob) throw new Error(friendly(`Couldn't download the agent: ${dlError?.message ?? "no data"}`));
  if (blob.size > 50 * 1024 * 1024) throw new Error("This package is larger than Clowder allows.");
  let snapshot: AgentSnapshot;
  try {
    // capped, so a crafted package can't fill memory
    const json = gunzipSync(Buffer.from(await blob.arrayBuffer()), { maxOutputLength: MAX_UNPACKED }).toString("utf8");
    snapshot = JSON.parse(json) as AgentSnapshot;
  } catch {
    throw new Error("This package is damaged or too large to open.");
  }
  if (!snapshot || snapshot.format !== SNAPSHOT_FORMAT || typeof snapshot.agent !== "object" || !snapshot.agent) throw new Error("That isn't a Clowder agent.");
  if (typeof snapshot.version !== "number" || snapshot.version > SNAPSHOT_VERSION) throw new Error("This agent was shared from a newer Clowder. Update Clowder and try again.");
  opened.set(id, snapshot);

  const { memory, learned, files, ...rest } = snapshot;
  const core = typeof memory?.core === "string" ? memory.core : "";
  return {
    snapshot: {
      ...rest,
      ...(memory && typeof memory === "object"
        ? { memory: { lines: core.split("\n").filter((l) => l.trim()).length, topics: Object.keys(memory.topics ?? {}).slice(0, MAX_TOPICS) } }
        : {}),
      ...(learned && typeof learned === "object"
        ? { learned: { lessons: Array.isArray(learned.lessons) ? learned.lessons.length : 0, playbooks: Array.isArray(learned.playbooks) ? learned.playbooks.length : 0 } }
        : {}),
      ...(Array.isArray(files)
        ? { files: files.filter((f) => f && typeof f.path === "string").map((f) => ({ path: f.path, bytes: Buffer.byteLength(String(f.content ?? "")) })) }
        : {}),
    },
  };
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const topicName = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60);

export interface LocalWriteResult {
  memoryFiles: number;
  lessons: number;
  playbooks: number;
  files: number;
  /** files that already existed in the folder and were left as they were */
  keptYours: number;
  /** the package had files but the agent has no folder to put them in */
  noFolder: boolean;
}

/**
 * Write the parts that live on disk for the new agent: memory notes, lessons and
 * playbooks (its own, not shared with the team), and the files it wrote, into
 * its own folder. Existing files there are never overwritten.
 */
export function writeLocal(deps: ShareDeps, id: unknown, newBotId: unknown): LocalWriteResult {
  if (!isId(id)) throw new Error("Unknown share.");
  if (typeof newBotId !== "string" || !/^[\w-]{1,80}$/.test(newBotId)) throw new Error("bad agent id");
  const snapshot = opened.get(id);
  if (!snapshot) throw new Error("Open the share again, then add it.");
  const out: LocalWriteResult = { memoryFiles: 0, lessons: 0, playbooks: 0, files: 0, keptYours: 0, noFolder: false };

  const dir = deps.memoryDir(newBotId);
  const mem = snapshot.memory;
  if (mem && typeof mem === "object") {
    fs.mkdirSync(path.join(dir, "topics"), { recursive: true });
    const core = text(mem.core, 1_000_000);
    if (core) {
      fs.writeFileSync(path.join(dir, "MEMORY.md"), core, "utf8");
      out.memoryFiles++;
    }
    const topics = mem.topics && typeof mem.topics === "object" ? Object.entries(mem.topics).slice(0, MAX_TOPICS) : [];
    for (const [name, body] of topics) {
      const safe = topicName(String(name));
      if (!safe) continue;
      fs.writeFileSync(path.join(dir, "topics", `${safe}.md`), text(body, 1_000_000), "utf8");
      out.memoryFiles++;
    }
  }

  const learned = snapshot.learned;
  if (learned && typeof learned === "object") {
    const now = Date.now();
    const lessons = (Array.isArray(learned.lessons) ? learned.lessons : []).slice(0, 2000).flatMap((l, i) => {
      const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
      const t = text(o.text, 4000);
      if (!t) return [];
      const tags = Array.isArray(o.tags) ? o.tags.slice(0, 20).map((x) => text(x, 40)).filter(Boolean) : [];
      return [{ id: `l-${now.toString(36)}-${i}`, text: t, tags, at: typeof o.at === "number" ? o.at : now, source: text(o.source, 200) || "shared with you", uses: 0 }];
    });
    const playbooks = (Array.isArray(learned.playbooks) ? learned.playbooks : []).slice(0, 500).flatMap((p, i) => {
      const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
      const name = text(o.name, 200);
      const steps = text(o.steps, 50_000);
      if (!name || !steps) return [];
      return [{ id: `p-${now.toString(36)}-${i}`, name, when: text(o.when, 1000), steps, at: typeof o.at === "number" ? o.at : now, source: text(o.source, 200) || "shared with you", uses: 0 }];
    });
    if (lessons.length || playbooks.length) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "learned.json"), JSON.stringify({ lessons, playbooks }, null, 2), "utf8");
    }
    out.lessons = lessons.length;
    out.playbooks = playbooks.length;
  }

  const files = Array.isArray(snapshot.files) ? snapshot.files.slice(0, MAX_FILES) : [];
  if (files.length) {
    const root = deps.rootFor(newBotId);
    if (!root) out.noFolder = true;
    else
      for (const f of files) {
        const rel = typeof f?.path === "string" ? f.path : "";
        if (!isSafeRelative(rel)) continue;
        if (fs.existsSync(path.join(root, rel))) {
          out.keptYours++;
          continue;
        }
        try {
          deps.writeFile(rel, text(f.content, 2 * 1024 * 1024), newBotId);
          out.files++;
        } catch {
          /* outside the folder or refused: skipped */
        }
      }
  }
  opened.delete(id);
  return out;
}

/** Accept or decline. The page accepts before adding, so a share taken back meanwhile isn't added. */
export async function respond(deps: ShareDeps, id: unknown, answer: unknown): Promise<void> {
  const { client } = signedIn(deps);
  if (!isId(id) || (answer !== "accepted" && answer !== "declined")) throw new Error("Unknown share.");
  const { data, error } = await client.from("agent_shares").update({ status: answer }).eq("id", id).select("id, status").maybeSingle();
  if (error) {
    if (answer === "accepted" && /already accepted/i.test(error.message)) return; // finishing an earlier add
    throw new Error(friendly(/already/.test(error.message) ? "This share was taken back or already answered." : error.message));
  }
  if (!data) throw new Error("This share isn't available any more.");
  if (answer === "declined") opened.delete(id);
}
