// Run: npx esbuild src/lib/voiceConversation.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceConversation.cjs && node node_modules/.cache/voiceConversation.cjs
import assert from "node:assert/strict";
import {
  INITIAL,
  SAY,
  approvalQuestionPrompt,
  classifyAnswer,
  fallbackApprovalQuestion,
  fallbackRestatement,
  isStopCommand,
  nextStep,
  opensFollowUp,
  runReplyFor,
  replyText,
  restatePrompt,
  spokenText,
  voicePromptSection,
} from "./voiceConversation";

// answers
assert.equal(classifyAnswer("Yes."), "yes");
assert.equal(classifyAnswer("yes, send it"), "yes");
assert.equal(classifyAnswer("Go ahead please"), "yes");
assert.equal(classifyAnswer("Okay."), "yes");
assert.equal(classifyAnswer("Sure, do it"), "yes");
assert.equal(classifyAnswer("No, make it shorter"), "no");
assert.equal(classifyAnswer("yes but don't send it"), "other"); // a no-word inside a yes is not a yes
assert.equal(classifyAnswer("wait"), "no");
assert.equal(classifyAnswer("make it shorter"), "other");
assert.equal(classifyAnswer("yesterday's email"), "other"); // word boundary
assert.equal(classifyAnswer(""), "other");

// stop
assert.equal(isStopCommand("Stop."), true);
assert.equal(isStopCommand("never mind"), true);
assert.equal(isStopCommand("Be quiet!"), true);
assert.equal(isStopCommand("stop the music on YouTube"), false);

// spoken text
assert.equal(spokenText("On it.\n@ask(Mira): draft the email\nI'll tell you."), "On it.\nI'll tell you.");
assert.equal(spokenText("  @tell(Mira): fyi\nDone.  "), "Done.");

// prompt section
assert.match(voicePromptSection("restate", []), /restate/i);
assert.match(voicePromptSection("restate", []), /Shall I/);
assert.match(voicePromptSection("restate", []), /## Voice conversation/);
assert.doesNotMatch(voicePromptSection("act", []), /busy/i);
assert.match(voicePromptSection("act", ["Weekly report"]), /Weekly report/);
assert.match(voicePromptSection("act", ["Weekly report"]), /@ask\(/);
assert.match(voicePromptSection("act", []), /one or two sentences/);

// copy
assert.equal(SAY.missed, "Sorry, I didn't catch that.");
assert.equal(SAY.wont, "Okay, I won't.");
assert.equal(SAY.failed, "Sorry, something went wrong. The details are in the voice thread.");
assert.equal(SAY.noChief, "I can't find your Chief of Staff. Pick one in Settings, You & your agents.");

// transition table
let r = nextStep(INITIAL, { kind: "heard", text: "draft an email", followUp: false });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "send", text: "draft an email", stage: "restate" }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "yes", followUp: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "yes", stage: "act" }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "no", followUp: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "Okay, I won't." }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "make it to Priya instead", followUp: true });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "send", text: "make it to Priya instead", stage: "restate" }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "yes", followUp: false }); // late yes = new request
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "send", text: "yes", stage: "restate" }] });
r = nextStep({ awaiting: "followup" }, { kind: "heard", text: "read it", followUp: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "read it", stage: "act" }] });
r = nextStep({ awaiting: "none" }, { kind: "heard", text: "read it", followUp: true });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "send", text: "read it", stage: "restate" }] });
r = nextStep({ awaiting: "confirm" }, { kind: "missed", followUp: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [] });
r = nextStep({ awaiting: "confirm" }, { kind: "missed", followUp: false });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "say", text: "Sorry, I didn't catch that." }] });
r = nextStep({ awaiting: "followup" }, { kind: "heard", text: "Stop", followUp: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "stop" }] });
r = nextStep({ awaiting: "none" }, { kind: "heard", text: "stop", followUp: false });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "stop" }] });
r = nextStep({ awaiting: "none" }, { kind: "reply", stage: "act" });
assert.deepEqual(r, { state: { awaiting: "followup" }, actions: [{ kind: "followUp" }] });
r = nextStep({ awaiting: "none" }, { kind: "reply", stage: "restate" });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "followUp" }] });
r = nextStep({ awaiting: "followup" }, { kind: "interrupted" });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [] });

