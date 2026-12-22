// Run: bash .superpowers/all.sh bargeIn
// Talking over the Chief: own voice vs the user cutting in, and which requests steer a running task.
import assert from "node:assert/strict";
import { bargeVerdict, rememberSpoken, SPOKEN_KEEP, steersTask } from "./bargeIn";

const spoken = "I found three flights to Lisbon on Friday. The cheapest leaves at nine and costs two hundred euros.";

// its own voice coming back through the speakers
assert.equal(bargeVerdict("the cheapest leaves at nine", spoken), "echo");
assert.equal(bargeVerdict("three flights to Lisbon on Friday", spoken), "echo");
// echo with a misheard word is still echo (4 of 5 words match)
assert.equal(bargeVerdict("the cheapest leaves at mine", spoken), "echo");

// the user cutting in
assert.equal(bargeVerdict("wait, book the later one", spoken), "barge");
assert.equal(bargeVerdict("stop", spoken), "barge");
assert.equal(bargeVerdict("hold on", spoken), "barge");
assert.equal(bargeVerdict("actually make it Porto", spoken), "barge");
assert.equal(bargeVerdict("no", spoken), "barge");
assert.equal(bargeVerdict("look for trains instead", spoken), "barge");

// a stop word the Chief itself just said is its echo, not a command
assert.equal(bargeVerdict("stop", "Tell me when to stop."), "echo");

// noise
assert.equal(bargeVerdict("", spoken), "ignore");
assert.equal(bargeVerdict("uh", spoken), "ignore");
assert.equal(bargeVerdict("yeah", spoken), "ignore");
assert.equal(bargeVerdict("  ...  ", spoken), "ignore");

// nothing said yet: anything with two words is a cut-in
assert.equal(bargeVerdict("open notepad", ""), "barge");

// steering a running task vs a new request that waits its turn
assert.equal(steersTask("wait, use the other account"), true);
assert.equal(steersTask("Actually, make it Porto"), true);
assert.equal(steersTask("no, the blue one"), true);
assert.equal(steersTask("instead send it to Sam"), true);
assert.equal(steersTask("change of plan, cancel the email"), true);
assert.equal(steersTask("don't send it yet"), true);
assert.equal(steersTask("scratch that"), true);
assert.equal(steersTask("also remind me at five"), false);
assert.equal(steersTask("what's the weather"), false);
assert.equal(steersTask("nothing"), false); // "no" only as a whole word
assert.equal(steersTask(""), false);

// the remembered speech keeps only the tail
let mem = "";
for (let i = 0; i < 100; i++) mem = rememberSpoken(mem, `sentence number ${i} is here.`);
assert.ok(mem.length <= SPOKEN_KEEP);
assert.ok(mem.endsWith("sentence number 99 is here."));
assert.equal(rememberSpoken("", "hi"), "hi");
assert.equal(rememberSpoken("a", "b"), "a b");

console.log("bargeIn ok");
