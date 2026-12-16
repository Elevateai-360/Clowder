// Run: npx esbuild src/host/voicePermit.check.ts --bundle --platform=node --outfile=node_modules/.cache/voicePermit.cjs && node node_modules/.cache/voicePermit.cjs
// "Hey Chief" runs: the Chief's voice thread has full access unless set, a teammate it asked keeps its own
// level (an access card when unset), and always-confirm actions ask whatever the level (spec §5, §6).
import assert from "node:assert/strict";
import { accessDecision, voiceDecision } from "./protocol";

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

console.log("voicePermit checks passed");
