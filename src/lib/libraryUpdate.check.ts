/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { planImport, planUpdate } from "./agentImport";
import { libraryStatus, updatesAvailable } from "./library";
import type { LibraryEntry } from "../host/library";
import type { AppState } from "../state/store";
import type { Bot, ProviderConnection, Skill } from "../types";

type State = Pick<AppState, "bots" | "skills" | "connections" | "prefs" | "mcpServers">;

const ids = () => {
  const n: Record<string, number> = {};
  return (prefix: string) => `${prefix}-${(n[prefix] = (n[prefix] ?? 0) + 1)}`;
};

const summarise: Skill = { id: "s-ws", name: "Summarise", emoji: "📝", description: "Short summaries", instructions: "Summarise in three bullets." };
const libOld: Skill = { id: "s-lib", name: "Old library skill", emoji: "✨", description: "", instructions: "Old." };
const mine: Skill = { id: "s-mine", name: "My skill", emoji: "🐱", description: "", instructions: "Mine." };

const state = (bots: Bot[] = []): State =>
  ({
    bots,
    skills: [summarise, libOld, mine],
    connections: [{ id: "c1", enabled: true } as ProviderConnection],
    prefs: { defaultModel: "c1::default" } as AppState["prefs"],
    mcpServers: [],
  }) as State;

/* ---------------- planImport: output pinned to literal values */
{
  const raw = {
    format: "clowder-agent",
    version: 1,
    from: { name: "Anil Barry", email: "a@x.com" },
    agent: {
      id: "old-bot",
      name: "Brody",
      from: "#112233",
      to: "#445566",
      subtitle: "ignored",
      modelId: "c1::m1",
      backupModels: ["c1::m2", "gone::m3"],
      thinking: "high",
      role: "Researcher",
      instructions: "Be brief.",
      skills: ["p-sum", "p-new"],
      workplace: "pc",
      computerLabel: "x",
      disabledTools: ["web", "mcp-unknown"],
      memory: false,
      memoryUpkeep: true,
      checkBeforeDone: true,
      learning: false,
      voice: "Samantha",
      speakReplies: true,
      engine: { kind: "acp", preset: "codex" },
      commands: [{ name: "brief!", description: "Brief me", prompt: "Brief {input}" }, { name: "", prompt: "x" }],
      mainThreadId: "old-t",
    },
    skills: [
      { id: "p-sum", name: "Summarise", emoji: "📝", description: "Short summaries", instructions: "Summarise in three bullets." },
      { id: "p-new", name: "Fresh", emoji: "", description: "d", instructions: "Fresh." },
    ],
    teammates: {},
    threads: [{ id: "old-t", title: "Main", at: 5, status: "finished", messages: [] }],
  };
  const plan = planImport(state([{ name: "Other" } as Bot]), raw, ids());
  assert.deepEqual(plan.bot, {
    id: "bot-1",
    name: "Brody",
    from: "#112233",
    to: "#445566",
    subtitle: "Shared by Anil Barry",
    unread: true,
    modelId: "c1::m1",
    thinking: "high",
    role: "Researcher",
    instructions: "Be brief.",
    skills: ["s-ws", "skill-1"],
    workplace: "pc",
    computerLabel: "Brody's screen",
    disabledTools: ["web"],
    engine: { kind: "acp", preset: "codex", command: "npx -y @agentclientprotocol/codex-acp" },
    memory: false,
    memoryUpkeep: true,
    backupModels: ["c1::m2"],
    checkBeforeDone: true,
    commands: [{ name: "brief", description: "Brief me", prompt: "Brief {input}" }],
    learning: false,
    mainThreadId: "t-1",
  });
  assert.deepEqual(plan.newSkills, [{ id: "skill-1", name: "Fresh", emoji: "✨", description: "d", instructions: "Fresh." }]);
  assert.deepEqual(plan.notes, []);
  assert.deepEqual(plan.threads.map((t) => [t.id, t.botId, t.title]), [["t-1", "bot-1", "Main"]]);
  assert.deepEqual(plan.skillIds, ["s-ws", "skill-1"]);
  assert.deepEqual(plan.commandNames, ["brief"]);

  // unknown model and engine, name taken, long instructions: same notes in the same order
  const plan2 = planImport(
    state([{ name: "Brody" } as Bot]),
    { ...raw, agent: { ...raw.agent, modelId: "gone::m", engine: { kind: "acp", preset: "evil" }, instructions: "x".repeat(50_001) } },
    ids(),
  );
  assert.equal(plan2.bot.modelId, "c1::default");
  assert.equal(plan2.bot.engine, undefined);
  assert.equal(plan2.bot.name, "Brody from Anil");
  assert.equal(plan2.bot.instructions.length, 50_000);
  assert.deepEqual(plan2.notes, [
    "It used a model you don't have connected, so it uses your default model. Pick another in its profile.",
    "It ran on an external agent this Clowder doesn't know, so it answers with a model instead.",
    "You already had an agent with its name, so this one is called Brody from Anil.",
    "Its instructions were cut to 50,000 characters.",
  ]);
}

