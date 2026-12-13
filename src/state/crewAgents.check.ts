/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { createCrewSync, type CrewApi, type CrewSyncDeps, type SyncState } from "./crewAgentsCore";
import type { CrewPlan } from "../lib/crew";
import type { Bot, CrewAgentPoll, CrewAgentRow, Skill, Thread } from "../types";

const UUID = "11111111-1111-1111-1111-111111111111";
const ME = "user-me";

const plan = (seats: number | null): CrewPlan => ({
  plan: seats ? "crew" : "free",
  sharesLeft: 3,
  sharesPerMonth: 3,
  crew: seats ? { id: "c1", name: "Crew", role: "owner", seats, members: [], invites: [], rules: { share_agents: "anyone", edit_agents: "anyone", publish_library: "anyone", share_outside: true }, billing: null, comped: false } : null,
  invitesToMe: [],
  ownCredits: false,
});

const sumSkill: Skill = { id: "s1", name: "Summarise", emoji: "📝", description: "Short", instructions: "Three bullets." };
const mine: Bot = {
  id: "b1",
  name: "Brody",
  from: "#112233",
  to: "#445566",
  subtitle: "Does research",
  modelId: "c1::big",
  thinking: "high",
  role: "Analyst",
  instructions: "Be brief.",
  skills: [],
  workplace: "pc",
  computerLabel: "Brody's screen",
};

const row = (id: string, setup: Record<string, unknown>, edits: CrewAgentRow["field_edits"] = {}, extra: Partial<CrewAgentRow> = {}): CrewAgentRow => ({
  id,
  setup,
  field_edits: edits,
  version: 3,
  deleted_at: null,
  created_by: "user-ann",
  ...extra,
});
const setupOf = (name: string, instructions = "Hello") => ({ name, from: "#111111", to: "#222222", subtitle: "Shared", role: "Helper", instructions, thinking: "auto" });

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function harness(opts: { bots?: Bot[]; skills?: Skill[]; seats?: number | null; removed?: string[] } = {}) {
  const st: SyncState = { bots: opts.bots ?? [], skills: opts.skills ?? [], mcpServers: [], connections: [], threads: {}, prefs: { removedCrewAgents: opts.removed } as SyncState["prefs"] };
  const calls = { create: [] as unknown[], edit: [] as { id: string; patch: Record<string, unknown>; base: Record<string, number> }[], stop: [] as string[], poll: [] as Record<string, string>[], pollOpts: [] as ({ resync?: boolean } | undefined)[], refreshPlan: 0 };
  const toasts: string[] = [];
  const env = {
    /** the plan the page has cached */
    seats: opts.seats === undefined ? 2 : opts.seats,
    /** the plan the main process reads fresh (undefined: the same as the cached one) */
    hostSeats: undefined as number | null | undefined,
    feeds: [] as { version: number; agents: CrewAgentRow[] }[],
    /** what a resync (a read from the start) returns */
    resyncFeed: null as { version: number; agents: CrewAgentRow[] } | null,
    createVersion: 1,
    /** while set, the main process holds every poll until it resolves */
    hold: null as Promise<void> | null,
    editResult: (_id: string, _patch: Record<string, unknown>): { version: number; skipped: string[] } => ({ version: 9, skipped: [] }),
    editFails: null as Error | null,
    timers: [] as (() => void)[],
  };
  const api: CrewApi = {
    create: async (setup) => {
      calls.create.push(setup);
      return { id: UUID, version: env.createVersion };
    },
    edit: async (id, patch, base) => {
      calls.edit.push({ id, patch, base });
      if (env.editFails) throw env.editFails;
      return env.editResult(id, patch);
    },
    stop: async (id) => void calls.stop.push(id),
    poll: async (links, o): Promise<CrewAgentPoll> => {
      calls.poll.push(links);
      calls.pollOpts.push(o);
      if (env.hold) await env.hold;
      const seats = env.hostSeats === undefined ? env.seats : env.hostSeats;
      if (seats === null) return { state: "none" };
      if (seats < 2) return { state: "paused" };
      if (o?.resync && env.resyncFeed) return { state: "ok", ...env.resyncFeed };
      return { state: "ok", ...(env.feeds.length ? env.feeds.shift()! : { version: 1, agents: [] }) };
    },
  };
  let n = 0;
  const deps: CrewSyncDeps = {
    api: () => api,
    get: () => st,
    set: (fn) => Object.assign(st, fn(st)),
    plan: () => plan(env.seats),
    me: async () => ME,
    toast: (t) => void toasts.push(t),
    uid: (p) => `${p}-${++n}`,
    itemId: () => `item-${++n}`,
    later: (fn) => {
      env.timers.push(fn);
      return () => undefined;
    },
    // as the app's removeBot: a linked agent removed is recorded as never to be brought back
    removeBot: (id) => {
      const crewId = st.bots.find((b) => b.id === id)?.crewAgent?.id;
      st.bots = st.bots.filter((b) => b.id !== id);
      st.threads = Object.fromEntries(Object.entries(st.threads).filter(([, t]) => t.botId !== id));
      if (crewId) st.prefs = { ...st.prefs, removedCrewAgents: [...new Set([...(st.prefs.removedCrewAgents ?? []), crewId])] };
    },
    refreshPlan: () => void calls.refreshPlan++,
  };
  const h = {
    sync: createCrewSync(deps),
    st,
    calls,
    toasts,
    env,
    /** an app restart: the bots are kept, everything held in memory is gone */
    restart() {
      h.sync = createCrewSync(deps);
    },
  };
  return h;
}

