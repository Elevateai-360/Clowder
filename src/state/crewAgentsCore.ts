/**
 * Crew agents, the page's half of keeping a shared agent in sync with the crew.
 * Pure logic with injected state, API and timers (no store or window imports),
 * so it runs under node in crewAgents.check.ts; ./crewAgents.ts wires it to the app.
 *
 * - noteBotEdit: a linked agent changed here; its changed shared paths wait in
 *   `pending` and go out one second after the last edit. A path stays pending
 *   until its edit call succeeds, so a pull never overwrites an unsent change.
 * - poll: the main process answers from a fresh my_plan, and only its answer pauses
 *   (crew under two seats) or breaks (no crew) the links; otherwise sync (send
 *   pending, pull rows, apply them, create or relink agents new to this computer).
 */
import { applyRow, diffPaths, toPaths, unknownTools } from "../lib/crewSetup";
import type { CrewPlan } from "../lib/crew";
import type { AppState } from "./store";
import type { Bot, CrewAgentPoll, CrewAgentRow, Skill } from "../types";

export type SyncState = Pick<AppState, "bots" | "skills" | "mcpServers" | "connections" | "prefs" | "threads">;

export interface CrewApi {
  create: (setup: Record<string, unknown>) => Promise<{ id: string; version: number }>;
  edit: (id: string, patch: Record<string, unknown>, base: Record<string, number>) => Promise<{ version: number; skipped: string[] }>;
  stop: (id: string) => Promise<void>;
  poll: (links: Record<string, string>, opts?: { resync?: boolean }) => Promise<CrewAgentPoll>;
}

export interface CrewSyncDeps {
  api: () => CrewApi | undefined;
  get: () => SyncState;
  set: (fn: (s: SyncState) => Partial<SyncState>) => void;
  /** the signed-in user's plan; null when signed out or not loaded yet */
  plan: () => CrewPlan | null;
  /** read the plan again (the main process found it out of date) */
  refreshPlan?: () => void;
  /** the signed-in user's id */
  me: () => Promise<string | null>;
  toast: (text: string) => void;
  uid: (prefix: string) => string;
  itemId: () => string;
  /** run `fn` after `ms`; returns a cancel */
  later: (fn: () => void, ms: number) => () => void;
  removeBot: (botId: string) => void;
  /** a crew agent was just created here from a row */
  onNewBot?: (bot: Bot) => void;
}

export const EDIT_DELAY_MS = 1000;

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");
const GONE = /isn't shared any more/i;
/** the crew's rules say only whoever shared the agent (or the captain) may change it */
const EDIT_REFUSED = /Only whoever shared this agent, or the captain, can change it\./i;

function dropLink(bot: Bot): Bot {
  const { crewAgent: _link, ...rest } = bot;
  return rest;
}

