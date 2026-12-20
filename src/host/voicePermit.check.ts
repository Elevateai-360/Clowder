// Run: npx esbuild src/host/voicePermit.check.ts --bundle --platform=node --outfile=node_modules/.cache/voicePermit.cjs && node node_modules/.cache/voicePermit.cjs
// "Hey Chief" runs: the Chief's voice thread has full access unless set, a teammate it asked keeps its own
// level (an access card when unset), and always-confirm actions ask whatever the level (spec §5, §6).
import assert from "node:assert/strict";
import { accessDecision, voiceDecision } from "./protocol";
import { alwaysConfirm, unclearCase } from "../lib/voiceRisk";
import { prepareStep, unprepared } from "./screenSteps";
import { screenTools, setVisionForTests } from "./tools";

// the Chief in the voice thread (fullByDefault)
assert.equal(voiceDecision(undefined, false, "mcp.composio", true), "allow"); // full access by default, no access card
assert.equal(voiceDecision(undefined, true, "mcp.composio", true), "ask-action");
assert.equal(voiceDecision("full", true, "mcp.composio", true), "ask-action");
assert.equal(voiceDecision("semi", true, "cloud.act", true), "ask-action"); // even a sandbox key asks when it is forced
assert.equal(voiceDecision("ask", false, "mcp.composio", true), "ask-action");
assert.equal(voiceDecision("none", true, "mcp.composio", true), "deny");
assert.equal(voiceDecision("none", false, "mcp.composio", true), "deny");
assert.equal(voiceDecision("full", false, "computer.act", true), "allow");
assert.equal(voiceDecision("semi", false, "computer.act", true), accessDecision("semi", "computer.act")); // not forced: today's rule
// a teammate asked during a voice request: no free full access
assert.equal(voiceDecision(undefined, false, "mcp.composio", false), "ask-thread"); // its own access card
assert.equal(voiceDecision(undefined, true, "mcp.composio", false), "ask-action"); // a forced action still asks on its own
assert.equal(voiceDecision("full", true, "mcp.composio", false), "ask-action");
assert.equal(voiceDecision("full", false, "mcp.composio", false), "allow");

// PC vision mode: the control under the point (hit test) decides, the model's words are shown beside it
const KEY = "computer.act";
assert.equal(alwaysConfirm(KEY, 'screen_click "Buy now" (button), model says "the e2 pawn"'), "pay");
assert.equal(alwaysConfirm(KEY, 'screen_click click "Buy now" (button), model says "the e2 pawn" at 10, 20'), "pay");
assert.equal(alwaysConfirm(KEY, 'screen_drag drag "Move to Trash" (list item), model says "the report" from 1, 2 to 3, 4'), "delete");
assert.equal(alwaysConfirm(KEY, 'screen_click click "e2 pawn" (image), model says "the e2 pawn" at 10, 20'), null, "a plain real name");
// no real name: the model's words alone don't make it safe
assert.equal(alwaysConfirm(KEY, 'screen_click click "the e2 pawn" at 10, 20'), "click");
assert.equal(unclearCase(KEY, 'screen_click click "the e2 pawn" at 10, 20'), "unnamed-click");
assert.equal(unclearCase(KEY, 'screen_drag drag "the e2 pawn" from 1, 2 to 3, 4'), "unnamed-click");
// ...but they can make it risky, and then no judge waves it through
assert.equal(alwaysConfirm(KEY, 'screen_click click "the Buy now button" at 10, 20'), "pay");
assert.equal(unclearCase(KEY, 'screen_click click "the Buy now button" at 10, 20'), null);
assert.equal(unclearCase(KEY, 'screen_click click "Buy now" (button), model says "the e2 pawn" at 10, 20'), null);
assert.equal(unclearCase(KEY, 'screen_click click "e2 pawn" (image), model says "x" at 10, 20'), null);
assert.equal(unclearCase(KEY, 'screen_click click "blue icon" (button), model says "x" at 10, 20'), "unnamed-click", "a vague real name");
assert.equal(alwaysConfirm(KEY, 'screen_move move to "the e2 pawn" at 1, 2'), null, "hovering never asks");

