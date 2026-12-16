/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. */
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultCard } from "../components/ResultCard";
import { resultCardFor } from "./resultCard";
import type { Message, ToolActivity } from "../types";

const step = (patch: Partial<ToolActivity> = {}): ToolActivity => ({ id: "step", name: "write_file", status: "done", path: "reports/research.md", ...patch });
const message = (patch: Partial<Message> = {}): Message => ({ id: "reply", author: "bot", at: 0, body: { kind: "text", text: "Researched five companies." }, runDone: true, completion: "finished", tools: [step()], ...patch });

const result = resultCardFor(message())!;
assert.equal(result.label, "Ready to review");
assert.equal(result.attention, false);
assert.deepEqual(result.files, ["reports/research.md"]);
assert.equal(result.steps, 1);
for (const patch of [
  { streaming: true }, { author: "user" as const }, { author: "system" as const },
  { runDone: false }, { completion: undefined }, { body: { kind: "error" as const, text: "Network failed" } },
]) assert.equal(resultCardFor(message(patch)), null);
assert.equal(resultCardFor(message({ tools: [] })), null, "ordinary conversation stays lightweight");
assert.ok(resultCardFor(message({ tools: [] }), true), "a routine can return a result without tools");
assert.ok(resultCardFor(message({ tools: [], checked: "passed" })), "checked work can show its result");
const problem = resultCardFor(message({ tools: [step({ status: "error" }), step({ id: "denied", status: "denied" }), step({ id: "running", status: "running" })], checked: "flagged", checkNote: "The totals do not match." }))!;
assert.equal(problem.label, "Needs attention");
assert.deepEqual(problem.files, []);
assert.equal(problem.notes.length, 4);
assert.ok(problem.notes.includes("The totals do not match."));
assert.equal(resultCardFor(message({ completion: "stopped" }))!.label, "Stopped");
assert.equal(resultCardFor(message({ completion: "declined" }))!.label, "Declined");
// This PC take-over: a step paused while the user worked, or ended by their Stop, is neither failed nor "not allowed"
const held = resultCardFor(message({ tools: [step(), step({ id: "held", status: "held" })] }))!;
assert.equal(held.label, "Ready to review");
assert.deepEqual(held.notes, []);
const byUser = resultCardFor(message({ completion: "stopped", tools: [step({ id: "stopped", status: "stopped" })] }))!;
assert.equal(byUser.label, "Stopped");
assert.deepEqual(byUser.notes, ["This run was stopped. Review any work already performed before continuing."]);
const outputs = resultCardFor(message({ tools: [step(), step({ id: "same" }), step({ id: "read", name: "read_file", path: "input.txt" }), step({ id: "canvas", name: "canvas_edit", path: "diagram.excalidraw" })] }))!;
assert.deepEqual(outputs.files, ["reports/research.md", "diagram.excalidraw"]);

const render = (data = result) => renderToStaticMarkup(<ResultCard result={data} evidence={<p>Read five sources</p>} onViewFiles={() => {}}><p>Researched five companies.</p></ResultCard>);
const html = render();
assert.match(html, /aria-label="Work result"/);
assert.match(html, /Ready to review/);
assert.match(html, /Researched five companies\./);
assert.match(html, /Files produced/);
assert.match(html, /View files/);
assert.match(html, /Read five sources/);
assert.match(render(problem), /Review needed/);
assert.doesNotMatch(render(problem), /Files produced/);
assert.doesNotMatch(render(problem), /View files/);
assert.match(render({ ...result, files: ["<script>alert(1)</script>"] }), /&lt;script&gt;/);
console.log("result card checks passed");
