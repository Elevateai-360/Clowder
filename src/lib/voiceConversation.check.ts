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
assert.match(voicePromptSection("restate", [], "strict"), /restate/i);
assert.match(voicePromptSection("restate", [], "strict"), /Shall I/);
assert.match(voicePromptSection("restate", [], "strict"), /not how: no keys/, "18 Dec: \"shall I press k?\" and the yes held the agent to the key");
assert.match(voicePromptSection("restate", [], "strict"), /## Voice conversation/);
assert.doesNotMatch(voicePromptSection("act", [], "strict"), /busy/i);
assert.match(voicePromptSection("act", ["Weekly report"], "strict"), /Weekly report/);
assert.match(voicePromptSection("act", ["Weekly report"], "strict"), /@ask\(/);
assert.match(voicePromptSection("act", [], "strict"), /one or two sentences/);

// copy
assert.equal(SAY.missed, "Sorry, I didn't catch that.");
assert.equal(SAY.wont, "Okay, I won't.");
assert.equal(SAY.failed, "Sorry, something went wrong. The details are in the voice thread.");
assert.equal(SAY.noChief, "I can't find your Chief of Staff. Pick one in Settings, You & your agents.");

// transition table
// Strict starts at once too (spec 2026-12-19-voice-approval-modes): no repeat-back of a clearly heard request
let r = nextStep(INITIAL, { kind: "heard", text: "draft an email", followUp: false, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "draft an email", stage: "act", fresh: true }] });
// a doubtful wake is still repeated back in Strict, and only a clear yes goes on
r = nextStep(INITIAL, { kind: "heard", text: "pay the invoice", followUp: false, mode: "strict", wakeConfirmed: false });
assert.deepEqual(r, { state: { awaiting: "confirm", doubt: true }, actions: [{ kind: "send", text: "pay the invoice", stage: "restate" }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "yes", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "yes", stage: "act" }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "no", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "Okay, I won't." }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "make it to Priya instead", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "make it to Priya instead", stage: "act", fresh: true }] });
r = nextStep({ awaiting: "confirm" }, { kind: "heard", text: "yes", followUp: false, mode: "strict", wakeConfirmed: true }); // late yes = new request
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "yes", stage: "act", fresh: true }] });
r = nextStep({ awaiting: "followup" }, { kind: "heard", text: "read it", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "read it", stage: "act" }] });
r = nextStep({ awaiting: "none" }, { kind: "heard", text: "read it", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "send", text: "read it", stage: "act", fresh: true }] });r = nextStep({ awaiting: "confirm" }, { kind: "missed", followUp: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [] });
r = nextStep({ awaiting: "confirm" }, { kind: "missed", followUp: false });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "say", text: "Sorry, I didn't catch that." }] });
r = nextStep({ awaiting: "followup" }, { kind: "heard", text: "Stop", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "stop" }] });
r = nextStep({ awaiting: "none" }, { kind: "heard", text: "stop", followUp: false, mode: "strict", wakeConfirmed: true });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [{ kind: "stop" }] });
r = nextStep({ awaiting: "none" }, { kind: "reply", stage: "act" });
assert.deepEqual(r, { state: { awaiting: "followup" }, actions: [{ kind: "followUp" }] });
r = nextStep({ awaiting: "none" }, { kind: "reply", stage: "restate" });
assert.deepEqual(r, { state: { awaiting: "confirm" }, actions: [{ kind: "followUp" }] });
r = nextStep({ awaiting: "followup" }, { kind: "interrupted" });
assert.deepEqual(r, { state: { awaiting: "none" }, actions: [] });

// review fixes: report stage, the plain-completion repeat-back, which replies are read, when a window opens
assert.match(voicePromptSection("report", [], "strict"), /one or two sentences/);
assert.doesNotMatch(voicePromptSection("report", [], "strict"), /Shall I|busy/i);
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
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "Yes, send it", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(a, {
  state: { awaiting: "none" },
  actions: [{ kind: "approve", messageId: "ap1", ok: true }, { kind: "say", text: "Okay, going ahead." }],
});
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "no", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(a.actions, [{ kind: "approve", messageId: "ap1", ok: false }, { kind: "say", text: "Okay, I won't." }]);
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "what?", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(a, { state: { awaiting: "approval", messageId: "ap1", asked: 1 }, actions: [{ kind: "askAgain", messageId: "ap1" }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "approvalAsked", messageId: "ap1" }); // asked again
assert.deepEqual(a.state, { awaiting: "approval", messageId: "ap1", asked: 2 });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 2 }, { kind: "heard", text: "what?", followUp: true, mode: "strict", wakeConfirmed: true });
assert.deepEqual(a, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "I'll leave it on the screen for you." }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "missed", followUp: true });
assert.deepEqual(a, { state: { awaiting: "none" }, actions: [{ kind: "say", text: "I'll leave it on the screen for you." }] });
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "yes", followUp: false, mode: "strict", wakeConfirmed: true }); // late "Hey Chief, yes"
assert.deepEqual(a.actions, [{ kind: "send", text: "yes", stage: "act", fresh: true }]);
a = nextStep({ awaiting: "approval", messageId: "ap1", asked: 1 }, { kind: "heard", text: "stop", followUp: true, mode: "strict", wakeConfirmed: true });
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
// in-app test 2026-12-17: "Mm yes." was taken as a new request
assert.equal(classifyAnswer("Mm yes."), "yes");
assert.equal(classifyAnswer("Mmm, yeah"), "yes");
assert.equal(classifyAnswer("Mm-hmm, yes"), "yes");
assert.equal(classifyAnswer("Mm, no."), "no");
assert.equal(classifyAnswer("Mm"), "other", "a hum on its own approves nothing");
assert.equal(classifyAnswer("Mm-hmm."), "other");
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

