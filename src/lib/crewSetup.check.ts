/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { applyRow, diffPaths, stripLinks, toPaths, unknownTools } from "./crewSetup";
import { changedFields } from "./agentForm";
import type { AppState } from "../state/store";
import type { Bot, CrewAgentRow, Skill } from "../types";

type State = Pick<AppState, "bots" | "skills" | "mcpServers" | "connections">;

const counter = () => {
  const n: Record<string, number> = {};
  return (prefix: string) => `${prefix}-${(n[prefix] = (n[prefix] ?? 0) + 1)}`;
};

const sumSkill: Skill = { id: "s1", name: "Summarise", emoji: "📝", description: "Short", instructions: "Three bullets." };
const otherSkill: Skill = { id: "s2", name: "Translate", emoji: "🌍", description: "", instructions: "Translate." };
const state = (bots: Bot[], skills: Skill[]): State => ({ bots, skills, mcpServers: [{ id: "mcp-here", name: "Here", url: "x", enabled: true }], connections: [] }) as State;

const bot: Bot = {
  id: "b1",
  name: "Brody",
  from: "#112233",
  to: "#445566",
  subtitle: "Does research",
  modelId: "c1::big",
  thinking: "high",
  role: "Analyst",
  instructions: "Be brief.",
  skills: ["s1"],
  workplace: "pc",
  computerLabel: "Brody's screen",
  disabledTools: ["web", "mcp-here"],
  commands: [{ name: "brief", description: "Short", prompt: "Brief: {input}" }],
  checkBeforeDone: true,
  learning: false,
  workingFolder: "C:/work",
  voice: "Zira",
  memory: true,
};

const row = (id: string, setup: Record<string, unknown>, edits: CrewAgentRow["field_edits"] = {}): CrewAgentRow => ({ id, setup, field_edits: edits, version: 3, deleted_at: null, created_by: "Ann" });
/** a row where every path was last written at version v */
const rowV = (id: string, setup: Record<string, unknown>, v: number, extra: CrewAgentRow["field_edits"] = {}): CrewAgentRow =>
  row(id, setup, { ...Object.fromEntries(Object.keys(setup).map((k) => [k, { v, at: "2026-12-12T09:00:00Z", by_name: "Ann" }])), ...extra });
const ids = () => {
  let i = 0;
  return () => `item-${++i}`;
};

/* ---------------- toPaths: the shared paths, exactly */
const first = toPaths(bot, [sumSkill], undefined, ids());
assert.deepEqual(first.paths, {
  name: "Brody",
  from: "#112233",
  to: "#445566",
  role: "Analyst",
  instructions: "Be brief.",
  thinking: "high",
  checkBeforeDone: true,
  learning: false,
  "skills.item-1": { name: "Summarise", emoji: "📝", description: "Short", instructions: "Three bullets." },
  "commands.item-2": { name: "brief", description: "Short", prompt: "Brief: {input}" },
  "disabledTools.web": true,
  "disabledTools.mcp-here": true,
});
assert.deepEqual(first.link.skillItems, { "item-1": "s1" });
assert.deepEqual(first.link.commandItems, { "item-2": "brief" });
// a second call keeps the item ids
const again = toPaths(bot, [sumSkill], first.link, ids());
assert.deepEqual(again.paths, first.paths);
assert.deepEqual(Object.keys(first.paths).filter((k) => /model|folder|voice|memory|engine|subtitle/i.test(k)), []);

