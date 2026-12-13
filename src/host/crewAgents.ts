/**
 * Crew agents, main-process half: agents a paid crew shares. The setup is a
 * flat object edited path by path; lessons and playbooks sync one by one.
 *
 *   userData/crew-sync.json     { links: local bot id -> crew agent id, since: per user }
 *   userData/crew-pending.json  deletes and playbook edits waiting to be sent (see learning.ts)
 *
 * The page calls `poll` with its links; poll pushes, then pulls. Every RPC
 * is a security definer function that checks the crew plan itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import type { CrewAgentPoll, CrewAgentRow } from "../types";
import * as learning from "./learning";
import { friendly } from "./share";

export interface CrewAgentDeps {
  client: () => SupabaseClient | null;
  me: () => { id: string; email: string; name: string } | null;
  userData: string;
}

const UUID = /^[0-9a-f-]{36}$/i;
const BOT = /^[\w-]{1,80}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function signedIn(d: CrewAgentDeps): SupabaseClient {
  const client = d.client();
  if (!client || !d.me()) throw new Error("Sign in to use crew agents.");
  return client;
}

async function call(d: CrewAgentDeps, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await signedIn(d).rpc(name, args);
  if (error) throw new Error(friendly(error.message));
  return data;
}

function cleanId(v: unknown): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new Error("Unknown crew agent.");
  return v;
}

/* ----------------------------------------------------------- the API */

export async function create(d: CrewAgentDeps, setup: unknown): Promise<{ id: string; version: number }> {
  if (!isObject(setup)) throw new Error("Nothing to share.");
  const r = (await call(d, "crew_agent_create", { setup })) as { id?: unknown; version?: unknown } | null;
  if (!r || typeof r.id !== "string" || typeof r.version !== "number") throw new Error("Couldn't share the agent. Try again.");
  return { id: r.id, version: r.version };
}

/** `base[path]` is the version of the path the editor last saw; paths someone else changed since come back in `skipped`. */
export async function edit(d: CrewAgentDeps, id: unknown, patch: unknown, base: unknown): Promise<{ version: number; skipped: string[] }> {
  const agent = cleanId(id);
  if (!isObject(patch)) throw new Error("Nothing to change.");
  const r = (await call(d, "crew_agent_edit", { id: agent, patch, base: isObject(base) ? base : {} })) as { version?: unknown; skipped?: unknown } | null;
  if (!r || typeof r.version !== "number") throw new Error("Couldn't save the change. Try again.");
  return { version: r.version, skipped: Array.isArray(r.skipped) ? r.skipped.filter((x): x is string => typeof x === "string") : [] };
}

export async function stop(d: CrewAgentDeps, id: unknown): Promise<void> {
  const agent = cleanId(id);
  await call(d, "crew_agent_stop", { id: agent });
  // the local copy stays as it is, but it no longer syncs
  const state = readState(d);
  const links = Object.fromEntries(Object.entries(state.links).filter(([, crewId]) => crewId !== agent));
  if (Object.keys(links).length !== Object.keys(state.links).length) writeState(d, { ...state, links });
}

/* --------------------------------------------------------- the state */

interface SyncState {
  links: Record<string, string>;
  /** per user: how far this device has read the crew's change feed, and for which crew */
  since: Record<string, { crew: string; v: number }>;
  /** crew agents whose lessons were read in full since they were linked */
  seeded?: string[];
}

const stateFile = (d: CrewAgentDeps) => path.join(d.userData, "crew-sync.json");

function readState(d: CrewAgentDeps): SyncState {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(d), "utf8")) as Partial<SyncState>;
    return { links: isObject(raw.links) ? (raw.links as Record<string, string>) : {}, since: isObject(raw.since) ? (raw.since as SyncState["since"]) : {}, seeded: Array.isArray(raw.seeded) ? raw.seeded.filter((x): x is string => typeof x === "string") : [] };
  } catch {
    return { links: {}, since: {} };
  }
}

function writeState(d: CrewAgentDeps, s: SyncState): void {
  fs.mkdirSync(d.userData, { recursive: true });
  fs.writeFileSync(stateFile(d), JSON.stringify(s), "utf8");
}

const codeOf = (e: unknown) => (e as { code?: string } | null)?.code;
/** errors that retrying can't fix: drop the queued change instead of sending it forever */
const FINAL = new Set(["P0002", "22023", "23505", "42501"]);

/* -------------------------------------------------------------- poll */

/**
 * Sync with the crew: save the page's links, send what changed here, then
 * read what changed there. The answer is decided from a fresh my_plan: ok,
 * paused (a crew under two seats: the cursor stays), none (no crew: the cursor
 * is reset, so rejoining reads every agent again) or signedOut.
 * `resync` reads the whole crew once (a change held back before a restart).
 * Offline or refused calls are left for the next poll.
 */
const running = new Map<string, { sig: string; run: Promise<CrewAgentPoll> }>();

function cleanLinks(raw: unknown): Record<string, string> {
  const links: Record<string, string> = {};
  if (isObject(raw)) for (const [bot, crewId] of Object.entries(raw)) if (BOT.test(bot) && typeof crewId === "string" && UUID.test(crewId)) links[bot] = crewId;
  return links;
}

