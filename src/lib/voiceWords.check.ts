/** Run: esbuild this file (bundle, platform=node) to node_modules/.cache, then node it. */
import assert from "node:assert/strict";
import { cloudPrompt, nextStartApps, voiceWordList } from "./voiceWords";

{
  const list = voiceWordList({
    bots: ["Scout", "Content Writer"],
    apps: ["Gmail", "Google Calendar"],
    startApps: ["Microsoft Edge (Beta)", "notepad", "Notepad", "One Two Three Four Five", "Snipping Tool", "Café™ Plus"],
  });
  assert.deepEqual(list.slice(0, 2), ["Hey Chief", "Chief"]);
  assert.ok(list.includes("Microsoft Edge"), "brackets dropped");
  assert.ok(!list.some((w) => /\(/.test(w)));
  assert.ok(!list.includes("One Two Three Four Five"), "names over 4 words are dropped");
  assert.equal(list.filter((w) => w.toLowerCase() === "notepad").length, 1, "case-insensitive duplicates");
  assert.ok(!list.some((w) => w.includes("™")), "symbols cleaned");
  for (const a of ["open", "close", "type", "pause", "stop"]) assert.ok(!list.map((w) => w.toLowerCase()).includes(a), `no action word ${a}`);
  assert.deepEqual(list.slice(2, 6), ["Scout", "Content Writer", "Gmail", "Google Calendar"], "agents, then apps, then the Start menu");
}

{
  const p = cloudPrompt({ bots: ["Scout", "Atlas"], apps: ["Gmail"] });
  assert.equal(p, "Hey Chief. Agents: Scout, Atlas. Apps: Gmail.");
}

{
  const long = Array.from({ length: 200 }, (_, i) => `Agentname Number ${i}`);
  const p = cloudPrompt({ bots: long, apps: long.map((n) => n + " App") });
  assert.ok(p.length <= 600, `at most 600 characters, got ${p.length}`);
  assert.ok(p.startsWith("Hey Chief."));
  const names = p.replace(/^Hey Chief\. /, "").split(/(?:Agents|Apps): |, |\. ?/).filter(Boolean);
  for (const n of names) assert.match(n, /^Agentname Number \d+( App)?$/, `no cut-off name: ${n}`);
}

assert.equal(cloudPrompt({ bots: [], apps: [] }), "Hey Chief.");

// Start-menu names: a failed read (nothing back) keeps the good list and tries again soon
{
  const good = ["Notepad", "Calculator"];
  assert.deepEqual(nextStartApps([], good), { names: good, retryMs: 10 * 60_000 }, "read worked: use it, read again in 10 minutes");
  assert.deepEqual(nextStartApps(good, []), { names: good, retryMs: 60_000 }, "read failed: keep the good list, try again in a minute");
  assert.deepEqual(nextStartApps([], []), { names: [], retryMs: 60_000 }, "never worked: try again in a minute");
  assert.deepEqual(nextStartApps(good, ["Paint"]), { names: ["Paint"], retryMs: 10 * 60_000 }, "a fresh list replaces the old one");
}
console.log("voiceWords ok");