// review fixes: report stage, the plain-completion repeat-back, which replies are read, when a window opens
assert.match(voicePromptSection("report", []), /one or two sentences/);
assert.doesNotMatch(voicePromptSection("report", []), /Shall I|busy/i);
assert.equal(fallbackRestatement("open Notepad"), 'You said: "open Notepad". Shall I go ahead?');
const rp = restatePrompt([{ author: "user", text: "hi" }, { author: "bot", text: "hello" }], "draft it");
assert.match(rp, /User: hi/);
assert.match(rp, /You: hello/);
assert.match(rp, /The user just said: "draft it"/);
const msg = (o: object) => ({ id: "m1", author: "bot" as const, runDone: true, body: { kind: "text" as const, text: "Done." }, ...o });
assert.equal(replyText(msg({ completion: "finished" })), "Done.");
assert.equal(replyText(msg({ completion: undefined, body: { kind: "text", text: "On it.\n@ask(Mira): draft" } })), "On it."); // a busy hand-off is read too
assert.equal(replyText(msg({ completion: "stopped" })), null);
assert.equal(replyText(msg({ completion: "declined" })), null);
assert.equal(replyText(msg({ completion: "finished", streaming: true })), null);
assert.equal(replyText(msg({ completion: "finished", runDone: false })), null);
assert.equal(replyText(msg({ author: "user", completion: "finished" })), null);
assert.equal(opensFollowUp([{ id: "a" }, { id: "m1" }], 0, "m1"), true);
assert.equal(opensFollowUp([{ id: "m1" }, { id: "b" }], 0, "m1"), false); // a newer request came in
assert.equal(opensFollowUp([{ id: "m1" }], 1, "m1"), false); // something is still queued
r = nextStep({ awaiting: "none" }, { kind: "reply", stage: "report" });
assert.deepEqual(r, { state: { awaiting: "followup" }, actions: [{ kind: "followUp" }] });

// Plan 3: spoken approvals
let a = nextStep({ awaiting: "none" }, { kind: "approvalAsked", messageId: "ap1" });
assert.deepEqual(a, { state: { awaiting: "approval", messageId: "ap1", asked: 1 }, actions: [{ kind: "followUp" }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "Yes, send it", followUp: true });
assert.deepEqual(a, {
  state: { awaiting: "none" },
  actions: [{ kind: "approve", messageId: "ap1", ok: true }, { kind: "say", text: "Okay, going ahead." }],
});
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "no", followUp: true });
assert.deepEqual(a.actions, [{ kind: "approve", messageId: "ap1", ok: false }, { kind: "say", text: "Okay, I won't." }]);
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "what?", followUp: true });
assert.deepEqual(a, { state: { awaiting: "approval", messageId: "ap1", asked: 1 }, actions: [{ kind: "askAgain", messageId: "ap1" }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "approvalAsked", messageId: "ap1" }); // asked again
assert.deepEqual(a.state, { awaiting: "approval", messageId: "ap1", asked: 2 });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 2 }, { kind: "heard", text: "what?", followUp: true });
assert.deepEqual(a, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "I'll leave it on the screen for you." }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "missed", followUp: true });
assert.deepEqual(a, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "I'll leave it on the screen for you." }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "yes", followUp: false }); // late "Hey Chief, yes"
assert.deepEqual(a.actions, [{ kind: "send", text: "yes", stage: "restate" }]);
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "stop", followUp: true });
assert.deepEqual(a, { state: { awaiting: "none" }, actions: [{ kind: "approve", messageId: "ap1", ok: false }, { kind: "stop" }] }); // stop = deny, then stop
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "approvalClosed", messageId: "ap1" });
assert.deepEqual(a, { state: { awaiting: "none" }, actions: [] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "approvalClosed", messageId: "other" });
assert.deepEqual(a.state, { awaiting: "approval", messageId: "ap1", asked: 1 });
a = nextStep({ awaiting: "confirm" }, { kind: "approvalClosed", messageId: "ap1" });
assert.deepEqual(a.state, { awaiting: "confirm" });
assert.equal(fallbackApprovalQuestion("send", "Apps · GMAIL_SEND_EMAIL"), "This would send something: Apps · GMAIL_SEND_EMAIL. Should I go ahead?");
assert.equal(fallbackApprovalQuestion(undefined, "Apps · X"), "This needs your OK: Apps · X. Should I go ahead?");
assert.match(approvalQuestionPrompt("Apps · GMAIL_SEND_EMAIL", '{"recipient_email":"hr@company.com"}'), /hr@company\.com/);
assert.equal(SAY.goingAhead, "Okay, going ahead.");
assert.equal(SAY.onScreen, "I'll leave it on the screen for you.");