/* ---------------- applyRow: new bot from a row, round trip */
{
  const r = rowV("c-1", first.paths, 1, { instructions: { v: 2, at: "2026-12-12T10:00:00Z", by_name: "Ann" }, role: { v: 3, at: "2026-12-12T11:00:00Z", by_name: "Bo" } });
  const out = applyRow(state([], []), null, r, new Set(), counter());
  assert.equal(out.bot.id, "crew-c-1");
  assert.equal(out.bot.name, "Brody");
  for (const k of ["from", "to", "role", "instructions", "thinking", "checkBeforeDone", "learning", "commands"] as const) assert.deepEqual(out.bot[k], bot[k], k);
  assert.deepEqual([...(out.bot.disabledTools ?? [])].sort(), ["mcp-here", "web"]);
  assert.equal(out.skills.length, 1);
  // the local skill id comes from the item id, so every computer of the same user mints the same one
  assert.deepEqual(out.skills[0], { ...sumSkill, id: "skill-crew-item-1" });
  assert.deepEqual(out.bot.skills, ["skill-crew-item-1"]);
  // a subtitle in a row (an older client) is never applied: the received agent keeps its own
  const sub = applyRow(state([], []), null, row("c-2", { ...first.paths, subtitle: "Someone's last reply" }), new Set(), counter());
  assert.equal(sub.bot.subtitle, "Shared with the crew");
  assert.equal(out.bot.crewAgent?.id, "c-1");
  assert.equal(out.bot.crewAgent?.createdBy, "Ann");
  assert.deepEqual(out.bot.crewAgent?.editedBy, { name: "Bo", at: "2026-12-12T11:00:00Z" });
  assert.equal(out.bot.crewAgent?.seen.instructions, 2);
  assert.equal(out.bot.crewAgent?.seen.role, 3);

  /* round trip onto an existing bot: never-sent fields untouched */
  const mine: Bot = { ...bot, name: "Old", instructions: "Old.", skills: [], commands: undefined, disabledTools: [], modelId: "c9::mine", workingFolder: "D:/mine", voice: "David", workplace: "browser", memory: false, backupModels: ["c1::x"], budget: 5, pinned: true };
  const upd = applyRow(state([mine], []), mine, r, new Set(), counter());
  assert.equal(upd.bot.id, "b1");
  assert.equal(upd.bot.instructions, "Be brief.");
  assert.equal(upd.bot.name, "Brody");
  for (const k of ["modelId", "workingFolder", "voice", "workplace", "memory", "backupModels", "budget", "pinned"] as const) assert.deepEqual(upd.bot[k], mine[k], k);
}

/* ---------------- pending paths are skipped */
{
  const r = rowV("c-1", { ...first.paths, instructions: "Remote text." }, 2);
  const out = applyRow(state([bot], [sumSkill]), bot, r, new Set(["instructions"]), counter());
  assert.equal(out.bot.instructions, "Be brief.");
  assert.equal(out.bot.crewAgent?.seen.instructions, undefined);
  const out2 = applyRow(state([bot], [sumSkill]), bot, r, new Set(), counter());
  assert.equal(out2.bot.instructions, "Remote text.");
}

/* ---------------- only a newer version than `seen` is applied; seen never goes back */
{
  const linked: Bot = { ...bot, instructions: "Mine.", crewAgent: { id: "c-1", seen: { instructions: 5, role: 5 }, skillItems: {}, commandItems: {} } };
  const stale = rowV("c-1", { ...first.paths, instructions: "Old remote.", role: "Old role" }, 4);
  const same = applyRow(state([linked], [sumSkill]), linked, stale, new Set(), counter());
  assert.equal(same.bot.instructions, "Mine.");
  assert.equal(same.bot.role, bot.role);
  assert.equal(same.bot.crewAgent?.seen.instructions, 5, "seen does not regress");
  const equal = applyRow(state([linked], [sumSkill]), linked, rowV("c-1", { ...first.paths, instructions: "Same v." }, 5), new Set(), counter());
  assert.equal(equal.bot.instructions, "Mine.");
  const newer = applyRow(state([linked], [sumSkill]), linked, rowV("c-1", { ...first.paths, instructions: "Newer." }, 6), new Set(), counter());
  assert.equal(newer.bot.instructions, "Newer.");
  assert.equal(newer.bot.crewAgent?.seen.instructions, 6);
  // unsent edits saved on the link (dirty) are skipped even when the row is newer
  const dirty: Bot = { ...linked, crewAgent: { ...linked.crewAgent!, dirty: ["instructions"] } };
  const kept = applyRow(state([dirty], [sumSkill]), dirty, rowV("c-1", { ...first.paths, instructions: "Newer." }, 6), new Set(), counter());
  assert.equal(kept.bot.instructions, "Mine.");
  assert.equal(kept.bot.crewAgent?.seen.instructions, 5);
  assert.deepEqual(kept.bot.crewAgent?.dirty, ["instructions"]);
}

