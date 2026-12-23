/**
 * Check: an error card's details don't repeat the error as "What it had written".
 * Run: npx esbuild src/lib/errorDetail.check.ts --bundle --platform=node --format=cjs --outfile=node_modules/.cache/errorDetail.cjs && node node_modules/.cache/errorDetail.cjs
 */
import assert from "node:assert/strict";
import { errorDetail } from "./errorDetail";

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

const limit = "You've hit your weekly limit · resets Dec 21, 12:30am (Asia/Kolkata)";

test("a reply that is only the error isn't repeated", () => {
  assert.equal(errorDetail(`Claude Code: ${limit}`, limit, `\n${limit}\n`), limit);
});

test("real partial work is kept", () => {
  assert.equal(errorDetail("Oops", "boom", "Half a reply"), "boom\n\nWhat it had written:\nHalf a reply");
});

test("nothing at all gives no details", () => {
  assert.equal(errorDetail("Oops", undefined, ""), undefined);
});

test("partial work alone is kept", () => {
  assert.equal(errorDetail("Oops", undefined, "Some text"), "What it had written:\nSome text");
});

console.log(failed ? `\n${failed} failing` : "\nall passing");
process.exit(failed ? 1 : 0);
