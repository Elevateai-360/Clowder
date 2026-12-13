/**
 * Crew library, main-process half: a shelf of agents a paid crew shares.
 *
 * Storage layout (see supabase/migrations/20261212120000_crew_library.sql):
 * crew-library/<crew>/<entry>/v<version>.json.gz. Publishing is begin (a new
 * version number) -> upload -> finish; the database decides who may do what.
 * Packages go through the same pack/scrub and size limit as shares.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentPayload, AgentSnapshot, ShareSummary } from "../lib/agentSnapshot";
import { mergeShared } from "./learning";
import { MAX_DOWNLOAD, MAX_PACKAGE, friendly, pack, previewOf, unpack, writeSnapshot, type LocalWriteResult, type OpenedShare, type ShareDeps } from "./share";

export const LIBRARY_BUCKET = "crew-library";

export interface LibraryEntry {
  id: string;
  crew_id: string;
  publisher_id: string;
  publisher_email: string;
  publisher_name: string | null;
  agent_name: string;
  summary: ShareSummary;
  size_bytes: number;
  version: number;
  updated_at: string;
}

const COLUMNS = "id, crew_id, publisher_id, publisher_email, publisher_name, agent_name, summary, size_bytes, version, updated_at";
const GONE = "This agent isn't in the crew library any more.";
const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const isBotId = (v: unknown): v is string => typeof v === "string" && /^[\w-]{1,80}$/.test(v);

/** Opened packages, kept until they're added or merged (or the app closes). */
const opened = new Map<string, AgentSnapshot>();

function signedIn(deps: ShareDeps): SupabaseClient {
  const client = deps.client();
  if (!client || !deps.me()) throw new Error("Sign in to use the crew library.");
  return client;
}

/** The crew's shelf, newest first; empty when signed out. */
export async function list(deps: ShareDeps): Promise<LibraryEntry[]> {
  const client = deps.client();
  if (!client || !deps.me()) return [];
  const { data, error } = await client.from("crew_library").select(COLUMNS).gt("version", 0).order("updated_at", { ascending: false }).limit(200);
  if (error) throw new Error(friendly(error.message));
  return (data ?? []) as LibraryEntry[];
}

/** The folder an entry's files live in, or null when its row can't be seen. */
async function folderOf(client: SupabaseClient, id: string): Promise<string | null> {
  const { data, error } = await client.from("crew_library").select("crew_id").eq("id", id).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  return data?.crew_id ? `${data.crew_id}/${id}` : null;
}

/** Best effort: delete the folder's files, except `keep`. Leftovers only cost space. */
async function tidy(client: SupabaseClient, folder: string, keep?: string): Promise<void> {
  try {
    const bucket = client.storage.from(LIBRARY_BUCKET);
    const { data } = await bucket.list(folder);
    const doomed = (data ?? []).map((f) => f.name).filter((name) => name && name !== keep).map((name) => `${folder}/${name}`);
    if (doomed.length) await bucket.remove(doomed);
  } catch {
    /* offline or refused: try again next time */
  }
}

/**
 * Publish an agent: a new entry (entryId null) or a new version of one this
 * user published. An entry removed meanwhile is published as a new one; the
 * caller stamps the agent with the returned id.
 */
export async function publish(deps: ShareDeps, payload: AgentPayload, parts: unknown, entryId: string | null): Promise<{ id: string; version: number }> {
  const client = signedIn(deps);
  if (entryId !== null && !isId(entryId)) throw new Error("Unknown library agent.");
  const { gz, summary } = pack(deps, payload, parts);
  if (gz.length > MAX_PACKAGE)
    throw new Error(`This agent is ${(gz.length / 1048576).toFixed(0)} MB packed, over the ${MAX_PACKAGE / 1048576} MB limit. Leave out files or past threads and try again.`);

  const begin = (entry: string | null) =>
    client.rpc("library_begin_publish", { entry, agent_name: payload.agent.name.trim().slice(0, 80), summary, size_bytes: gz.length });
  let created = entryId === null;
  let { data, error } = await begin(entryId);
  if (error?.code === "P0002" && entryId !== null) {
    created = true;
    ({ data, error } = await begin(null));
  }
  if (error) throw new Error(friendly(error.message));
  const started = data as { id?: unknown; version?: unknown } | null;
  if (!started || !isId(started.id) || typeof started.version !== "number") throw new Error("Couldn't publish the agent. Try again.");
  const { id, version } = started as { id: string; version: number };

  let folder: string | null = null;
  try {
    folder = await folderOf(client, id);
    if (!folder) throw new Error(GONE);
    const file = `v${version}.json.gz`;
    const { error: upError } = await client.storage.from(LIBRARY_BUCKET).upload(`${folder}/${file}`, gz, { contentType: "application/gzip", upsert: false });
    if (upError) throw new Error(friendly(`Couldn't upload the agent: ${upError.message}`));

    const { error: finError } = await client.rpc("library_finish_publish", { entry: id, version });
    if (finError) throw new Error(friendly(finError.message));
    // older versions and failed uploads; storage refuses the current one anyway
    await tidy(client, folder, file);
    return { id, version };
  } catch (err) {
    // The caller only stamps the agent after a whole publish, so a retry would
    // begin another new entry; unfinished ones count against the publisher's
    // limit. Take back the one this call made (best effort), then its files.
    if (created) await abandon(client, id, folder);
    throw err;
  }
}