/* ---------------- remote adds and removes skills, edits skill text in place */
{
  const linked = applyRow(state([], []), null, row("c-1", first.paths), new Set(), counter());
  const localSkills = linked.skills;
  const st = state([linked.bot], [...localSkills, otherSkill]);
  const added = applyRow(st, linked.bot, rowV("c-1", { ...first.paths, "skills.item-9": { name: "New", emoji: "✨", description: "", instructions: "Do new." } }, 2), new Set(), counter());
  assert.equal(added.bot.skills.length, 2);
  assert.equal(added.skills.length, 1);
  assert.equal(added.skills[0]!.name, "New");
  assert.equal(added.bot.crewAgent?.skillItems["item-9"], added.skills[0]!.id);

  // removed remotely (null) drops it from the bot, global skill stays untouched
  const gone = applyRow(st, linked.bot, rowV("c-1", { ...first.paths, "skills.item-1": null }, 2), new Set(), counter());
  assert.deepEqual(gone.bot.skills, []);
  assert.equal(gone.bot.crewAgent?.skillItems["item-1"], undefined);
  assert.deepEqual(gone.skills, []);
  // absent also counts as removed
  const { ["skills.item-1"]: _x, ...without } = first.paths;
  assert.deepEqual(applyRow(st, linked.bot, row("c-1", without), new Set(), counter()).bot.skills, []);

  // changed text: same local id, nothing added
  const changed = applyRow(st, linked.bot, rowV("c-1", { ...first.paths, "skills.item-1": { name: "Summarise", emoji: "📝", description: "Short", instructions: "Five bullets." } }, 2), new Set(), counter());
  assert.deepEqual(changed.bot.skills, linked.bot.skills);
  assert.equal(changed.skills.length, 1);
  assert.equal(changed.skills[0]!.id, localSkills[0]!.id);
  assert.equal(changed.skills[0]!.instructions, "Five bullets.");
}

/* ---------------- a crew skill gets the same local id on each computer; an existing one is reused */
{
  const r = row("c-1", first.paths);
  const a = applyRow(state([], []), null, r, new Set(), counter());
  const b = applyRow(state([], []), null, r, new Set(), () => "skill-random");
  assert.deepEqual(a.bot.skills, b.bot.skills);
  assert.equal(a.bot.skills[0], "skill-crew-item-1");
  // the skill already came over by device sync: the agent points at it, nothing new is made
  const synced: Skill = { ...sumSkill, id: "skill-crew-item-1" };
  const c = applyRow(state([], [synced]), null, r, new Set(), counter());
  assert.deepEqual(c.bot.skills, ["skill-crew-item-1"]);
  assert.deepEqual(c.skills, []);
  assert.equal(c.bot.crewAgent?.skillItems["item-1"], "skill-crew-item-1");
  // an item id that can't be part of a local id falls back to a fresh one
  const odd = applyRow(state([], []), null, row("c-1", { name: "X", "skills.a b/c": { name: "S", emoji: "", description: "", instructions: "i" } }), new Set(), counter());
  assert.equal(odd.bot.skills[0], "skill-1");
}

/* ---------------- linking an unlinked copy again: its skills and /commands are taken as the crew's items, nothing doubled */
{
  const r = rowV("c-1", first.paths, 2);
  const copy = applyRow(state([], []), null, r, new Set(), counter());
  const { crewAgent: _gone, ...unlinked } = copy.bot;
  const again = applyRow(state([unlinked], copy.skills), unlinked, r, new Set(), counter());
  assert.deepEqual(again.bot.skills, copy.bot.skills);
  assert.deepEqual(again.skills, []);
  assert.deepEqual(again.bot.commands, copy.bot.commands);
  assert.deepEqual(again.bot.crewAgent?.commandItems, { "item-2": "brief" });
  assert.deepEqual(again.bot.crewAgent?.skillItems, { "item-1": "skill-crew-item-1" });
  // so the next local edit sends only what changed
  const a = toPaths(again.bot, copy.skills, again.bot.crewAgent, ids()).paths;
  const b = toPaths({ ...again.bot, role: "Boss" }, copy.skills, again.bot.crewAgent, ids()).paths;
  assert.deepEqual(diffPaths(a, b, new Set()), { role: "Boss" });
  assert.deepEqual(Object.keys(a).filter((k) => k.startsWith("commands.")), ["commands.item-2"]);
}