/* ---- Relaxed and Strict (2026-12-17 voice feel) ---- */

const heard = (text: string, o = {}) => ({ kind: "heard" as const, text, followUp: false, mode: "relaxed" as const, wakeConfirmed: true, ...o });
assert.deepEqual(nextStep(INITIAL, heard("open my calendar")), {
  state: { awaiting: "none" },
  actions: [{ kind: "send", text: "open my calendar", stage: "act", fresh: true }],
});
assert.deepEqual(nextStep(INITIAL, heard("open my calendar", { mode: "strict" })).actions, [{ kind: "send", text: "open my calendar", stage: "act", fresh: true }]);
assert.deepEqual(nextStep({ awaiting: "followup" }, heard("and Friday?", { followUp: true })).actions, [{ kind: "send", text: "and Friday?", stage: "act", fresh: true }]);
assert.deepEqual(nextStep(INITIAL, heard("stop")).actions, [{ kind: "stop" }]);
// cut off mid-sentence in the reply window: half a request isn't started
assert.deepEqual(nextStep({ awaiting: "followup" }, heard("send Sam the", { followUp: true, wakeConfirmed: false })).state, { awaiting: "confirm", doubt: true });

// a doubtful wake is repeated back, and only a clear yes starts it
const d = nextStep(INITIAL, heard("the news at ten", { wakeConfirmed: false }));
assert.deepEqual(d, { state: { awaiting: "confirm", doubt: true }, actions: [{ kind: "send", text: "the news at ten", stage: "restate" }] });
assert.deepEqual(nextStep(d.state, heard("and now the weather", { followUp: true })), { state: { awaiting: "none" }, actions: [] });
assert.deepEqual(nextStep(d.state, heard("yes", { followUp: true })).actions, [{ kind: "send", text: "yes", stage: "act" }]);
assert.deepEqual(nextStep(d.state, { kind: "reply", stage: "restate" }).state, { awaiting: "confirm", doubt: true }); // the spoken repeat-back keeps it
assert.deepEqual(nextStep({ awaiting: "confirm" }, { kind: "reply", stage: "restate" }).state, { awaiting: "confirm" });
assert.deepEqual(nextStep(d.state, { kind: "missed", followUp: true }), { state: { awaiting: "none" }, actions: [] });

// "Only me", too short to judge: asked once more
const again = nextStep(INITIAL, { kind: "sayAgain", confirmed: true });
assert.deepEqual(again, { state: { awaiting: "again", confirmed: true }, actions: [{ kind: "say", text: SAY.again }, { kind: "followUp" }] });
assert.equal(SAY.again, "Say that again in a full sentence?");
assert.deepEqual(nextStep(again.state, heard("what time is it in Tokyo", { followUp: true })).actions, [{ kind: "send", text: "what time is it in Tokyo", stage: "act", fresh: true }]);
assert.deepEqual(nextStep(again.state, heard("what time is it in Tokyo", { followUp: true, mode: "strict" })).actions, [{ kind: "send", text: "what time is it in Tokyo", stage: "act", fresh: true }]);
assert.deepEqual(nextStep({ awaiting: "again", confirmed: false }, heard("what time is it", { followUp: true })).state, { awaiting: "confirm", doubt: true });
assert.deepEqual(nextStep(again.state, { kind: "missed", followUp: true }), { state: { awaiting: "none" }, actions: [] });

// prompts
assert.doesNotMatch(voicePromptSection("act", [], "strict"), /always confirm before sending|The user said yes/);
assert.match(voicePromptSection("act", [], "strict"), /Start at once/);
assert.match(voicePromptSection("act", [], "strict"), /paying, deleting, sending, posting, sharing or changing settings/);
assert.match(voicePromptSection("act", [], "strict"), /important is unclear/);
assert.match(voicePromptSection("act", [], "relaxed"), /only before paying for or deleting/);
assert.doesNotMatch(voicePromptSection("act", [], "relaxed"), /sent, deleted, paid for, posted or shared/);
assert.doesNotMatch(voicePromptSection("act", [], "relaxed"), /always confirm|The user said yes/);
assert.match(voicePromptSection("act", [], "relaxed"), /Start at once.*Don't ask permission in words/);
assert.match(voicePromptSection("act", ["Weekly report"], "relaxed"), /busy with: Weekly report/);
assert.doesNotMatch(voicePromptSection("report", [], "relaxed"), /always confirm/);
console.log("voiceConversation modes checks passed");