export function createCrewSync(deps: CrewSyncDeps) {
  /** per agent: the shared paths changed here and not yet sent, each with a stamp that grows with every new edit */
  const pending = new Map<string, Map<string, number>>();
  const timers = new Map<string, () => void>();
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();
  /** agents whose last send failed (toasted once per streak) */
  const failing = new Set<string>();
  /** the latest row held per crew agent id */
  const rows = new Map<string, CrewAgentRow>();
  let stamp = 0;
  let generation = 0;
  let primed = false;
  let polling: Promise<void> | null = null;
  /** the links the poll in flight sent (null: not sent yet), and a poll queued after it */
  let sentLinks: string | null = null;
  let queued: Promise<void> | null = null;
  /** read the whole crew on the next poll: a crewmate's value was lost with the rows held in memory */
  let resync = false;

  const botById = (id: string) => deps.get().bots.find((b) => b.id === id);
  const patchBot = (botId: string, fn: (b: Bot) => Bot) => deps.set((s) => ({ bots: s.bots.map((b) => (b.id === botId ? fn(b) : b)) }));
  const upsertSkills = (list: Skill[], touched: Skill[]) => {
    if (!touched.length) return list;
    const by = new Map(touched.map((s) => [s.id, s]));
    const out = list.map((s) => by.get(s.id) ?? s);
    for (const s of touched) if (!list.some((x) => x.id === s.id)) out.push(s);
    return out;
  };

  function breakLink(botId: string): void {
    pending.delete(botId);
    timers.get(botId)?.();
    timers.delete(botId);
    failing.delete(botId);
    patchBot(botId, dropLink);
  }

  function recordRemoved(crewId: string): void {
    deps.set((s) => ({ prefs: { ...s.prefs, removedCrewAgents: [...new Set([...(s.prefs.removedCrewAgents ?? []), crewId])].slice(-500) } }));
  }

  /* ------------------------------------------------------------ sharing */

  async function shareWithCrew(botId: string): Promise<boolean> {
    const api = deps.api();
    if (!api) {
      deps.toast("Sharing with the crew needs the desktop app.");
      return false;
    }
    const bot = botById(botId);
    if (!bot) return false;
    if (bot.crewAgent) {
      deps.toast(`${bot.name} is already shared with the crew.`);
      return false;
    }
    const crew = deps.plan()?.crew;
    if (!crew || crew.seats < 2) {
      deps.toast("Sharing an agent needs a crew of two or more.");
      return false;
    }
    try {
      const me = await deps.me();
      const { paths, link } = toPaths(bot, deps.get().skills, undefined, deps.itemId);
      const { id, version } = await api.create(paths);
      // every path sent was written at `version`: an edit made before the first poll goes with that base
      const seen: Record<string, number> = {};
      for (const [path, value] of Object.entries(paths)) if (value !== undefined && value !== null) seen[path] = version;
      // the agent keeps its id, threads and memory; it just gains the link
      patchBot(botId, (b) => ({ ...b, crewAgent: { ...link, id, seen, ...(me ? { createdBy: me } : {}) } }));
      deps.toast(`Shared ${bot.name} with the crew`);
      void poll(); // saves the link in the main process before anything is learned
      return true;
    } catch (e) {
      deps.toast(cleanError(e));
      return false;
    }
  }

  async function stopSharing(botId: string): Promise<boolean> {
    const api = deps.api();
    const bot = botById(botId);
    const link = bot?.crewAgent;
    if (!api || !bot || !link) return false;
    try {
      await api.stop(link.id);
    } catch (e) {
      if (!GONE.test(cleanError(e))) {
        deps.toast(cleanError(e));
        return false;
      }
    }
    breakLink(botId);
    rows.delete(link.id);
    deps.toast(`Stopped sharing ${bot.name}. Everyone keeps a private copy.`);
    return true;
  }

  /** Leave the crew's copy off this computer: the agent goes, and it's never brought back. */
  function removeJustForMe(botId: string): void {
    const link = botById(botId)?.crewAgent;
    if (link) recordRemoved(link.id);
    pending.delete(botId);
    timers.get(botId)?.();
    timers.delete(botId);
    deps.removeBot(botId);
  }

  /* -------------------------------------------------------------- edits */

  function noteBotEdit(botId: string, before: Bot, after: Bot, skillsBefore?: Skill[]): void {
    const link = after.crewAgent;
    if (!link) return;
    const skills = deps.get().skills;
    const was = toPaths(before, skillsBefore ?? skills, link, deps.itemId);
    const now = toPaths(after, skills, was.link, deps.itemId);
    const changed = Object.keys(diffPaths(was.paths, now.paths, unknownTools(link, after)));
    // the item ids of skills and /commands added here are kept, so the next diff finds them again;
    // the changed paths are saved on the agent (dirty) so a restart or a pause can't lose them
    const itemsChanged = JSON.stringify(now.link.skillItems) !== JSON.stringify(link.skillItems) || JSON.stringify(now.link.commandItems) !== JSON.stringify(link.commandItems);
    if (itemsChanged || changed.length) {
      patchBot(botId, (b) => {
        if (!b.crewAgent) return b;
        const dirty = [...new Set([...(b.crewAgent.dirty ?? []), ...changed])];
        return { ...b, crewAgent: { ...b.crewAgent, skillItems: now.link.skillItems, commandItems: now.link.commandItems, ...(dirty.length ? { dirty } : {}) } };
      });
    }
    if (!changed.length) return;
    const mine = pending.get(botId) ?? new Map<string, number>();
    for (const path of changed) mine.set(path, ++stamp);
    pending.set(botId, mine);
    timers.get(botId)?.();
    timers.delete(botId);
    if (link.paused) return; // sent when the pause lifts
    timers.set(
      botId,
      deps.later(() => void flush(botId), EDIT_DELAY_MS),
    );
  }

  /** A skill (shared by every agent using it) was edited or deleted: tell the linked agents that use it. */
  function noteSkillEdit(skillId: string, skillsBefore: Skill[]): void {
    for (const bot of deps.get().bots) if (bot.crewAgent && bot.skills.includes(skillId)) noteBotEdit(bot.id, bot, bot, skillsBefore);
  }

  /**
   * Send what changed here. One send runs at a time per agent; a call during one waits for it
   * (and for any edits made meanwhile), so a poll never pulls before its own changes are in.
   */
  function flush(botId: string): Promise<void> {
    const busy = running.get(botId);
    if (busy) {
      again.add(botId);
      return busy;
    }
    const run = (async () => {
      do {
        again.delete(botId);
        await sendOnce(botId);
      } while (again.has(botId));
    })().finally(() => running.delete(botId));
    running.set(botId, run);
    return run;
  }

  async function sendOnce(botId: string): Promise<void> {
    timers.delete(botId);
    const bot = botById(botId);
    const link = bot?.crewAgent;
    const api = deps.api();
    if (!bot || !link) {
      pending.delete(botId);
      return;
    }
    if (link.paused || !api) return; // kept (dirty) for when the pause lifts
    // what to send: this session's edits, and any saved on the agent by an earlier one
    const sent = new Map<string, number>((link.dirty ?? []).map((p) => [p, 0]));
    for (const [path, at] of pending.get(botId) ?? []) sent.set(path, at);
    if (!sent.size) return;
    const { paths } = toPaths(bot, deps.get().skills, link, deps.itemId);
    const patch: Record<string, unknown> = {};
    const base: Record<string, number> = {};
    for (const path of sent.keys()) {
      patch[path] = path in paths ? paths[path] : null;
      base[path] = link.seen[path] ?? 0;
    }
    try {
      const r = await api.edit(link.id, patch, base);
      failing.delete(botId);
      const skipped = new Set(r.skipped);
      const now = pending.get(botId);
      // done with a path unless it was edited again while this was on its way
      const done = new Set([...sent].filter(([path, at]) => skipped.has(path) || (now?.get(path) ?? 0) === at).map(([path]) => path));
      for (const path of done) now?.delete(path);
      if (now && !now.size) pending.delete(botId);
      patchBot(botId, (b) => {
        if (!b.crewAgent) return b;
        const seen = { ...b.crewAgent.seen };
        for (const path of sent.keys()) if (!skipped.has(path)) seen[path] = Math.max(seen[path] ?? 0, r.version);
        const { dirty: was, ...rest } = b.crewAgent;
        const dirty = (was ?? []).filter((p) => !done.has(p));
        return { ...b, crewAgent: { ...rest, seen, ...(dirty.length ? { dirty } : {}) } };
      });
      if (skipped.size) {
        const row = rows.get(link.id);
        const first = [...skipped][0]!;
        deps.toast(`${row?.field_edits[first]?.by_name || "A crewmate"} changed this meanwhile`);
        // their newer value was held back while ours was unsent; the row we hold has it
        if (row) applyHeld(row);
        // no row holds it (a restart dropped them, and the cursor is past it): read the crew from the start
        if ([...skipped].some((path) => !((row?.field_edits[path]?.v ?? 0) > (base[path] ?? 0)))) resync = true;
      }
    } catch (e) {
      const text = cleanError(e);
      if (GONE.test(text)) {
        breakLink(botId);
        deps.toast(`${bot.name} isn't shared with the crew any more`);
      } else if (EDIT_REFUSED.test(text)) {
        refuseEdits(botId, link.id, text);
      } else if (!failing.has(botId)) {
        failing.add(botId);
        deps.toast(text);
      }
    }
  }

  /**
   * The server refused these edits for good (a crew rule): forget them instead of retrying,
   * so the next read puts the crew's version back, and say so once.
   */
  function refuseEdits(botId: string, crewId: string, text: string): void {
    const bot = botById(botId);
    const dropped = new Set([...(bot?.crewAgent?.dirty ?? []), ...(pending.get(botId)?.keys() ?? [])]);
    pending.delete(botId);
    timers.get(botId)?.();
    timers.delete(botId);
    failing.delete(botId);
    patchBot(botId, (b) => {
      if (!b.crewAgent) return b;
      // seen back to 0: whatever the crew holds counts as newer than what this computer has seen,
      // and a path added here that the crew doesn't hold counts as removed, so the next read strips it
      const seen = { ...b.crewAgent.seen };
      for (const path of dropped) seen[path] = 0;
      const { dirty: _d, ...rest } = b.crewAgent;
      return { ...b, crewAgent: { ...rest, seen } };
    });
    resync = true;
    deps.toast(text);
    // the crew's rules may have changed since the plan was read: read it again so the locks show
    deps.refreshPlan?.();
    const row = rows.get(crewId);
    if (row) applyHeld(row);
    void poll();
  }

  /** Apply a row already held to the agent linked to it. */
  function applyHeld(row: CrewAgentRow): void {
    deps.set((s) => {
      const bot = s.bots.find((b) => b.crewAgent?.id === row.id);
      if (!bot) return {};
      const out = applyRow(s, bot, row, new Set(pending.get(bot.id)?.keys()), deps.uid);
      return { bots: s.bots.map((b) => (b.id === bot.id ? out.bot : b)), skills: upsertSkills(s.skills, out.skills) };
    });
  }

  /* --------------------------------------------------------------- poll */

  const linked = () => deps.get().bots.filter((b) => b.crewAgent);
  const currentLinks = () => {
    const links: Record<string, string> = {};
    for (const b of linked()) links[b.id] = b.crewAgent!.id;
    return links;
  };

  /** Sync now. A call while one runs joins it, unless that one already sent other links: then one more runs after it. */
  function poll(): Promise<void> {
    if (polling) {
      if (sentLinks === null || sentLinks === JSON.stringify(currentLinks())) return polling;
      if (!queued) {
        const next = polling
          .catch(() => undefined)
          .then(() => {
            if (queued === next) queued = null;
            return poll();
          });
        queued = next;
      }
      return queued;
    }
    const mine = generation;
    sentLinks = null;
    const run = pollOnce(mine).finally(() => {
      if (polling === run) {
        polling = null;
        sentLinks = null;
      }
    });
    polling = run;
    return run;
  }

  function setPaused(on: boolean): void {
    for (const b of linked()) {
      if (!!b.crewAgent!.paused === on) continue;
      patchBot(b.id, (x) => {
        const { paused: _p, ...rest } = x.crewAgent!;
        return { ...x, crewAgent: on ? { ...rest, paused: true } : rest };
      });
    }
  }

  /** Changes made here go first (including ones a restart or a pause left saved on the agent). */
  async function sendUnsent(): Promise<void> {
    const unsent = new Set([...pending.keys(), ...linked().filter((b) => b.crewAgent!.dirty?.length).map((b) => b.id)]);
    await Promise.all([...unsent].map((id) => flush(id)));
  }

  /**
   * Two agents here linked to one crew agent (this computer made a copy before device sync
   * brought the sharer's own): keep the sharer's (not crew-*), else the older; the other goes,
   * or is only unlinked if someone has talked to it.
   */
  function dedupe(): void {
    const by = new Map<string, Bot[]>();
    for (const b of linked()) by.set(b.crewAgent!.id, [...(by.get(b.crewAgent!.id) ?? []), b]);
    for (const twins of by.values()) {
      if (twins.length < 2) continue;
      const keep = twins.find((b) => !b.id.startsWith("crew-")) ?? twins[0]!;
      for (const b of twins) {
        if (b === keep) continue;
        const talked = Object.values(deps.get().threads).some((t) => t.botId === b.id && t.messages.some((m) => m.author !== "system"));
        breakLink(b.id); // first, so removing it doesn't mark the crew agent removed here
        if (!talked) deps.removeBot(b.id);
      }
    }
  }

  async function pollOnce(mine: number): Promise<void> {
    const api = deps.api();
    const plan = deps.plan();
    if (!api || !plan) return; // signed out, or the plan isn't loaded yet: leave everything as it is
    dedupe();

    // the cached plan only decides whether to send first; pause or break comes from the main process's answer
    const cachedOk = !!plan.crew && plan.crew.seats >= 2;
    if (cachedOk) {
      setPaused(false);
      await sendUnsent();
      if (mine !== generation) return;
    }

    const links = currentLinks();
    sentLinks = JSON.stringify(links);
    const reread = resync;
    let feed: CrewAgentPoll;
    try {
      feed = await api.poll(links, reread ? { resync: true } : undefined);
    } catch {
      return; // offline or refused: the next poll tries again
    }
    if (mine !== generation) return;
    if (feed.state === "signedOut") return;
    if (feed.state === "none") {
      for (const b of linked()) breakLink(b.id); // the agents stay, private
      rows.clear();
      if (plan.crew) deps.refreshPlan?.();
      return;
    }
    if (feed.state === "paused") {
      setPaused(true); // kept, and sent when the pause lifts
      if (cachedOk) deps.refreshPlan?.();
      return;
    }
    if (reread) resync = false;
    if (!cachedOk) {
      deps.refreshPlan?.();
      setPaused(false);
      await sendUnsent();
      if (mine !== generation) return;
    }
    const me = await deps.me();
    if (mine !== generation) return;

    const quiet = !primed; // the first poll of a session shows what exists without a toast each
    primed = true;
    for (const row of feed.agents) {
      const s = deps.get();
      const bot = s.bots.find((b) => b.crewAgent?.id === row.id);
      if (row.deleted_at) {
        rows.delete(row.id);
        if (bot) {
          breakLink(bot.id);
          deps.toast(`${bot.name} isn't shared with the crew any more`);
        }
        continue;
      }
      rows.set(row.id, row);
      if (bot) {
        applyHeld(row);
        continue;
      }
      if ((s.prefs.removedCrewAgents ?? []).includes(row.id)) continue;
      // this computer's copy, unlinked when the crew went (left, or under two seats then gone): link it again
      const orphan = s.bots.find((b) => b.id === `crew-${row.id}`);
      if (orphan) {
        if (!orphan.crewAgent)
          deps.set((st) => {
            const cur = st.bots.find((b) => b.id === orphan.id);
            if (!cur || cur.crewAgent) return {};
            const out = applyRow(st, cur, row, new Set(), deps.uid);
            return { bots: st.bots.map((b) => (b.id === cur.id ? out.bot : b)), skills: upsertSkills(st.skills, out.skills) };
          });
        continue;
      }
      let created: Bot | null = null;
      deps.set((st) => {
        const out = applyRow(st, null, row, new Set(), deps.uid);
        created = out.bot;
        return { bots: [...st.bots, out.bot], skills: upsertSkills(st.skills, out.skills) };
      });
      if (!created) continue;
      deps.onNewBot?.(created);
      if (!quiet && row.created_by !== me) {
        const newest = Object.values(row.field_edits).reduce<{ at: string; by_name: string } | null>((best, e) => (!best || e.at > best.at ? e : best), null);
        deps.toast(`${newest?.by_name || "A crewmate"} shared ${(created as Bot).name} with the crew`);
      }
    }
  }

  /** Another account (or none): forget everything held for the last one. */
  function reset(): void {
    generation++;
    polling = null;
    sentLinks = null;
    queued = null;
    resync = false;
    primed = false;
    for (const cancel of timers.values()) cancel();
    timers.clear();
    pending.clear();
    running.clear();
    again.clear();
    failing.clear();
    rows.clear();
  }

  return { shareWithCrew, stopSharing, removeJustForMe, noteBotEdit, noteSkillEdit, flush, poll, reset };
}