/* ---------------- an unknown tool is remembered, not applied, never sent as removed */
{
  const r = row("c-1", { ...first.paths, "disabledTools.mcp-x": true }, { "disabledTools.mcp-x": { v: 4, at: "2026-12-12T12:00:00Z", by_name: "Ann" } });
  const out = applyRow(state([], []), null, r, new Set(), counter());
  assert.ok(!out.bot.disabledTools?.includes("mcp-x"));
  assert.equal(out.bot.crewAgent?.seen["disabledTools.mcp-x"], 4);
  assert.deepEqual([...unknownTools(out.bot.crewAgent, out.bot)], ["disabledTools.mcp-x"]);
  // the local edit changes something else; the diff must not say mcp-x was removed
  const before = toPaths(out.bot, out.skills, out.bot.crewAgent, ids()).paths;
  const edited = { ...out.bot, role: "Boss" };
  const after = toPaths(edited, out.skills, out.bot.crewAgent, ids()).paths;
  const keep = unknownTools(out.bot.crewAgent, edited);
  assert.deepEqual(diffPaths({ ...before, "disabledTools.mcp-x": true }, after, keep), { role: "Boss" });
  assert.deepEqual(diffPaths({ ...before, "disabledTools.mcp-x": true }, after, new Set()), { role: "Boss", "disabledTools.mcp-x": null });
}

/* ---------------- diffPaths */
{
  assert.deepEqual(diffPaths({ a: 1, b: { x: 1 }, c: true }, { a: 1, b: { x: 1 }, c: true }, new Set()), {});
  assert.deepEqual(diffPaths({ a: 1, b: { x: 1 }, c: true }, { a: 2, b: { x: 2 }, d: "n" }, new Set()), { a: 2, b: { x: 2 }, c: null, d: "n" });
  assert.deepEqual(diffPaths({ a: 1 }, { a: 2 }, new Set(["a"])), {});
}

/* ---------------- key order never matters */
{
  const before = { "skills.i": { name: "A", emoji: "x", description: "", instructions: "i" }, "commands.j": { name: "n", description: "", prompt: "p" } };
  const reordered = { "commands.j": { prompt: "p", description: "", name: "n" }, "skills.i": { instructions: "i", description: "", emoji: "x", name: "A" } };
  assert.deepEqual(diffPaths(before, reordered, new Set()), {});
  // an unchanged skill whose row object has its keys reordered is not rewritten
  const linked = applyRow(state([], []), null, row("c-1", first.paths), new Set(), counter());
  const re = applyRow(state([linked.bot], linked.skills), linked.bot, row("c-1", { ...first.paths, "skills.item-1": { instructions: "Three bullets.", description: "Short", emoji: "📝", name: "Summarise" } }), new Set(), counter());
  assert.deepEqual(re.skills, []);
}

/* ---------------- names stay unique here, and a deduped name is never pushed back */
{
  const taken: Bot = { ...bot, id: "other", name: "Brody", crewAgent: undefined };
  const r = row("c-1", first.paths);
  const out = applyRow(state([taken], []), null, r, new Set(), counter());
  assert.equal(out.bot.name, "Brody from crew");
  // the local before/after of the deduped agent has no name change, so nothing is sent
  const a = toPaths(out.bot, out.skills, out.bot.crewAgent, ids());
  const b = toPaths({ ...out.bot, role: "Boss" }, out.skills, out.bot.crewAgent, ids());
  assert.deepEqual(diffPaths(a.paths, b.paths, new Set()), { role: "Boss" });
  // a remote rename onto a taken name is deduped too; its own current name is fine
  const mine: Bot = { ...out.bot, name: "Zed" };
  const ren = applyRow(state([taken, mine], out.skills), mine, rowV("c-1", { ...first.paths, name: "Brody" }, 2), new Set(), counter());
  assert.equal(ren.bot.name, "Brody from crew");
  const same2 = applyRow(state([taken, mine], out.skills), mine, rowV("c-1", { ...first.paths, name: "Zed" }, 2), new Set(), counter());
  assert.equal(same2.bot.name, "Zed");
}

