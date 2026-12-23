/**
 * Check: a CLI agent's failure reaches the user as its real reason.
 * Run: npx esbuild src/host/acpErrors.check.ts --bundle --platform=node --format=cjs --outfile=node_modules/.cache/acpErrors.cjs && node node_modules/.cache/acpErrors.cjs
 */
import assert from "node:assert/strict";
import { cliFailure } from "./acpErrors";

let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`);
  }
}

test("names the CLI and gives its reason", () => {
  const f = cliFailure("Claude Code", new Error("You've hit your weekly limit · resets Dec 21, 12:30am (Asia/Kolkata)"));
  assert.equal(f.message, "Claude Code: You've hit your weekly limit · resets Dec 21, 12:30am (Asia/Kolkata)");
  assert.equal(f.detail, "You've hit your weekly limit · resets Dec 21, 12:30am (Asia/Kolkata)");
});

test("keeps only the first line in the headline, the rest in the details", () => {
  const f = cliFailure("Codex", new Error("Request failed\n  at stack line\n  at another"));
  assert.equal(f.message, "Codex: Request failed");
  assert.equal(f.detail, "Request failed\n  at stack line\n  at another");
});

test("a very long reason is shortened in the headline", () => {
  const f = cliFailure("Gemini CLI", new Error("x".repeat(500)));
  assert.ok(f.message.length <= 200, `headline is ${f.message.length} long`);
  assert.ok(f.message.endsWith("…"));
  assert.equal(f.detail, "x".repeat(500));
});

test("a message that already names the CLI isn't named twice", () => {
  const f = cliFailure("Claude Code", new Error("Claude Code needs you to sign in. Run it once in a terminal and log in, then try again."));
  assert.equal(f.message, "Claude Code needs you to sign in. Run it once in a terminal and log in, then try again.");
});

test("an empty or odd error still says something useful", () => {
  assert.equal(cliFailure("Claude Code", new Error("")).message, "Claude Code stopped without saying why.");
  assert.equal(cliFailure("Claude Code", "   ").message, "Claude Code stopped without saying why.");
  assert.equal(cliFailure("Claude Code", { code: 1 }).message, "Claude Code: [object Object]");
});

test("a generic JSON-RPC message uses the error's data when it has the real reason", () => {
  const error = Object.assign(new Error("Internal error"), { data: { details: "Rate limit reached for this model" } });
  const f = cliFailure("Claude Code", error);
  assert.equal(f.message, "Claude Code: Rate limit reached for this model");
});

console.log(failed ? `\n${failed} failing` : "\nall passing");
process.exit(failed ? 1 : 0);