export function poll(d: CrewAgentDeps, rawLinks: unknown, rawOpts?: unknown): Promise<CrewAgentPoll> {
  const key = d.userData;
  const links = cleanLinks(rawLinks);
  const resync = isObject(rawOpts) && rawOpts.resync === true;
  const sig = JSON.stringify([links, resync]);
  // overlapping polls would send the same changes twice: join the one in flight,
  // unless this one brings other links (or a resync): then run once more after it
  const busy = running.get(key);
  if (busy && busy.sig === sig) return busy.run;
  const start = busy ? busy.run.catch(() => undefined).then(() => pollOnce(d, links, resync)) : pollOnce(d, links, resync);
  const entry = {
    sig,
    run: start.finally(() => {
      if (running.get(key) === entry) running.delete(key);
    }),
  };
  running.set(key, entry);
  return entry.run;
}

async function pollOnce(d: CrewAgentDeps, links: Record<string, string>, resync: boolean): Promise<CrewAgentPoll> {
  const client = d.client();
  const me = d.me();
  if (!client || !me) return { state: "signedOut" };

  const state = readState(d);
  const seeded = new Set(state.seeded);
  const linksNew = Object.values(links).some((id) => !seeded.has(id));
  // every link just went (broken or removed here): read from the start once, so agents can come back
  const emptied = Object.keys(state.links).length > 0 && !Object.keys(links).length;
  state.links = links;
  writeState(d, state);

  const { data: plan, error: planError } = await client.rpc("my_plan");
  if (planError) throw new Error(friendly(planError.message));
  const mine = plan as { plan?: string; crew?: { id?: string } | null } | null;
  const crewId = typeof mine?.crew?.id === "string" ? mine.crew.id : undefined;
  if (!crewId) {
    // no crew (never joined, or left): forget the cursor, so rejoining brings the agents back
    const fresh = readState(d);
    if (fresh.since[me.id]) {
      const { [me.id]: _gone, ...since } = fresh.since;
      writeState(d, { ...fresh, since });
    }
    return { state: "none" };
  }
  if (mine?.plan !== "crew") return { state: "paused" }; // a crew under two seats: links kept, cursor untouched

  let online = true;
  const handle = (e: unknown): void => {
    if (!codeOf(e)) online = false; // no code: the network, not a refusal
  };

  // 1. lessons and playbooks that exist only here
  for (const bot of Object.keys(links)) {
    if (!online) break;
    for (const item of learning.crewUnsynced(bot)) {
      try {
        const { data, error } = await client.rpc("crew_learned_add", { crew_agent_id: links[bot], kind: item.kind, body: item.body });
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
        const id = (data as { id?: unknown } | null)?.id;
        if (typeof id === "string") learning.crewStamp(bot, item.kind, item.id, id);
      } catch (e) {
        handle(e);
        if (!online) break;
      }
    }
  }

  // 2. deletes, then playbook edits, made here since the last poll
  const pending = learning.crewPending();
  const deletedHere = new Set(pending.deletes); // the feed may still show these live
  for (const id of [...pending.deletes]) {
    if (!online) break;
    const { error } = await client.rpc("crew_learned_delete", { id });
    if (!error || FINAL.has(error.code ?? "")) learning.crewSent({ deletes: [id] });
    else handle(error);
  }
  for (const [id, body] of Object.entries(pending.edits)) {
    if (!online) break;
    const { error } = await client.rpc("crew_learned_edit", { id, body });
    if (!error || FINAL.has(error.code ?? "")) learning.crewSent({ edits: [id] });
    else handle(error);
  }

  // 3. what changed there. A new link reads from the start: its lessons may be older than the cursor.
  const key = me.id;
  const known = state.since[key];
  const since = resync || linksNew || emptied || !known || known.crew !== crewId ? 0 : known.v;
  const { data, error } = await client.rpc("crew_changes", { since });
  if (error) throw new Error(friendly(error.message));
  const feed = data as { version?: unknown; agents?: unknown; learned?: unknown } | null;
  if (!feed || typeof feed.version !== "number") throw new Error("Couldn't read the crew's changes. Try again.");
  const agents = (Array.isArray(feed.agents) ? feed.agents : []) as (CrewAgentRow & { crew_id?: string })[];
  const learned = (Array.isArray(feed.learned) ? feed.learned : []) as (learning.CrewLearnedRow & { crew_agent_id?: string })[];

  const stopped = new Set(agents.filter((a) => a.deleted_at).map((a) => a.id));
  const botOf = new Map(Object.entries(links).map(([bot, id]) => [id, bot]));
  const still = learning.crewPending();
  const byBot = new Map<string, learning.CrewLearnedRow[]>();
  for (const row of learned) {
    const bot = row.crew_agent_id ? botOf.get(row.crew_agent_id) : undefined;
    if (!bot || stopped.has(row.crew_agent_id as string)) continue; // not linked here, or stopped: its rows aren't applied
    if (deletedHere.has(row.id)) continue; // deleted here: the feed may predate that
    byBot.set(bot, [...(byBot.get(bot) ?? []), row]);
  }
  const skipEdits = new Set(Object.keys(still.edits));
  for (const [bot, rows] of byBot) learning.crewApply(bot, rows, skipEdits);

  const fresh = readState(d);
  writeState(d, { links: fresh.links, since: { ...fresh.since, [key]: { crew: crewId, v: feed.version } }, seeded: Object.values(links) });
  return { state: "ok", version: feed.version, agents: agents.map(({ id, setup, field_edits, version, deleted_at, created_by }) => ({ id, setup, field_edits, version, deleted_at, created_by })) };
}