/* ---------------- planUpdate: setup replaced, the crewmate's work kept */
{
  const bot: Bot = {
    id: "b1",
    name: "My Brody",
    from: "#000000",
    to: "#111111",
    subtitle: "old subtitle",
    modelId: "c1::mine",
    backupModels: ["c1::backup"],
    thinking: "low",
    role: "Old role",
    instructions: "Old instructions.",
    skills: ["s-lib", "s-mine"],
    workplace: "browser",
    computerLabel: "My screen",
    workingFolder: "D:/work",
    budget: 12,
    pinned: true,
    mainThreadId: "t-main",
    engine: { kind: "acp", preset: "codex", command: "npx -y @agentclientprotocol/codex-acp" },
    commands: [
      { name: "brief", prompt: "Old brief {input}" },
      { name: "mine", prompt: "My own {input}" },
    ],
    library: { entryId: "e1", version: 1, skillIds: ["s-lib"], commands: ["brief"] },
  };
  const snapshot = {
    format: "clowder-agent",
    version: 1,
    from: { name: "Anil", email: "a@x.com" },
    agent: {
      id: "pub-bot",
      name: "Brody v2",
      from: "#abcdef",
      to: "#fedcba",
      subtitle: "Research, faster",
      modelId: "other::model",
      backupModels: ["other::b"],
      thinking: "max",
      role: "New role",
      instructions: "New instructions.",
      skills: ["p-sum"],
      workplace: "cloud",
      computerLabel: "theirs",
      disabledTools: ["files"],
      memory: true,
      learning: true,
      voice: "Daniel",
      speakReplies: true,
      engine: { kind: "acp", preset: "unknown-cli" },
      commands: [{ name: "brief2", prompt: "Brief v2 {input}" }],
    },
    skills: [{ id: "p-sum", name: "Summarise", emoji: "📝", description: "Short summaries", instructions: "Summarise in three bullets." }],
    teammates: {},
    learned: { lessons: 3, playbooks: 1 },
  };
  const { bot: next, newSkills, notes } = planUpdate(state([bot]), bot, snapshot, "e1", 2, ids());

  // replaced
  assert.equal(next.instructions, "New instructions.");
  assert.equal(next.role, "New role");
  assert.equal(next.thinking, "max");
  assert.deepEqual(next.disabledTools, ["files"]);
  assert.equal(next.from, "#abcdef");
  assert.equal(next.to, "#fedcba");
  assert.equal(next.subtitle, "Research, faster");
  assert.equal(next.memory, true);
  assert.equal(next.learning, true);
  assert.equal(next.voice, "Daniel");
  assert.equal(next.speakReplies, true);
  // kept
  assert.equal(next.id, "b1");
  assert.equal(next.name, "My Brody");
  assert.equal(next.modelId, "c1::mine");
  assert.deepEqual(next.backupModels, ["c1::backup"]);
  assert.equal(next.workingFolder, "D:/work");
  assert.equal(next.budget, 12);
  assert.equal(next.workplace, "browser");
  assert.equal(next.computerLabel, "My screen");
  assert.equal(next.pinned, true);
  assert.equal(next.mainThreadId, "t-main");
  // merged
  assert.deepEqual(next.skills, ["s-mine", "s-ws"]);
  assert.deepEqual(newSkills, []);
  assert.deepEqual(
    next.commands?.map((c) => c.name),
    ["mine", "brief2"],
  );
  assert.equal(next.commands?.[0].prompt, "My own {input}");
  // unknown engine: answers with the crewmate's own model
  assert.equal(next.engine, undefined);
  assert.ok("engine" in next === false);
  assert.ok(notes.some((n) => /your own model/.test(n)), notes.join(" | "));
  assert.deepEqual(next.library, { entryId: "e1", version: 2, skillIds: ["s-ws"], commands: ["brief2"] });
  // the input agent isn't changed
  assert.deepEqual(bot.skills, ["s-lib", "s-mine"]);
  assert.equal(bot.library?.version, 1);

  // an edited library skill becomes a new skill; the crewmate's own same-named command wins
  const snap2 = {
    ...snapshot,
    agent: { ...snapshot.agent, skills: ["p-sum"], engine: { kind: "acp", preset: "claude-code" }, commands: [{ name: "mine", prompt: "Theirs" }] },
    skills: [{ ...snapshot.skills[0], instructions: "Summarise in five bullets." }],
  };
  const u2 = planUpdate(state([next]), next, snap2, "e1", 3, ids());
  assert.deepEqual(u2.newSkills.map((s) => [s.id, s.instructions]), [["skill-1", "Summarise in five bullets."]]);
  assert.deepEqual(u2.bot.skills, ["s-mine", "skill-1"]);
  assert.deepEqual(
    u2.bot.commands?.map((c) => [c.name, c.prompt]),
    [["mine", "My own {input}"]],
  );
  assert.deepEqual(u2.bot.library, { entryId: "e1", version: 3, skillIds: ["skill-1"], commands: [] });
  assert.deepEqual(u2.bot.engine, { kind: "acp", preset: "claude-code", command: "npx -y @agentclientprotocol/claude-agent-acp" });

  // command names ignore case: a library /Brief the editor saved as /brief is still the library's,
  // and the crewmate's own /mine clashes with the library's /MINE
  const cased: Bot = {
    ...bot,
    commands: [
      { name: "brief", prompt: "Edited brief {input}" },
      { name: "mine", prompt: "My own {input}" },
    ],
    library: { entryId: "e1", version: 1, skillIds: [], commands: ["Brief"] },
  };
  const snap3 = { ...snapshot, agent: { ...snapshot.agent, commands: [{ name: "Brief", prompt: "Brief v2 {input}" }, { name: "MINE", prompt: "Theirs" }] } };
  const u3 = planUpdate(state([cased]), cased, snap3, "e1", 2, ids());
  assert.deepEqual(
    u3.bot.commands?.map((c) => [c.name, c.prompt]),
    [
      ["mine", "My own {input}"],
      ["Brief", "Brief v2 {input}"],
    ],
  );
  assert.deepEqual(u3.bot.library?.commands, ["Brief"]);
  assert.ok(u3.notes.some((n) => /your own \/MINE/.test(n)), u3.notes.join(" | "));

  // not a Clowder agent: refused
  assert.throws(() => planUpdate(state([bot]), bot, { format: "nope" }, "e1", 2, ids()), /isn't a Clowder agent/);
}

/* ---------------- libraryStatus / updatesAvailable */
{
  const entry = (id: string, version: number) => ({ id, version, agent_name: "Brody" }) as LibraryEntry;
  const copy = (id: string, entryId: string, version: number) => ({ id, name: id, skills: [], library: { entryId, version, skillIds: [], commands: [] } }) as unknown as Bot;
  const own = { id: "pub", name: "Pub", skills: [], libraryEntry: "e1" } as unknown as Bot;
  const plain = { id: "plain", name: "Plain", skills: [] } as unknown as Bot;

  // the publisher's own agent wins over any copy
  assert.deepEqual(libraryStatus(entry("e1", 3), [copy("c1", "e1", 1), own]), { kind: "mine", botId: "pub" });
  assert.deepEqual(libraryStatus(entry("e2", 3), [copy("c2", "e2", 2), plain]), { kind: "update", botId: "c2" });
  assert.deepEqual(libraryStatus(entry("e2", 2), [copy("c2", "e2", 2)]), { kind: "added", botId: "c2" });
  assert.deepEqual(libraryStatus(entry("e3", 1), [plain, own, copy("c2", "e2", 1)]), { kind: "add" });
  assert.deepEqual(libraryStatus(entry("e3", 1), []), { kind: "add" });

  const entries = [entry("e1", 3), entry("e2", 3), entry("e3", 1), entry("e4", 5)];
  const bots = [own, copy("c2", "e2", 2), copy("c4", "e4", 5), plain];
  assert.equal(updatesAvailable(entries, bots), 1);
  assert.equal(updatesAvailable(entries, [...bots, copy("c3", "e3", 0)]), 2);
  assert.equal(updatesAvailable([], bots), 0);
}

console.log("libraryUpdate.check: ok");
