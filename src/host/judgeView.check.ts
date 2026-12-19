// Run: bash .superpowers/all.sh judgeView
import assert from "node:assert/strict";
import { judgeView, noteRead, noteSpoiled, noteTyped } from "./judgeView";

assert.equal(judgeView(7), null, "never read");
noteRead(7, "Chat - App", ['[3] Edit "Message"', "[4] Button"]);
assert.deepEqual(judgeView(7), { title: "Chat - App", lines: ['[3] Edit "Message"', "[4] Button"], typed: [] });
noteTyped(7, "hello there", '[3] Edit "Message"');
assert.deepEqual(judgeView(7)?.typed, [{ text: "hello there", into: '[3] Edit "Message"' }]);
assert.equal(judgeView(8), null, "another window");
noteTyped(8, "elsewhere");
assert.equal(judgeView(7)?.typed.length, 1, "typing in another window isn't this one's");
noteSpoiled(7);
assert.equal(judgeView(7), null, "a click, key, open or focus since the read");
noteRead(7, "Chat - App", []);
assert.deepEqual(judgeView(7)?.typed, [], "a new read starts afresh");
noteSpoiled(9);
assert.notEqual(judgeView(7), null, "another window's click doesn't spoil this one");
noteSpoiled();
assert.equal(judgeView(7), null, "controls forgotten");
// typing a line break is an Enter: it can submit or move on, so the read is no longer what's there (final review)
noteRead(7, "Search - App", []);
noteTyped(7, "flights\n");
assert.equal(judgeView(7), null, "a typed line break spoils the view");
console.log("judgeView checks passed");
