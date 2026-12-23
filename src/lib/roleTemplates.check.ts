/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { DESCRIBE_SYSTEM, describePrompt, parseDescribed, ROLE_TEMPLATES, suggestedTemplates, workSuggestions, type WorkThread } from "./roleTemplates";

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
// suggestions from recurring work: a topic in 3+ separate chats in the last 30 days, the user's own words only
{
  const NOW = new Date(2026, 11, 22, 12).getTime();
  const DAY = 86_400_000;
  const chat = (text: string, ago = DAY, extra: Partial<WorkThread> = {}): WorkThread => ({
    messages: [
      { author: "user", at: NOW - ago, body: { kind: "text", text } },
      { author: "bot", at: NOW - ago + 1000, body: { kind: "text", text: "Here is the code for your trip itinerary and the email." } },
    ],
    ...extra,
  });
  const ids = (xs: ReturnType<typeof workSuggestions>) => xs.map((x) => `${x.template.id}:${x.chats}`);
  assert.deepEqual(workSuggestions([], [], NOW), []);
  const two = [chat("Sort my inbox"), chat("Draft a reply to Sam's email")];
  assert.deepEqual(workSuggestions(two, [], NOW), [], "two chats aren't enough");
  const threads = [...two, chat("Any unread emails from the bank?"), chat("Plan my trip to Goa"), chat("Fix this bug in the repo"), chat("Another email to answer"),
    chat("Write the travel itinerary"), chat("Agenda for Monday"), chat("A checklist for the move")];
  assert.deepEqual(ids(workSuggestions(threads, [], NOW)), ["inbox:4", "planner:4"], "most chats first, agent replies don't count");
  // one chat counts once, however many messages mention it
  const repeat = { messages: [1, 2, 3, 4].map((i) => ({ author: "user", at: NOW - i * 1000, body: { kind: "text", text: "a python bug" } })) };
  assert.deepEqual(workSuggestions([repeat, repeat, chat("hi")], [], NOW), []);
  // roles on the team, already-suggested templates, automation runs and old chats are skipped
  assert.deepEqual(ids(workSuggestions(threads, ["Inbox & email drafting"], NOW)), ["planner:4"]);
  assert.deepEqual(ids(workSuggestions(threads, [], NOW, ["inbox"])), ["planner:4"]);
  const old = [chat("check email", 40 * DAY), chat("email again", 31 * DAY), chat("email", 35 * DAY)];
  assert.deepEqual(workSuggestions(old, [], NOW), []);
  const runs = [1, 2, 3].map(() => chat("summarise my email", DAY, { automationId: "a1" }));
  assert.deepEqual(workSuggestions(runs, [], NOW), []);
  // "leads to" in passing isn't sales work
  const casual = [chat("this leads to nothing"), chat("that leads to trouble"), chat("which leads where?")];
  assert.deepEqual(workSuggestions(casual, [], NOW), []);
  // everyday words: a zip code, a discount code, what a function does, comparing prices, customers in a shop, a trip to the shop
  const everyday = ["what's the zip code for Austin", "is this discount code still valid", "the function of the liver", "compare these two prices",
    "the shop had lots of customers", "my trip to the shop", "find out when it opens", "an article I liked"].map((t) => chat(t));
  assert.deepEqual(workSuggestions([...everyday, ...everyday, ...everyday], [], NOW), [], "each phrase in three chats");
  // only the start of a request counts: a pasted document further down doesn't
  const pasted = [1, 2, 3].map(() => chat(`Summarise this:\n${"lorem ipsum ".repeat(100)} python stack trace`));
  assert.deepEqual(workSuggestions(pasted, [], NOW), []);
  assert.equal(workSuggestions([chat("x")], [], NOW, [], 2).length, 0);
}
console.log("roleTemplates checks passed");