/** Best effort: remove an unfinished entry this call began, then its files. */
async function abandon(client: SupabaseClient, id: string, folder: string | null): Promise<void> {
  try {
    const { error } = await client.rpc("library_remove", { entry: id });
    if (error) return;
  } catch {
    return;
  }
  if (folder) await tidy(client, folder);
}

/** Download the current version and check it. The page plans Add or Update from what comes back. */
export async function open(deps: ShareDeps, entryId: unknown): Promise<OpenedShare> {
  const client = signedIn(deps);
  if (!isId(entryId)) throw new Error("Unknown library agent.");
  const { data: row, error } = await client.from("crew_library").select("id, crew_id, version").eq("id", entryId).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!row || !(row.version > 0)) throw new Error(GONE);

  const { data: blob, error: dlError } = await client.storage.from(LIBRARY_BUCKET).download(`${row.crew_id}/${entryId}/v${row.version}.json.gz`);
  if (dlError || !blob) throw new Error(friendly(`Couldn't download the agent: ${dlError?.message ?? "no data"}`));
  if (blob.size > MAX_DOWNLOAD) throw new Error("This package is larger than Clowder allows.");
  const snapshot = unpack(Buffer.from(await blob.arrayBuffer()));
  opened.set(entryId, snapshot);
  return { snapshot: previewOf(snapshot) };
}

function take(entryId: unknown, botId: unknown): AgentSnapshot {
  if (!isId(entryId)) throw new Error("Unknown library agent.");
  if (!isBotId(botId)) throw new Error("bad agent id");
  const snapshot = opened.get(entryId);
  if (!snapshot) throw new Error("Open the agent again, then try again.");
  return snapshot;
}

/** Add: write the opened agent's memory, lessons, playbooks and files for its new copy. */
export function writeLocal(deps: ShareDeps, entryId: unknown, newBotId: unknown): LocalWriteResult {
  const snapshot = take(entryId, newBotId);
  const out = writeSnapshot(deps, snapshot, newBotId as string);
  opened.delete(entryId as string);
  return out;
}

/** Update: add the opened agent's new lessons and playbooks to an existing copy. */
export function mergeLearned(_deps: ShareDeps, entryId: unknown, botId: unknown): { lessons: number; playbooks: number } {
  const snapshot = take(entryId, botId);
  const learned = snapshot.learned && typeof snapshot.learned === "object" ? snapshot.learned : null;
  const out = learned
    ? mergeShared(botId as string, Array.isArray(learned.lessons) ? learned.lessons : [], Array.isArray(learned.playbooks) ? learned.playbooks : [])
    : { lessons: 0, playbooks: 0 };
  opened.delete(entryId as string);
  return out;
}

/** Take an agent off the shelf (its publisher or the captain), then delete its files. */
export async function remove(deps: ShareDeps, entryId: unknown): Promise<void> {
  const client = signedIn(deps);
  if (!isId(entryId)) throw new Error("Unknown library agent.");
  // the folder needs the crew id, which can't be read once the row is gone
  const folder = await folderOf(client, entryId).catch(() => null);
  const { error } = await client.rpc("library_remove", { entry: entryId });
  if (error) throw new Error(friendly(error.message));
  opened.delete(entryId);
  if (folder) await tidy(client, folder);
}