(async () => {

/* ---------------- seats 2: the agent is created once; a second poll adds no duplicate */
{
  const h = harness();
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"), { name: { v: 1, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll(); // first poll of a session: no toast storm
  assert.equal(h.st.bots.length, 1);
  assert.equal(h.st.bots[0]!.id, `crew-${UUID}`);
  assert.equal(h.st.bots[0]!.crewAgent!.id, UUID);
  assert.deepEqual(h.toasts, []);
  h.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Ann's agent", "Changed"), { instructions: { v: 4, at: "2026-12-12T10:05:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots.length, 1);
  assert.equal(h.st.bots[0]!.instructions, "Changed");
  assert.deepEqual(h.calls.poll[1], { [`crew-${UUID}`]: UUID });
}

/* ---------------- later new rows toast the creator's name, but not your own */
{
  const h = harness();
  await h.sync.poll(); // primes the session
  h.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Scout"), { name: { v: 1, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.deepEqual(h.toasts, ["Ann shared Scout with the crew"]);
  const own = harness();
  await own.sync.poll();
  own.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Mine"), {}, { created_by: ME })] });
  await own.sync.poll();
  assert.deepEqual(own.toasts, []);
}

/* ---------------- seats 1: link kept and paused, nothing pushed or applied; seats 2: unpaused, no duplicate */
{
  const h = harness();
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await h.sync.poll();
  h.env.seats = 1;
  const pollsBefore = h.calls.poll.length;
  h.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Renamed"), { name: { v: 5, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.calls.poll.length, pollsBefore + 1, "the main process decides");
  assert.equal(h.st.bots[0]!.crewAgent!.paused, true);
  assert.equal(h.st.bots[0]!.name, "Ann's agent");
  h.env.feeds.length = 0;
  h.env.seats = 2;
  h.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Renamed"), { name: { v: 5, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots.length, 1);
  assert.equal(h.st.bots[0]!.crewAgent!.paused, undefined);
  assert.equal(h.st.bots[0]!.name, "Renamed");
}

/* ---------------- no crew: the link is dropped, the agent stays; a tombstone does the same */
{
  const h = harness();
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await h.sync.poll();
  h.env.seats = null;
  await h.sync.poll();
  assert.equal(h.st.bots.length, 1);
  assert.equal(h.st.bots[0]!.crewAgent, undefined);

  const t = harness();
  t.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await t.sync.poll();
  t.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Ann's agent"), {}, { deleted_at: "2026-12-12T11:00:00Z" })] });
  await t.sync.poll();
  assert.equal(t.st.bots.length, 1);
  assert.equal(t.st.bots[0]!.crewAgent, undefined);
}

/* ---------------- removed ids are never recreated; removeJustForMe records the id */
{
  const h = harness({ removed: [UUID] });
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await h.sync.poll();
  assert.equal(h.st.bots.length, 0);

  const g = harness();
  g.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await g.sync.poll();
  g.sync.removeJustForMe(`crew-${UUID}`);
  assert.equal(g.st.bots.length, 0);
  assert.deepEqual(g.st.prefs.removedCrewAgents, [UUID]);
  g.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Ann's agent", "More"))] });
  await g.sync.poll();
  assert.equal(g.st.bots.length, 0);
}

/* ---------------- shareWithCrew links the existing bot in place; stopSharing keeps a private copy */
{
  const h = harness({ bots: [{ ...mine, skills: ["s1"] }], skills: [sumSkill] });
  assert.equal(await h.sync.shareWithCrew("b1"), true);
  await h.sync.poll(); // joins the poll share started
  const link = h.st.bots[0]!.crewAgent!;
  assert.equal(h.st.bots[0]!.id, "b1");
  assert.equal(link.id, UUID);
  assert.equal(link.createdBy, ME);
  assert.equal(Object.values(link.skillItems)[0], "s1");
  const sent = h.calls.create[0] as Record<string, unknown>;
  assert.equal(sent.name, "Brody");
  assert.equal(h.calls.poll.length, 1, "polls right away so the links are saved");
  assert.deepEqual(h.calls.poll[0], { b1: UUID });
  assert.equal(h.st.bots.length, 1, "no duplicate");
  assert.equal(await h.sync.stopSharing("b1"), true);
  assert.deepEqual(h.calls.stop, [UUID]);
  assert.equal(h.st.bots[0]!.crewAgent, undefined);
}

/* ---------------- edits: debounced, sent with base = seen, seen updated; a failure stays pending across a pull */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll(); // joins the poll share started
  h.env.feeds.push({ version: 5, agents: [row(UUID, { ...setupOf("Brody"), instructions: "Be brief." }, { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" }, name: { v: 1, at: "2026-12-12T09:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 2);

  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Be very brief." };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  assert.equal(h.calls.edit.length, 0, "waits for the debounce");
  h.env.editFails = new Error("offline");
  await h.sync.flush("b1");
  assert.deepEqual(h.calls.edit[0], { id: UUID, patch: { instructions: "Be very brief." }, base: { instructions: 2 } });

  // a pull while the edit is still unsent must not overwrite it
  h.env.feeds.push({ version: 6, agents: [row(UUID, { ...setupOf("Brody"), instructions: "Be brief." }, { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  h.env.editFails = new Error("offline");
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.instructions, "Be very brief.");
  assert.equal(h.calls.edit.length, 2, "the poll retried the pending edit");

  h.env.editFails = null;
  h.env.editResult = () => ({ version: 9, skipped: [] });
  await h.sync.flush("b1");
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 9);
  const n = h.calls.edit.length;
  await h.sync.flush("b1");
  assert.equal(h.calls.edit.length, n, "nothing left pending");
}

/* ---------------- a stale edit's skipped path: one toast, the crewmate's value comes back */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll(); // joins the poll share started
  h.toasts.length = 0; // the "Shared ..." toast
  const edits = { name: { v: 1, at: "2026-12-12T09:00:00Z", by_name: "Ann" }, instructions: { v: 7, at: "2026-12-12T10:00:00Z", by_name: "Ann" } };
  h.env.feeds.push({ version: 5, agents: [row(UUID, { ...setupOf("Brody"), instructions: "Ann's text" }, edits)] });
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Mine", role: "Mine too" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  h.env.editResult = () => ({ version: 10, skipped: ["instructions"] });
  await h.sync.flush("b1");
  assert.deepEqual(h.toasts, ["Ann changed this meanwhile"]);
  // the server holds something newer than we have seen: the next poll brings it
  assert.equal(h.st.bots[0]!.instructions, "Mine");
  h.env.feeds.push({ version: 8, agents: [row(UUID, { ...setupOf("Brody"), instructions: "Ann's newer text", role: "Mine too" }, { ...edits, instructions: { v: 11, at: "2026-12-12T12:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.instructions, "Ann's newer text");
  assert.equal(h.st.bots[0]!.role, "Mine too");
  assert.equal(h.st.bots[0]!.crewAgent!.seen.role, 10);
  const n = h.calls.edit.length;
  await h.sync.flush("b1");
  assert.equal(h.calls.edit.length, n);
  assert.equal(h.toasts.length, 1);
}

/* ---------------- an edit to an agent that's no longer shared breaks the link */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll(); // joins the poll share started
  const before = h.st.bots[0]!;
  const after = { ...before, role: "Boss" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  h.env.editFails = new Error("This crew agent isn't shared any more.");
  await h.sync.flush("b1");
  assert.equal(h.st.bots[0]!.crewAgent, undefined);
  assert.equal(h.st.bots[0]!.role, "Boss");
}

/* ---------------- paused agents don't note edits; a skill edit reaches the agents that use it */
{
  const h = harness({ bots: [{ ...mine, skills: ["s1"] }], skills: [sumSkill] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll(); // joins the poll share started
  const old = h.st.skills;
  h.st.skills = [{ ...sumSkill, instructions: "Five bullets." }];
  h.sync.noteSkillEdit("s1", old);
  await h.sync.flush("b1");
  const item = Object.keys(h.st.bots[0]!.crewAgent!.skillItems)[0]!;
  assert.deepEqual(h.calls.edit.at(-1)!.patch, { [`skills.${item}`]: { name: "Summarise", emoji: "📝", description: "Short", instructions: "Five bullets." } });

  h.env.seats = 1;
  await h.sync.poll();
  const n = h.calls.edit.length;
  const before = h.st.bots[0]!;
  h.sync.noteBotEdit("b1", before, { ...before, role: "Other" });
  await h.sync.flush("b1");
  assert.equal(h.calls.edit.length, n);
}

/* ---------------- an edit that failed offline survives a restart: not reverted, pushed */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  h.env.feeds.push({ version: 5, agents: [row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Offline edit" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  h.env.editFails = new Error("offline");
  await h.sync.flush("b1");
  assert.deepEqual(h.st.bots[0]!.crewAgent!.dirty, ["instructions"]);
  h.restart();
  h.env.feeds.push({ version: 6, agents: [row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  h.env.editFails = null;
  const n = h.calls.edit.length;
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.instructions, "Offline edit");
  assert.deepEqual(h.calls.edit[n], { id: UUID, patch: { instructions: "Offline edit" }, base: { instructions: 2 } });
  assert.equal(h.st.bots[0]!.crewAgent!.dirty, undefined);
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 9);
}

/* ---------------- an edit made while paused is pushed after resume and not overwritten */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  h.env.seats = 1;
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.crewAgent!.paused, true);
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "While paused" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  assert.deepEqual(h.st.bots[0]!.crewAgent!.dirty, ["instructions"]);
  await h.sync.flush("b1");
  assert.equal(h.calls.edit.length, 0, "nothing sent while paused");
  h.env.seats = 2;
  h.env.feeds.push({ version: 5, agents: [row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 1, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.instructions, "While paused");
  assert.equal(h.calls.edit.length, 1);
  assert.deepEqual(h.calls.edit[0]!.patch, { instructions: "While paused" });
  assert.equal(h.st.bots[0]!.crewAgent!.dirty, undefined);
}

/* ---------------- a row older than seen, applied after a successful send, is a no-op */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Fresh" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  await h.sync.flush("b1");
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 9);
  // the poll's snapshot was taken before the edit landed
  h.env.feeds.push({ version: 5, agents: [row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.instructions, "Fresh");
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 9, "seen doesn't regress");
}

/* ---------------- a poll waits for a send in flight */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Racing" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  const order: string[] = [];
  const first = h.sync.flush("b1").then(() => order.push("send"));
  const poll = h.sync.poll().then(() => order.push("poll"));
  await Promise.all([first, poll]);
  assert.deepEqual(order, ["send", "poll"]);
  assert.equal(h.calls.edit.length, 1);
}

/* ---------------- deleting a skill pushes skills.<id>: null and the next poll doesn't bring it back */
{
  const h = harness({ bots: [{ ...mine, skills: ["s1"] }], skills: [sumSkill] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  const item = Object.keys(h.st.bots[0]!.crewAgent!.skillItems)[0]!;
  const row0 = row(UUID, { ...setupOf("Brody", "Be brief."), [`skills.${item}`]: { name: "Summarise", emoji: "📝", description: "Short", instructions: "Three bullets." } }, { [`skills.${item}`]: { v: 1, at: "2026-12-12T10:00:00Z", by_name: "Me" } });
  h.env.feeds.push({ version: 3, agents: [row0] });
  await h.sync.poll();
  // what SkillsPanel's delete does
  const skillsBefore = h.st.skills;
  const userBefore = h.st.bots[0]!;
  h.st.skills = [];
  h.st.bots = [{ ...userBefore, skills: [] }];
  h.sync.noteBotEdit("b1", userBefore, h.st.bots[0]!, skillsBefore);
  await h.sync.flush("b1");
  assert.deepEqual(h.calls.edit.at(-1)!.patch, { [`skills.${item}`]: null });
  assert.deepEqual(h.st.bots[0]!.crewAgent!.skillItems, {});
  // a feed that still shows the old row (older than what we sent), then the server's removal
  h.env.feeds.push({ version: 4, agents: [row0] });
  await h.sync.poll();
  assert.deepEqual(h.st.skills, []);
  assert.deepEqual(h.st.bots[0]!.skills, []);
  h.env.feeds.push({ version: 5, agents: [row(UUID, { ...setupOf("Brody", "Be brief."), [`skills.${item}`]: null }, { [`skills.${item}`]: { v: 9, at: "2026-12-12T11:00:00Z", by_name: "Me" } })] });
  await h.sync.poll();
  assert.deepEqual(h.st.skills, []);
  assert.deepEqual(h.st.bots[0]!.skills, []);
}

/* ---------------- a stale cached plan: the main process's answer decides pause or break */
{
  const h = harness();
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await h.sync.poll();
  h.env.hostSeats = 1; // the crew dropped to one seat; the page still has the paid plan cached
  h.env.feeds.push({ version: 2, agents: [row(UUID, setupOf("Renamed"), { name: { v: 5, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  assert.equal(h.st.bots.length, 1);
  assert.equal(h.st.bots[0]!.crewAgent?.id, UUID, "the link is kept");
  assert.equal(h.st.bots[0]!.crewAgent?.paused, true);
  assert.equal(h.st.bots[0]!.name, "Ann's agent");
  assert.equal(h.calls.refreshPlan, 1, "the cached plan is refreshed");
  // the cached plan says no crew, the main process says the crew is fine: nothing is broken
  h.env.seats = null;
  h.env.hostSeats = 2;
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.crewAgent?.id, UUID);
  assert.equal(h.st.bots[0]!.crewAgent?.paused, undefined);
  assert.equal(h.st.bots[0]!.name, "Renamed");
  // the main process says no crew: break
  h.env.hostSeats = null;
  await h.sync.poll();
  assert.equal(h.st.bots.length, 1);
  assert.equal(h.st.bots[0]!.crewAgent, undefined);
}

/* ---------------- leaving and rejoining: the same crew-<id> agent is linked again, no duplicate */
{
  const h = harness();
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"), { name: { v: 1, at: "2026-12-12T09:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  h.env.seats = null;
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.crewAgent, undefined);
  h.env.seats = 2;
  h.env.feeds.push({ version: 6, agents: [row(UUID, setupOf("Ann's agent", "Rejoined"), { name: { v: 1, at: "2026-12-12T09:00:00Z", by_name: "Ann" }, instructions: { v: 6, at: "2026-12-12T12:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  const relinked: Bot = h.st.bots[0]!;
  assert.equal(h.st.bots.length, 1);
  assert.equal(relinked.id, `crew-${UUID}`);
  assert.equal(relinked.crewAgent?.id, UUID);
  assert.equal(relinked.instructions, "Rejoined");
  // one removed here is never relinked
  const r = harness();
  r.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Ann's agent"))] });
  await r.sync.poll();
  r.env.seats = null;
  await r.sync.poll();
  r.st.prefs = { ...r.st.prefs, removedCrewAgents: [UUID] };
  r.env.seats = 2;
  r.env.feeds.push({ version: 6, agents: [row(UUID, setupOf("Ann's agent", "Rejoined"), { instructions: { v: 6, at: "2026-12-12T12:00:00Z", by_name: "Ann" } })] });
  await r.sync.poll();
  assert.equal(r.st.bots[0]!.crewAgent, undefined);
}

/* ---------------- two local agents linked to one crew agent: the sharer's own is kept */
{
  const thread = (id: string, botId: string, author: "system" | "user"): Thread => ({ id, botId, title: "t", at: 1, status: "active", messages: [{ id: `m-${id}`, author, at: 1, body: { kind: "text", text: "hi" } }] }) as Thread;
  // this computer polled before device sync brought the sharer's agent over
  const h = harness();
  h.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Brody"), {}, { created_by: ME })] });
  await h.sync.poll();
  h.st.threads = { w: thread("w", `crew-${UUID}`, "system") };
  const synced: Bot = { ...mine, crewAgent: { id: UUID, seen: {}, skillItems: {}, commandItems: {}, createdBy: ME } };
  h.st.bots = [...h.st.bots, synced];
  await h.sync.poll();
  assert.deepEqual(h.st.bots.map((b) => b.id), ["b1"]);
  assert.equal(h.st.bots[0]!.crewAgent?.id, UUID);
  assert.deepEqual(h.st.threads, {});
  assert.ok(!(h.st.prefs.removedCrewAgents ?? []).includes(UUID), "removing the twin doesn't mark the crew agent removed");
  // a twin someone already chatted with is unlinked, not deleted
  const k = harness();
  k.env.feeds.push({ version: 1, agents: [row(UUID, setupOf("Brody"), {}, { created_by: ME })] });
  await k.sync.poll();
  k.st.threads = { u: thread("u", `crew-${UUID}`, "user") };
  k.st.bots = [...k.st.bots, synced];
  await k.sync.poll();
  assert.deepEqual(k.st.bots.map((b) => [b.id, b.crewAgent?.id]), [[`crew-${UUID}`, undefined], ["b1", UUID]]);
  assert.ok(k.st.threads.u);
}

/* ---------------- an edit right after sharing goes with the version create returned, and lands */
{
  const h = harness({ bots: [mine] });
  h.env.createVersion = 4;
  await h.sync.shareWithCrew("b1");
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 4);
  assert.equal(h.st.bots[0]!.crewAgent!.seen.name, 4);
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Straight after sharing" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  await h.sync.flush("b1");
  assert.deepEqual(h.calls.edit[0], { id: UUID, patch: { instructions: "Straight after sharing" }, base: { instructions: 4 } });
  assert.equal(h.st.bots[0]!.crewAgent!.seen.instructions, 9);
  assert.equal(h.st.bots[0]!.crewAgent!.dirty, undefined);
  assert.ok(!h.toasts.some((t) => /meanwhile/.test(t)));
}

/* ---------------- a poll asked for while one is in flight with other links runs again after it */
{
  const h = harness({ bots: [mine] });
  let release = () => undefined as void;
  h.env.hold = new Promise<void>((r) => (release = r));
  const first = h.sync.poll();
  await settle();
  assert.deepEqual(h.calls.poll, [{}]);
  h.env.hold = null;
  await h.sync.shareWithCrew("b1"); // its poll must not just join the one in flight
  release();
  await first;
  await settle();
  assert.deepEqual(h.calls.poll.at(-1), { b1: UUID });
}

/* ---------------- a path stuck after a restart: the skip asks for a read from the start, and the crewmate's value lands */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  h.env.feeds.push({ version: 5, agents: [row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "Mine, offline" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  h.env.editFails = new Error("offline");
  await h.sync.flush("b1");
  // Ann's newer value arrives while ours is unsent: held back
  const anns = row(UUID, setupOf("Brody", "Ann's text"), { instructions: { v: 7, at: "2026-12-12T11:00:00Z", by_name: "Ann" } });
  h.env.feeds.push({ version: 8, agents: [anns] });
  await h.sync.poll();
  assert.equal(h.st.bots[0]!.instructions, "Mine, offline");
  h.restart(); // the held row is gone; the cursor is past it
  h.env.editFails = null;
  h.env.editResult = () => ({ version: 8, skipped: ["instructions"] });
  h.env.feeds.push({ version: 8, agents: [] });
  h.env.resyncFeed = { version: 8, agents: [anns] };
  await h.sync.poll();
  assert.deepEqual(h.calls.pollOpts.at(-1), { resync: true });
  assert.equal(h.st.bots[0]!.instructions, "Ann's text");
  assert.equal(h.st.bots[0]!.crewAgent!.dirty, undefined);
  // once only
  await h.sync.poll();
  assert.notDeepEqual(h.calls.pollOpts.at(-1), { resync: true });
}

/* ---------------- an edit the crew's rules refuse: dropped, one toast, one read, the crew's value lands */
{
  const h = harness({ bots: [mine] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  const ann = row(UUID, setupOf("Brody", "Ann's text"), { instructions: { v: 6, at: "2026-12-12T11:00:00Z", by_name: "Ann" } });
  h.env.feeds.push({ version: 5, agents: [row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } })] });
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after = { ...before, instructions: "My change" };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  assert.deepEqual(h.st.bots[0]!.crewAgent!.dirty, ["instructions"]);
  const msg = "Only whoever shared this agent, or the captain, can change it.";
  h.env.editFails = new Error(`Error invoking remote method 'crewAgents:edit': Error: ${msg}`);
  h.toasts.length = 0;
  const polls = h.calls.poll.length;
  h.env.resyncFeed = { version: 8, agents: [ann] };
  await h.sync.flush("b1");
  await settle();
  assert.equal(h.st.bots[0]!.crewAgent!.dirty, undefined);
  assert.deepEqual(h.toasts, [msg]);
  assert.equal(h.calls.poll.length, polls + 1);
  assert.deepEqual(h.calls.pollOpts.at(-1), { resync: true });
  assert.equal(h.st.bots[0]!.instructions, "Ann's text");
  // nothing left to retry, and no second resync
  const sends = h.calls.edit.length;
  await h.sync.poll();
  assert.equal(h.calls.edit.length, sends);
  assert.notDeepEqual(h.calls.pollOpts.at(-1), { resync: true });
  assert.deepEqual(h.toasts, [msg]);
  // the plan is read again at once, so the locks show after the first refusal
  assert.equal(h.calls.refreshPlan, 1);
}

/* ---------------- a refused edit that adds new shared paths: the crew doesn't hold them, so the next read strips them */
{
  const h = harness({ bots: [mine], skills: [sumSkill] });
  await h.sync.shareWithCrew("b1");
  await h.sync.poll();
  const crew = row(UUID, setupOf("Brody", "Be brief."), { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" } });
  h.env.feeds.push({ version: 5, agents: [crew] });
  await h.sync.poll();
  const before = h.st.bots[0]!;
  const after: Bot = { ...before, skills: ["s1"], commands: [{ name: "recap", prompt: "Recap the thread." }], disabledTools: ["web_search"], learning: true };
  h.st.bots = [after];
  h.sync.noteBotEdit("b1", before, after);
  const added = h.st.bots[0]!.crewAgent!.dirty!;
  assert.ok(added.some((p) => p.startsWith("skills.")));
  assert.ok(added.some((p) => p.startsWith("commands.")));
  assert.ok(added.includes("learning"));
  for (const p of added) assert.equal(p in h.st.bots[0]!.crewAgent!.seen, false, `${p} is new`);
  const msg = "Only whoever shared this agent, or the captain, can change it.";
  h.env.editFails = new Error(msg);
  h.env.resyncFeed = { version: 8, agents: [crew] };
  h.toasts.length = 0;
  await h.sync.flush("b1");
  await settle();
  const bot = h.st.bots[0]!;
  assert.deepEqual(h.toasts, [msg]);
  assert.deepEqual(h.calls.pollOpts.at(-1), { resync: true });
  assert.equal(h.calls.refreshPlan, 1);
  assert.deepEqual(bot.skills, [], "the refused skill leaves the agent");
  assert.equal(bot.commands, undefined, "the refused /command is removed");
  assert.equal(bot.learning, undefined, "the refused switch is unset again");
  assert.equal(bot.crewAgent!.dirty, undefined);
  assert.deepEqual(bot.crewAgent!.skillItems, {});
  assert.deepEqual(bot.crewAgent!.commandItems, {});
  assert.ok(h.st.skills.some((s) => s.id === "s1"), "the skill itself stays in the library");
  // the paths the crew holds are untouched
  assert.equal(bot.name, "Brody");
  assert.equal(bot.instructions, "Be brief.");
  // stays stripped, nothing resent
  h.env.editFails = null;
  const sends = h.calls.edit.length;
  h.env.feeds.push({ version: 9, agents: [crew] });
  await h.sync.poll();
  assert.equal(h.calls.edit.length, sends);
  assert.deepEqual(h.st.bots[0]!.skills, []);
  assert.equal(h.st.bots[0]!.commands, undefined);

  // an allowed crewmate's added paths are kept, and their removal still goes through
  const ok = harness({ bots: [mine], skills: [sumSkill] });
  await ok.sync.shareWithCrew("b1");
  await ok.sync.poll();
  const b0 = ok.st.bots[0]!;
  const b1: Bot = { ...b0, commands: [{ name: "recap", prompt: "Recap the thread." }] };
  ok.st.bots = [b1];
  ok.sync.noteBotEdit("b1", b0, b1);
  await ok.sync.flush("b1");
  const path = Object.keys(ok.calls.edit.at(-1)!.patch).find((p) => p.startsWith("commands."))!;
  assert.ok(path);
  assert.equal(ok.st.bots[0]!.crewAgent!.seen[path], 9);
  assert.deepEqual(ok.st.bots[0]!.commands, [{ name: "recap", prompt: "Recap the thread." }]);
  const b2: Bot = { ...ok.st.bots[0]!, commands: undefined };
  delete b2.commands;
  ok.st.bots = [b2];
  ok.sync.noteBotEdit("b1", { ...b1, crewAgent: b2.crewAgent }, b2);
  await ok.sync.flush("b1");
  assert.equal(ok.calls.edit.at(-1)!.patch[path], null, "the removal is sent");
  assert.equal(ok.calls.refreshPlan, 0);
}

console.log("crewAgents.check: ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
