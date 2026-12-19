// Run: npx esbuild src/lib/stepLabels.check.ts --bundle --platform=node --outfile=node_modules/.cache/stepLabels.cjs && node node_modules/.cache/stepLabels.cjs
import assert from "node:assert/strict";
import { currentStep, currentStepOf, stepLabel } from "./stepLabels";

const step = (name: string, detail?: string) => stepLabel({ id: "1", name, detail, status: "running" });
assert.equal(step("web_fetch"), "Reading a page…");
assert.equal(step("mcp_composio_X", "Gmail · GMAIL_SEND to sam@x.com"), "Using Gmail…");
assert.equal(step("something_new", "private words"), "Working…");
assert.equal(step("mcp_x", "no app name here, sam@x.com"), "Working…");
assert.equal(step("mcp_x"), "Working…");
// what is typed, clicked or run is never shown
for (const name of ["computer_type", "cloud_click", "browser_type", "cloud_bash", "computer_task", "write_file"]) {
  const label = step(name, "secret · words");
  assert.match(label, /^[A-Z].*…$/, name);
  assert.notEqual(label, "Working…", name);
  assert.doesNotMatch(label, /secret|words/, name);
}
console.log("stepLabels checks passed");

// the step of everything a request started: the newest reply's running tool
{
  const thread = (at: number, ...tools: [string, string][]) => ({ messages: [{ at, author: "bot", tools: tools.map(([name, status], i) => ({ id: String(i), name, status })) }] }) as never;
  assert.equal(currentStep([]), null);
  assert.equal(currentStep([thread(1, ["read_file", "done"])]), null);
  assert.equal(currentStep([thread(1, ["read_file", "running"]), thread(2, ["web_search", "running"]), thread(3, ["web_fetch", "done"])]), "Searching the web…");
  assert.equal(currentStep([thread(1, ["read_file", "done"], ["browser_open", "running"])]), "Opening a page…");
}
// with the thread it comes from, so a teammate's step can be named
{
  const thread = (id: string, at: number, ...tools: [string, string][]) => ({ id, messages: [{ at, author: "bot", tools: tools.map(([name, status], i) => ({ id: String(i), name, status })) }] }) as never;
  assert.equal(currentStepOf([]), null);
  assert.deepEqual(currentStepOf([thread("a", 1, ["read_file", "running"]), thread("b", 2, ["web_search", "running"])]), { label: "Searching the web…", threadId: "b" });
}
console.log("currentStep checks passed");
