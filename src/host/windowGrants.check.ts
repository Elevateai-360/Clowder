// Run: npx esbuild src/host/windowGrants.check.ts --bundle --platform=node --outfile=node_modules/.cache/windowGrants.cjs && node node_modules/.cache/windowGrants.cjs
// "Allow for this task in this window" (PC vision mode): a grant holds for one run in one window, and ends when the
// working window changes or the run ends.
import assert from "node:assert/strict";
import { cardWindow, grantedStep, WindowGrants } from "./windowGrants";
import type { RiskVerdict } from "./riskJudge";

const g = new WindowGrants();
assert.equal(g.allows("r", 5), false, "nothing granted yet");
g.grant("r", 5);
assert.equal(g.allows("r", 5), true);
assert.equal(g.allows("r", 6), false, "another window");
assert.equal(g.allows("q", 5), false, "another run");

// switching to the same window keeps it; to another ends it, and going back doesn't bring it back
g.switched("r", 5);
assert.equal(g.allows("r", 5), true, "the same window: still granted");
g.switched("r", 6);
assert.equal(g.allows("r", 5), false, "moved to another window");
g.switched("r", 5);
assert.equal(g.allows("r", 5), false, "coming back asks again");

// the run ends
g.grant("r", 5);
g.grant("q", 5);
g.clear("r");
assert.equal(g.allows("r", 5), false, "run ended");
assert.equal(g.allows("q", 5), true, "other runs keep theirs");

// no window (handle 0) is never granted
g.grant("z", 0);
assert.equal(g.allows("z", 0), false);


// ---- the rules a granted step follows (engine.ts permitGranted) and which cards offer the window button

const verdict = (go: boolean, reason: RiskVerdict["reason"] = "scored", why = "it deletes the file"): RiskVerdict => ({ go, score: go ? 0.05 : 0.9, why, reason, action: "Click", input: 1, output: 1 });
// a named, plain step the fast check passed (or had nothing to judge): no card
assert.deepEqual(grantedStep({ category: null, unclear: false, verdict: null, aborted: false }), { step: "run" }, "nothing to check: runs");
assert.deepEqual(grantedStep({ category: null, unclear: true, verdict: verdict(true), aborted: false }), { step: "run" }, "judged fine: runs");
// a category by its words: the card, about that
assert.deepEqual(grantedStep({ category: "pay", unclear: false, verdict: null, aborted: false }), { step: "card", confirm: "pay" });
assert.deepEqual(grantedStep({ category: "send", unclear: false, verdict: null, aborted: false }), { step: "card", confirm: "send" });
// the judge says it deletes or pays: the card
assert.deepEqual(grantedStep({ category: null, unclear: true, verdict: verdict(false), aborted: false }), { step: "card", confirm: "delete" });
assert.deepEqual(grantedStep({ category: null, unclear: true, verdict: verdict(false, "scored", "it pays for the order"), aborted: false }), { step: "card", confirm: "pay" });
// no fast check (no judge, turned off, nothing to see) for an unclear point: the card
assert.deepEqual(grantedStep({ category: null, unclear: true, verdict: null, aborted: false }), { step: "card" }, "unclear, unchecked: asks");
// stopped meanwhile: no card after Stop
assert.deepEqual(grantedStep({ category: null, unclear: true, verdict: null, aborted: true }), { step: "stop" });

// the window button: on a plain card for an acting screen step only
assert.equal(cardWindow(7, false), 7);
assert.equal(cardWindow(0, false), 0, "not a screen step");
assert.equal(cardWindow(7, true), 0, "an access card never carries a window");
assert.equal(cardWindow(7, false, "pay"), 0, "a card about paying is about that step only");

// a step in another window ends the grant (permit calls switched with the working window first)
const h = new WindowGrants();
h.grant("r", 7);
h.switched("r", 8);
assert.equal(h.allows("r", 8), false);
assert.equal(h.allows("r", 7), false);

console.log("windowGrants rules: ok");
