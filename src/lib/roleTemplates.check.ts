/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { DESCRIBE_SYSTEM, describePrompt, parseDescribed, ROLE_TEMPLATES, suggestedTemplates } from "./roleTemplates";

// the three roles the to-do names are there, names fit the 24-character name field
for (const r of ["Chief of Staff", "Customer support manager", "Project manager"]) assert.ok(ROLE_TEMPLATES.some((t) => t.role === r), r);
for (const t of ROLE_TEMPLATES) assert.ok(t.name.length <= 24 && t.role.length <= 60 && t.instructions.length > 20, t.id);
assert.equal(new Set(ROLE_TEMPLATES.map((t) => t.id)).size, ROLE_TEMPLATES.length, "unique ids");

// suggestions follow connected apps, skip roles already on the team, at most three
assert.deepEqual(suggestedTemplates([], []), []);
assert.deepEqual(suggestedTemplates(["github"], []).map((t) => t.id), ["pm", "coder"]);
assert.deepEqual(suggestedTemplates(["github"], ["Software engineer"]).map((t) => t.id), ["pm"]);
assert.deepEqual(suggestedTemplates(["github"], [" project MANAGER "]).map((t) => t.id), ["coder"], "role match ignores case and spaces");
assert.equal(suggestedTemplates(["gmail", "slack", "github", "hubspot"], []).length, 3);

// describe the job
assert.match(DESCRIBE_SYSTEM, /JSON only/);
assert.equal(describePrompt("  answer support email  "), "The job:\n\nanswer support email");
assert.deepEqual(parseDescribed('{"name":"Sunny","role":"Support lead","instructions":"Answer kindly. Ask before refunds."}'), {
  name: "Sunny",
  role: "Support lead",
  instructions: "Answer kindly. Ask before refunds.",
});
assert.deepEqual(parseDescribed('Sure!\n```json\n{"name": "Max Power", "role": "PM", "instructions": "Track tasks."}\n```')?.name, "Max", "fenced, and one word");
assert.equal(parseDescribed('{"name":"A","role":"B"}'), null, "missing instructions");
assert.equal(parseDescribed("no json here"), null);
assert.equal(parseDescribed("{not json}"), null);
assert.equal(parseDescribed(`{"name":"${"x".repeat(40)}","role":"r","instructions":"i"}`)?.name.length, 24);
console.log("roleTemplates checks passed");
