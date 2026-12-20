// Run: npx esbuild src/lib/vision.check.ts --bundle --platform=node --outfile=node_modules/.cache/visionLib.cjs && node node_modules/.cache/visionLib.cjs
import assert from "node:assert/strict";
import { canSeeImages, screenGuidance } from "./vision";

assert.equal(canSeeImages("openai", "gpt-5.2"), true);
assert.equal(canSeeImages("openrouter", "deepseek/deepseek-r1"), false);
assert.equal(canSeeImages("anthropic", "claude-haiku-5-5"), true);
assert.equal(canSeeImages("openai", "gpt-3.5-turbo"), false);
assert.equal(canSeeImages("openai", "o3-mini"), false);
assert.match(screenGuidance(true), /Use the control list first\./);
assert.match(screenGuidance(true), /Always say what you're aiming at in target\./);
assert.match(screenGuidance(false), /You can't see the screen with this model\./);
assert.doesNotMatch(screenGuidance(false), /screen_/);
console.log("vision lib checks passed");