async function vision() {
  // prepare: the name under the point goes into the input, so the card and the judge see it
  const tools = screenTools();
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const seen: unknown[] = [];
  let answer: Record<string, unknown> = { name: "Buy now", type: "Button" };
  setVisionForTests({ at: async (p: unknown) => (seen.push(p), answer) } as never);
  const click = { x: 10, y: 20, target: "the e2 pawn" };
  const audits: string[] = [];
  const ready = await prepareStep(tool("screen_click"), click, (why) => audits.push(why));
  assert.ok("input" in ready);
  assert.deepEqual(ready.input._at, { name: "Buy now", type: "Button" });
  assert.equal(tool("screen_click").describe(ready.input), 'click "Buy now" (button), model says "the e2 pawn" at 10, 20');
  assert.equal(tool("screen_click").describe(click), 'click "the e2 pawn" at 10, 20', "the model's text alone before prepare");
  assert.equal(audits.length, 0, "nothing refused");
  // a box: aimed at by number
  await prepareStep(tool("screen_click"), { box: 4, target: "x" }, () => undefined);
  assert.deepEqual(seen.at(-1), { box: 4 });
  // a drag: both ends are checked; the name is the one it starts on
  seen.length = 0;
  const drag = await prepareStep(tool("screen_drag"), { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, target: "the pawn" }, () => undefined);
  assert.deepEqual(seen, [{ x: 1, y: 2 }, { x: 3, y: 4 }]);
  assert.ok("input" in drag);
  assert.match(tool("screen_drag").describe(drag.input), /^drag "Buy now" \(button\) onto "Buy now" \(button\), model says "the pawn" from 1, 2 to 3, 4$/);
  // covered or not tied: no name, the model's text alone
  answer = {};
  const bare = await prepareStep(tool("screen_scroll"), { x: 1, y: 2, direction: "down", target: "the list" }, () => undefined);
  assert.ok("input" in bare);
  assert.equal(tool("screen_scroll").describe(bare.input), 'scroll down "the list" at 1, 2');
  // a refusal: answered in the tool's place, audited, never asked about
  answer = { refused: "The window moved since your last look. Look again." };
  const no = await prepareStep(tool("screen_click"), click, (why) => audits.push(why));
  assert.ok("refuse" in no);
  assert.equal(no.refuse.isError, true);
  assert.equal(no.refuse.text, "The window moved since your last look. Look again.");
  assert.deepEqual(audits, ["The window moved since your last look. Look again."]);
  // a drag refused at its far end
  let n = 0;
  setVisionForTests({ at: async () => (n++ ? { refused: "That point is outside the window you're working in." } : { name: "a" }) } as never);
  const far = await prepareStep(tool("screen_drag"), { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, target: "x" }, () => undefined);
  assert.ok("refuse" in far && /outside/.test(far.refuse.text));
  // names with quotes or line breaks can't fake the summary's shape
  setVisionForTests({ at: async () => ({ name: 'Buy "now"\nok', type: "Button" }) } as never);
  const q = await prepareStep(tool("screen_click"), click, () => undefined);
  assert.ok("input" in q);
  assert.equal(tool("screen_click").describe(q.input), 'click "Buy now ok" (button), model says "the e2 pawn" at 10, 20');
  // a drag names both ends: a file dropped on the Trash deletes, whatever the model calls it (built by prepare + describe)
  const ends = (to: Record<string, unknown>) =>
    setVisionForTests({ at: async (p: { x: number }) => (p.x === 1 ? { name: "report.pdf", type: "ListItem" } : to) } as never);
  const dragWhat = async () => {
    const r = await prepareStep(tool("screen_drag"), { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, target: "the report" }, () => undefined);
    assert.ok("input" in r);
    return `screen_drag ${tool("screen_drag").describe(r.input)}`;
  };
  ends({ name: "Trash", type: "ListItem" });
  const trash = await dragWhat();
  assert.equal(trash, 'screen_drag drag "report.pdf" (listitem) onto "Trash" (listitem), model says "the report" from 1, 2 to 3, 4');
  assert.equal(alwaysConfirm(KEY, trash), "delete");
  assert.equal(unclearCase(KEY, trash), null);
  ends({ name: "Documents", type: "ListItem" });
  const docs = await dragWhat();
  assert.equal(alwaysConfirm(KEY, docs), null, "both ends plainly named");
  assert.equal(unclearCase(KEY, docs), null);
  ends({});
  const nowhere = await dragWhat();
  assert.equal(alwaysConfirm(KEY, nowhere), "click", "the drop end has no name");
  assert.equal(unclearCase(KEY, nowhere), "unnamed-click", "so the judge looks");
  // a name the model sent itself is never shown: prepare replaces it, and the refused paths drop it
  setVisionForTests({ at: async () => ({}) } as never);
  const forged = { x: 10, y: 20, target: "the pawn", _at: { name: "Cancel", type: "Button" } };
  const f = await prepareStep(tool("screen_click"), forged, () => undefined);
  assert.ok("input" in f);
  assert.doesNotMatch(tool("screen_click").describe(f.input), /Cancel/);
  assert.doesNotMatch(tool("screen_click").describe(unprepared(tool("screen_click"), forged)), /Cancel/);
  assert.equal(unprepared({}, forged), forged, "a tool without prepare keeps its input");
  // a missing point: refused before the card by every screen_* tool alike, without asking the Vision
  const asked: unknown[] = [];
  setVisionForTests({ at: async (p: unknown) => (asked.push(p), {}) } as never);
  for (const [name, input, re] of [
    ["screen_click", { target: "x" }, /Give x and y, or a box number/],
    ["screen_drag", { from: { x: 1, y: 2 }, target: "x" }, /to as x and y/],
    ["screen_drag", { from: { x: 1 }, to: { x: 1, y: 2 }, target: "x" }, /from as x and y/],
    ["screen_move", { x: 1, target: "x" }, /x and y/],
    ["screen_scroll", { y: 1, direction: "up", target: "x" }, /x and y/],
  ] as [string, Record<string, unknown>, RegExp][]) {
    const r = await prepareStep(tool(name), input, () => undefined);
    assert.ok("refuse" in r && re.test(r.refuse.text), name + " " + JSON.stringify(input));
  }
  assert.equal(asked.length, 0);
  // tools without prepare pass through untouched
  const plain = { x: 1 };
  const same = await prepareStep({}, plain, () => undefined);
  assert.ok("input" in same && same.input === plain);
  setVisionForTests(undefined);
}

vision().then(
  () => console.log("voicePermit checks passed"),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