console.log("voiceConversation checks passed");

// in-app test 2026-12-16: the recogniser often adds a leading "and"/"um"/"so" ("And no.")
assert.equal(classifyAnswer("And no."), "no");
assert.equal(classifyAnswer("Um, yes please"), "yes");
assert.equal(classifyAnswer("So yeah go ahead"), "yes");
assert.equal(classifyAnswer("And then email Sam"), "other");
console.log("voiceConversation filler checks passed");

// a card answered by click: the reply of the run that asked it (still being written) isn't read aloud
{
  const msgs = [
    { id: "u1", author: "user" as const, body: { kind: "text" } },
    { id: "r0", author: "bot" as const, runDone: true, body: { kind: "text" } }, // an older finished reply
    { id: "r1", author: "bot" as const, streaming: true, body: { kind: "text" } }, // the run's reply, still being written
    { id: "ap1", author: "bot" as const, body: { kind: "approval" } },
  ];
  assert.equal(runReplyFor(msgs, "ap1"), "r1");
  assert.equal(runReplyFor(msgs.slice(0, 2).concat(msgs[3]!), "ap1"), undefined); // no reply being written
  assert.equal(runReplyFor(msgs, "missing"), undefined);
  console.log("voiceConversation click checks passed");
}
// voice check (Plan 5): another voice's request is refused out loud; a "yes" in another voice is asked again;
// Strict's risky "yes" asks for a tap and leaves the card on screen
{
  const asked1 = { awaiting: "approval" as const, messageId: "c1", asked: 1 as const };
  const asked2 = { awaiting: "approval" as const, messageId: "c1", asked: 2 as const };
  assert.deepEqual(nextStep(asked1, { kind: "notOwner", line: "Sorry." }), { state: asked1, actions: [{ kind: "askAgain", messageId: "c1" }] });
  assert.deepEqual(nextStep(asked2, { kind: "notOwner", line: "Sorry." }), { state: { awaiting: "none" }, actions: [{ kind: "say", text: SAY.onScreen }] });
  for (const awaiting of ["none", "confirm", "followup"] as const) {
    assert.deepEqual(nextStep({ awaiting }, { kind: "notOwner", line: "Sorry, I only take requests from Sam." }), {
      state: { awaiting: "none" },
      actions: [{ kind: "say", text: "Sorry, I only take requests from Sam." }],
    });
  }
  assert.deepEqual(nextStep(asked1, { kind: "needsTap" }), {
    state: { awaiting: "none" },
    actions: [{ kind: "say", text: "This one needs a tap: please press Allow on the screen or your phone." }],
  });
  console.log("voiceConversation voice-check checks passed");
}
