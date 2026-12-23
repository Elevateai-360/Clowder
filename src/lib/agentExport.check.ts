/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { exportFiles, parseLessonsMarkdown, parseSkillMarkdown, readBackEdits, type ExportFolder } from "./agentExport";
import type { AgentSnapshot } from "./agentSnapshot";

// a skill file: emoji + name, the description as a "> " quote, the rest is instructions
assert.deepEqual(parseSkillMarkdown("# 🗺️ Itinerary\n\n> Day plans\n>\n> for trips\n\nOne day per heading.\n\nKeep it short.\n", "x"), {
  name: "Itinerary",
  emoji: "🗺️",
  description: "Day plans\n\nfor trips",
  instructions: "One day per heading.\n\nKeep it short.",
});
// an empty description stays empty: the instructions don't move into it
assert.deepEqual(parseSkillMarkdown("# 🍔 Brief\n\n>\n\nStep one.\n\nStep two.\n", "x"), {
  name: "Brief",
  emoji: "🍔",
  description: "",
  instructions: "Step one.\n\nStep two.",
});
// a 0.35.0 export: the first paragraph is the description
assert.equal(parseSkillMarkdown("# 🗺️ Itinerary\n\nDay plans\n\nOne day.", "x").description, "Day plans");
// no heading: the file name and the old icon
assert.deepEqual(parseSkillMarkdown("Just do it well.", "Helper", { id: "s", name: "Old", emoji: "⭐", description: "", instructions: "" }), {
  name: "Helper",
  emoji: "⭐",
  description: "Just do it well.",
  instructions: "",
});

// lessons.md, with a multi-line lesson and a playbook without "When"
assert.deepEqual(parseLessonsMarkdown("# Lessons and playbooks\r\n\r\n## Lessons\r\n\r\n- One _(from review)_\r\n- Two\r\n  more\r\n\r\n## Playbook: P\r\n\r\nstep 1\r\n"), {
  lessons: [
    { text: "One", source: "review" },
    { text: "Two\nmore", source: "" },
  ],
  playbooks: [{ name: "P", when: "", steps: "step 1" }],
});
// headings inside a playbook's steps stay in its steps
assert.deepEqual(parseLessonsMarkdown("## Playbook: Ship\n\n## Prep\n1. a\n\n## Ship it\n2. b\n").playbooks, [{ name: "Ship", when: "", steps: "## Prep\n1. a\n\n## Ship it\n2. b" }]);

// a full snapshot, exported to a fake folder, reads back unchanged
const snap: AgentSnapshot = {
  format: "clowder-agent",
  version: 1,
  createdAt: 0,
  appVersion: "1",
  from: { name: "", email: "" },
  parts: [],
  agent: { id: "b", name: "Nova", instructions: "Be kind.", skills: ["s1", "s2", "s4"] } as never,
  skills: [
    { id: "s1", name: "Itinerary", emoji: "🗺️", description: "Day\nplans", instructions: "One day per heading." },
    { id: "s2", name: "Itinerary", emoji: "🧭", description: "Twin", instructions: "Same name, other skill." },
    { id: "s3", name: "Unused", emoji: "x", description: "not this agent's", instructions: "y" },
    { id: "s4", name: "Brief", emoji: "🍔", description: "", instructions: "Step one.\n\nStep two." },
  ],
  teammates: {},
  memory: { core: "core", topics: { "client/acme": "Acme notes", plain: "p" } },
  learned: {
    lessons: [{ id: "l1", text: "Lesson", source: "review", uses: 3 }],
    playbooks: [
      { id: "p1", name: "PB", when: "w", steps: "s", uses: 2 },
      { id: "p2", name: "Deep", when: "two\nlines", steps: "## Prep\n1. a\n\n## Ship\n2. b", uses: 1 },
    ],
  },
  files: [{ path: "a/b.md", content: "x" }],
  redactions: 0,
};
const unreadable = new Set<string>();
const folderOf = (files: Map<string, string>): ExportFolder => ({
  read: (rel) => (unreadable.has(rel) ? undefined : (files.get(rel) ?? null)),
  list: (dir) => {
    const inside = [...files.keys()].filter((k) => k.startsWith(dir + "/")).map((k) => k.slice(dir.length + 1));
    return inside.length ? inside : null;
  },
});
const disk = new Map(exportFiles(snap).map((f) => [f.path, f.content]));
assert.deepEqual(readBackEdits(snap, folderOf(disk)).edited, [], "an untouched export reads back as it was");
assert.equal(readBackEdits(snap, folderOf(disk)).snapshot, snap);

// a 0.35.0 export (description as plain text) reads back untouched too, empty description and all
const legacy = new Map(disk);
for (const [k, v] of legacy) if (k.startsWith("skills/")) legacy.set(k, v.replace(/^> ?|^>$/gm, ""));
assert.deepEqual(readBackEdits(snap, folderOf(legacy)).edited, [], "0.35.0 skill files read back as they were");

// a file that's there but can't be read keeps the package's copy instead of counting as deleted
unreadable.add("memory/MEMORY.md");
unreadable.add("memory/topics/plain.md");
unreadable.add("files/a/b.md");
unreadable.add("skills/Brief.md");
unreadable.add("lessons.md");
assert.deepEqual(readBackEdits(snap, folderOf(disk)).edited, [], "unreadable files keep the package's copy");
unreadable.clear();

// a new topic with no plain letters still comes in, under a made-up name
const withNew = new Map(disk);
withNew.set("memory/topics/旅行.md", "trip notes");
assert.equal(readBackEdits(snap, folderOf(withNew)).snapshot.memory?.topics["topic-1"], "trip notes");

// edits: a topic whose file name differs from its name keeps its name; skills keep ids and history
disk.set("memory/topics/client acme.md", "Acme, edited");
disk.delete("skills/Itinerary.md");
disk.set("skills/New one.md", "# 🆕 New one\n\nFresh\n\nDo new things.");
disk.set("skills/Itinerary 2.md", "# 🧭 Itinerary\n\n> Twin\n\nNow different.");
disk.set("lessons.md", "## Lessons\n\n- Lesson _(from review)_\n\n## Playbook: PB\n\n_When:_ w\n\nchanged steps\n");
const back = readBackEdits(snap, folderOf(disk));
assert.deepEqual(back.edited, ["memory", "skills", "lessons"]);
assert.deepEqual(back.snapshot.memory?.topics, { "client/acme": "Acme, edited", plain: "p" });
assert.deepEqual(back.snapshot.agent.skills, ["s2", "s4", "skill-new-one"], "a deleted skill file drops the skill; a new one is added");
assert.equal(back.snapshot.skills.find((s) => s.id === "s4")?.instructions, "Step one.\n\nStep two.", "an untouched skill stays exactly as it was");
assert.equal(back.snapshot.skills.find((s) => s.id === "s2")?.instructions, "Now different.");
assert.ok(back.snapshot.skills.some((s) => s.id === "s3"), "skills that aren't the agent's stay as they were");
const lessons = back.snapshot.learned?.lessons as { id?: string; uses?: number }[];
assert.equal(lessons[0].id, "l1");
assert.equal(lessons[0].uses, 3, "a lesson matched by text keeps its history");
const books = back.snapshot.learned?.playbooks as { id?: string; steps?: string }[];
assert.equal(books[0].id, "p1");
assert.equal(books[0].steps, "changed steps");
assert.deepEqual(snap.agent.skills, ["s1", "s2", "s4"], "the original isn't changed");

console.log("agentExport checks passed");
