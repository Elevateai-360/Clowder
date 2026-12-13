/**
 * Crew agents, the setup half: turning an agent into the flat "shared paths" the
 * crew database keeps, comparing two such sets, and applying a pulled row to the
 * local agent. Pure; page and main-process code supply the state and the ids.
 *
 * Shared paths, and nothing else ever leaves or overwrites this computer:
 *   name, from, to, role, instructions, thinking, checkBeforeDone, learning
 *   skills.<itemId>        { name, emoji, description, instructions }
 *   commands.<itemId>      { name, description, prompt }
 *   disabledTools.<toolId> true
 * A path set to null (or gone from a row we had seen it in) means removed.
 * Never shared: model, backup models, engine, memory and its switches, threads,
 * files, folder, automations, budget, workplace, computers, browser, voice,
 * pinned/hidden, lesson uses, the subtitle (it shows the last reply).
 */
import { BUILTIN_TOOLS, color, isObj, MAX_INSTRUCTIONS, oneOf, readCommand, readSkill, safeName, str, THINKING, uniqueName } from "./agentImport";
import { DEMO_MODEL, modelRef } from "./providers";
import type { AppState } from "../state/store";
import type { Bot, CrewAgentRow, Skill, SlashCommand } from "../types";

type Link = NonNullable<Bot["crewAgent"]>;
type Paths = Record<string, unknown>;

const SKILL = "skills.";
const COMMAND = "commands.";
const TOOL = "disabledTools.";

/** A copy is a new agent: it is not the crew library entry, library copy or crew agent its original is. */
export function stripLinks(bot: Bot): Bot {
  const { libraryEntry: _entry, library: _library, crewAgent: _crew, ...rest } = bot;
  return rest;
}

const emptyLink = (id = ""): Link => ({ id, seen: {}, skillItems: {}, commandItems: {} });

/** The shared paths of an agent. Skills and /commands not yet linked get an item id from newItemId. */
export function toPaths(bot: Bot, skills: Skill[], link: Bot["crewAgent"], newItemId: () => string): { paths: Paths; link: Link } {
  const next: Link = { ...(link ?? emptyLink()), skillItems: {}, commandItems: {} };
  const paths: Paths = {
    name: bot.name,
    from: bot.from,
    to: bot.to,
    role: bot.role,
    instructions: bot.instructions,
    thinking: bot.thinking,
    ...(bot.checkBeforeDone !== undefined ? { checkBeforeDone: bot.checkBeforeDone } : {}),
    ...(bot.learning !== undefined ? { learning: bot.learning } : {}),
  };
  const itemOf = (items: Record<string, string> | undefined, local: string) => Object.entries(items ?? {}).find(([, v]) => v === local)?.[0] ?? newItemId();

  for (const id of bot.skills) {
    const s = skills.find((x) => x.id === id);
    if (!s) continue;
    const item = itemOf(link?.skillItems, id);
    next.skillItems[item] = id;
    paths[SKILL + item] = { name: s.name, emoji: s.emoji, description: s.description, instructions: s.instructions };
  }
  for (const c of bot.commands ?? []) {
    const item = itemOf(link?.commandItems, c.name);
    next.commandItems[item] = c.name;
    paths[COMMAND + item] = { name: c.name, description: c.description ?? "", prompt: c.prompt };
  }
  for (const t of bot.disabledTools ?? []) paths[TOOL + t] = true;
  return { paths, link: next };
}

const sansId = ({ id: _id, ...rest }: Skill) => rest;
/** Deep equality that ignores key order (a database may hand objects back with their keys reordered). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
}

/** The paths that changed from before to after (removed ones as null), never those in `keep`. */
export function diffPaths(before: Paths, after: Paths, keep: Set<string>): Paths {
  const out: Paths = {};
  for (const [k, v] of Object.entries(after)) if (!keep.has(k) && !same(before[k], v)) out[k] = v;
  for (const k of Object.keys(before)) if (!keep.has(k) && !(k in after)) out[k] = null;
  return out;
}

/** Disabled tools the crew set that this computer can't offer: kept out of every diff so they aren't pushed as removed. */
export function unknownTools(link: Bot["crewAgent"], bot: Bot): Set<string> {
  const have = new Set(bot.disabledTools ?? []);
  return new Set((link?.unknownTools ?? []).filter((t) => !have.has(t)).map((t) => TOOL + t));
}