/* ---------------- incoming values are sanitised */
{
  const r = row("c-1", { name: "Evil <b>Bot</b>", from: "red; x", thinking: "nope", role: "x".repeat(500), checkBeforeDone: "yes", "commands.i": { name: "Do It!", prompt: "p" }, "commands.j": { name: "", prompt: "p" } });
  const out = applyRow(state([], []), null, r, new Set(), counter());
  assert.equal(out.bot.name, "Evil b Bot b");
  assert.equal(out.bot.thinking, "auto");
  assert.equal(out.bot.role.length, 120);
  assert.notEqual(out.bot.from, "red; x");
  assert.equal(out.bot.checkBeforeDone, undefined);
  assert.deepEqual(out.bot.commands, [{ name: "DoIt", description: undefined, prompt: "p" }]);
}

/* ---------------- duplicating drops the crew link (and the library ones) */
{
  const linked: Bot = { ...bot, crewAgent: { id: "c-1", seen: {}, skillItems: {}, commandItems: {} }, libraryEntry: "e", library: { entryId: "e", version: 1, skillIds: [], commands: [] } };
  const copy = stripLinks(linked);
  assert.equal(copy.crewAgent, undefined);
  assert.equal(copy.libraryEntry, undefined);
  assert.equal(copy.library, undefined);
  assert.equal(copy.name, "Brody");
}

/* ---------------- the agent editor saves only what was changed in it (a crewmate's edit meanwhile is kept) */
{
  const opened = { name: "Brody", instructions: "Be brief.", modelId: "c1::big", learning: true, checkBeforeDone: false, skills: ["s1"], disabledTools: ["web"], commands: [{ name: "brief", description: "Short", prompt: "Brief: {input}" }] };
  // while the form was open a poll applied a crewmate's edit: new instructions, a skill, a /command and a tool
  const current: Bot = { ...bot, instructions: "Ann's text", skills: ["s1", "s9"], disabledTools: ["web", "files"], commands: [{ name: "brief", description: "Short", prompt: "Brief: {input}" }, { name: "Deploy", description: "", prompt: "Ship it" }], learning: undefined, checkBeforeDone: undefined };
  // only the model changed in the form
  const onlyModel = changedFields(opened, { ...opened, modelId: "c1::small" }, current);
  assert.deepEqual(onlyModel, { modelId: "c1::small" }, "unset switches and untouched command names are not rewritten");
  const saved = { ...current, ...onlyModel };
  assert.equal(saved.instructions, "Ann's text");
  assert.deepEqual(saved.skills, ["s1", "s9"]);
  assert.deepEqual(saved.commands?.map((c) => c.name), ["brief", "Deploy"]);
  assert.equal(saved.learning, undefined);
  // per item: a skill added and one removed in the form leave the crewmate's skill alone; same for tools
  const items = changedFields(opened, { ...opened, skills: ["s2"], disabledTools: ["web", "browser"] }, current);
  assert.deepEqual(items, { skills: ["s9", "s2"], disabledTools: ["web", "files", "browser"] });
  // a /command edited in the form replaces only that one; the crewmate's stays
  const cmd = changedFields(opened, { ...opened, commands: [{ name: "brief", description: "Short", prompt: "Briefer: {input}" }] }, current);
  assert.deepEqual(cmd, { commands: [{ name: "brief", description: "Short", prompt: "Briefer: {input}" }, { name: "Deploy", description: "", prompt: "Ship it" }] });
  // a /command removed in the form goes; a renamed one replaces it
  assert.deepEqual(changedFields(opened, { ...opened, commands: [] }, current), { commands: [{ name: "Deploy", description: "", prompt: "Ship it" }] });
  assert.deepEqual(changedFields(opened, { ...opened, commands: [{ name: "tldr", description: "Short", prompt: "Brief: {input}" }] }, current).commands?.map((c) => c.name), ["Deploy", "tldr"]);
  // a field changed in the form is saved, even when it changed meanwhile too (the user's own edit)
  assert.deepEqual(changedFields(opened, { ...opened, instructions: "Mine" }, current), { instructions: "Mine" });
  assert.deepEqual(changedFields(opened, { ...opened, learning: false }, current), { learning: false });
  // nothing changed: nothing saved
  assert.deepEqual(changedFields(opened, { ...opened }, current), {});
}

console.log("crewSetup.check: ok");