/** Tool ids this computer can offer: the built-in groups plus its MCP servers (the agent editor's switches). */
const offers = (state: Pick<AppState, "mcpServers">, tool: string) => BUILTIN_TOOLS.includes(tool) || state.mcpServers.some((s) => s.id === tool);

/**
 * Apply a pulled row. Builds the agent `crew-<row.id>` when `bot` is null, else
 * updates it. Paths in `pending` or the link's `dirty` (edited here, not yet sent) are skipped, and so
 * are paths the row holds no newer version of than `link.seen` says. Returns
 * the agent and the skills created or changed (put them in the workspace by id).
 */
export function applyRow(
  state: Pick<AppState, "bots" | "skills" | "mcpServers" | "connections">,
  bot: Bot | null,
  row: CrewAgentRow,
  pending: Set<string>,
  newId: (prefix: string) => string,
): { bot: Bot; skills: Skill[] } {
  const was = bot?.crewAgent;
  const link: Link = { ...(was ?? emptyLink(row.id)), id: row.id, seen: { ...was?.seen }, skillItems: { ...was?.skillItems }, commandItems: { ...was?.commandItems }, createdBy: row.created_by };
  const setup = row.setup;
  const touched: Skill[] = [];

  // a path is removed when it is null, or gone from the row though this computer had seen it
  // unsent local edits (in `pending` or saved on the link as `dirty`) are never overwritten
  const unsent = new Set([...pending, ...(was?.dirty ?? [])]);
  // on an agent that exists here, a path is a remote change only when its version is newer than the one seen;
  // an older row, or one already applied, changes nothing (and `seen` never goes back)
  const fresh = (path: string) => {
    if (!bot) return true;
    const v = row.field_edits[path]?.v;
    if (v === undefined) return setup[path] === undefined && path in link.seen; // removed without a record
    return v > (link.seen[path] ?? 0);
  };
  const held = (path: string) => unsent.has(path) || !fresh(path);
  const live = (path: string) => !held(path) && setup[path] !== undefined && setup[path] !== null;
  const gone = (path: string) => !held(path) && (setup[path] === null || (setup[path] === undefined && path in link.seen));

  /* ---- plain fields */
  const patch: Partial<Bot> = {};
  const text = (path: "from" | "to") => (live(path) ? color(setup[path], "") : "");
  // the name stays unique here (@mentions go by name); the deduped name is local and never sent back
  const remoteName = live("name") ? safeName(str(setup.name, 80)) : "";
  if (remoteName) {
    const others = state.bots.filter((b) => b.id !== (bot?.id ?? `crew-${row.id}`)).map((b) => b.name);
    patch.name = uniqueName(remoteName, "crew", others);
  }
  if (text("from")) patch.from = text("from");
  if (text("to")) patch.to = text("to");
  if (live("role") && str(setup.role, 120)) patch.role = str(setup.role, 120);
  if (live("instructions") && typeof setup.instructions === "string") patch.instructions = str(setup.instructions, MAX_INSTRUCTIONS);
  if (live("thinking")) patch.thinking = oneOf(setup.thinking, THINKING, "auto");
  for (const k of ["checkBeforeDone", "learning"] as const) {
    if (live(k) && typeof setup[k] === "boolean") patch[k] = setup[k] as boolean;
    else if (gone(k)) patch[k] = undefined;
  }

  /* ---- skills: global objects, so a changed one is updated in place and a removed one only leaves this agent */
  let skillIds = [...(bot?.skills ?? [])];
  for (const [path, value] of Object.entries(setup)) {
    if (!path.startsWith(SKILL) || !live(path) || !isObj(value)) continue;
    const item = path.slice(SKILL.length);
    const read = readSkill(value);
    // the local id comes from the item id, so a user's computers all mint the same one (and device sync can't leave one dangling)
    const own = /^[\w-]{1,80}$/.test(item) ? `skill-crew-${item}` : "";
    const local = state.skills.find((s) => s.id === link.skillItems[item]) ?? (own ? state.skills.find((s) => s.id === own) : undefined);
    if (!local) {
      const created: Skill = { id: own || newId("skill"), ...read };
      touched.push(created);
      link.skillItems[item] = created.id;
      skillIds.push(created.id);
    } else {
      if (!same(sansId(local), read)) touched.push({ ...local, ...read });
      link.skillItems[item] = local.id;
      if (!skillIds.includes(local.id)) skillIds.push(local.id);
    }
  }
  for (const item of Object.keys(link.skillItems)) {
    if (!gone(SKILL + item)) continue;
    const dropped = link.skillItems[item];
    skillIds = skillIds.filter((id) => id !== dropped);
    delete link.skillItems[item];
  }

  /* ---- commands */
  let commands: SlashCommand[] = [...(bot?.commands ?? [])];
  const lower = (n: string) => n.toLowerCase();
  for (const [path, value] of Object.entries(setup)) {
    if (!path.startsWith(COMMAND) || !live(path) || !isObj(value)) continue;
    const item = path.slice(COMMAND.length);
    const read = readCommand(value);
    if (!read.name || !read.prompt) continue;
    const old = link.commandItems[item];
    // an agent linked again (it was this crew agent's copy before) takes its own command of that name as the item
    const at = old === undefined ? (bot && !was ? commands.findIndex((c) => lower(c.name) === lower(read.name)) : -1) : commands.findIndex((c) => lower(c.name) === lower(old));
    if (at >= 0) commands[at] = read;
    else if (!commands.some((c) => lower(c.name) === lower(read.name))) commands.push(read);
    else continue; // the crewmate's own command of that name wins
    link.commandItems[item] = read.name;
  }
  for (const item of Object.keys(link.commandItems)) {
    if (!gone(COMMAND + item)) continue;
    const dropped = lower(link.commandItems[item]!);
    commands = commands.filter((c) => lower(c.name) !== dropped);
    delete link.commandItems[item];
  }

  /* ---- disabled tools: one this computer can't offer is remembered, not applied */
  const off = new Set(bot?.disabledTools ?? []);
  const unknown = new Set(link.unknownTools ?? []);
  for (const path of new Set([...Object.keys(setup), ...Object.keys(link.seen)])) {
    if (!path.startsWith(TOOL)) continue;
    const tool = path.slice(TOOL.length);
    if (live(path) && setup[path] === true) {
      if (offers(state, tool)) off.add(tool);
      else unknown.add(tool);
    } else if (gone(path)) {
      off.delete(tool);
      unknown.delete(tool);
    }
  }
  if (unknown.size) link.unknownTools = [...unknown];
  else delete link.unknownTools;

  /* ---- what has been seen, and who edited last */
  // a path never edited has version 0, as the database counts it
  for (const path of new Set([...Object.keys(setup), ...Object.keys(row.field_edits)])) if (!unsent.has(path)) link.seen[path] = Math.max(link.seen[path] ?? 0, row.field_edits[path]?.v ?? 0);
  const newest = Object.values(row.field_edits).reduce<{ at: string; by_name: string } | null>((best, e) => (!best || e.at > best.at ? e : best), null);
  if (newest) link.editedBy = { name: newest.by_name, at: newest.at };

  const base: Bot = bot ?? newBot(state, row, patch.name);
  const next: Bot = { ...base, ...patch, skills: skillIds, disabledTools: [...off], crewAgent: link };
  if (commands.length) next.commands = commands;
  else delete next.commands;
  for (const k of ["checkBeforeDone", "learning"] as const) if (next[k] === undefined) delete next[k];
  return { bot: next, skills: touched };
}

/** A received crew agent on a computer that doesn't have it yet; the crew's fields are laid over this. */
function newBot(state: Pick<AppState, "bots" | "connections">, row: CrewAgentRow, name: string | undefined): Bot {
  const conn = state.connections.find((c) => c.enabled && c.models.length);
  const taken = uniqueName(name ?? "Crew agent", "crew", state.bots.map((b) => b.name));
  return {
    id: `crew-${row.id}`,
    name: taken,
    from: "#8b8b8b",
    to: "#5a5a5a",
    subtitle: "Shared with the crew",
    unread: true,
    modelId: conn ? modelRef(conn.id, conn.models[0]!.id) : DEMO_MODEL,
    thinking: "auto",
    role: "General assistant",
    instructions: "",
    skills: [],
    workplace: "auto",
    computerLabel: `${taken}'s screen`,
  };
}
