// Run: npx esbuild src/lib/voiceCheck.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceCheck.cjs && node node_modules/.cache/voiceCheck.cjs
import assert from "node:assert/strict";
import { answerVerdict, voiceGate, heardScoreLabel, missAudited, answerNoteFor, cosine, ENROLL_SENTENCES, refusalLine, requestVerdict, voiceResult, voiceSummary } from "./voiceCheck";

assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9);
assert.equal(cosine([1, 0], [0, 1]), 0);
assert.equal(cosine([], []), 0);
assert.equal(cosine([1, 0], [1, 0, 0]), 0);
assert.equal(voiceResult(0.82, 4), "match");
assert.equal(voiceResult(0.2, 4), "no-match");
assert.equal(voiceResult(0.9, 1.2), "unknown"); // too short to judge
assert.equal(voiceResult(null, 4), "unknown");

// requests
assert.equal(requestVerdict({ voice: "no-match", hasPrint: true, strictness: "normal" }), "ignore");
assert.equal(requestVerdict({ voice: "no-match", hasPrint: true, strictness: "strict" }), "ignore");
assert.equal(requestVerdict({ voice: "no-match", hasPrint: true, strictness: "relaxed" }), "accept");
assert.equal(requestVerdict({ voice: "unknown", hasPrint: true, strictness: "strict" }), "accept");
assert.equal(requestVerdict({ voice: "no-match", hasPrint: false, strictness: "strict" }), "accept");

// answers: a guest's short yes follows the request, a guest's long yes is refused, "no" always counts
const base = { hasPrint: true, strictness: "normal" as const };
assert.equal(answerVerdict({ ...base, answer: "yes", voice: "unknown", requestVoice: "match" }), "approve");
assert.equal(answerVerdict({ ...base, answer: "yes", voice: "unknown", requestVoice: "no-match" }), "ask-again");
assert.equal(answerVerdict({ ...base, answer: "yes", voice: "no-match", requestVoice: "match" }), "ask-again");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "yes", voice: "match", requestVoice: "match", category: "pay" }), "needs-tap");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "yes", voice: "match", requestVoice: "match", category: "send" }), "needs-tap");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "yes", voice: "match", requestVoice: "match", category: "delete" }), "needs-tap");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "yes", voice: "match", requestVoice: "match", category: "post" }), "approve");
assert.equal(answerVerdict({ ...base, strictness: "strict", answer: "no", voice: "no-match", requestVoice: "match", category: "pay" }), "deny");
assert.equal(answerVerdict({ hasPrint: false, strictness: "strict", answer: "yes", voice: "unknown", requestVoice: "unknown", category: "send" }), "approve");
assert.equal(answerVerdict({ ...base, strictness: "relaxed", answer: "yes", voice: "no-match", requestVoice: "no-match" }), "approve");

// copy
assert.equal(refusalLine("Sam"), "Sorry, I only take requests from Sam.");
assert.equal(refusalLine("You"), "Sorry, I only take requests from the person who set me up.");
assert.equal(refusalLine("  "), "Sorry, I only take requests from the person who set me up.");
assert.equal(voiceSummary("match", 0.823, true, false), "(voice: match 0.82)");
assert.equal(voiceSummary("no-match", 0.21, true, true), "(voice: no-match 0.21, ignored)");
assert.equal(voiceSummary("unknown", null, true, false), "(voice: unknown)");
assert.equal(voiceSummary("unknown", null, false, false), "(no voiceprint)");
assert.equal(ENROLL_SENTENCES.length, 6);

// voiceGate: what the bridge does with each thing heard (final review fixes I1, I2)
{
  const base = { hasPrint: true, strictness: "normal" as const, score: 0.2 };
  // I2: "stop" always gets through, whoever says it, and doesn't change the request's voice
  for (const answering of [true, false]) {
    const g = voiceGate({ ...base, said: "stop", answering, newRequest: true, voice: "no-match", requestVoice: "match" });
    assert.equal(g.kind, "pass");
    assert.equal(g.requestVoice, "match");
  }
  // I1: a guest's long "yes" is asked again, and their short "yes" that follows can't ride on the owner's request
  const g1 = voiceGate({ ...base, said: "yes", answering: true, newRequest: false, voice: "no-match", requestVoice: "match", category: "delete" });
  assert.equal(g1.kind, "notOwner");
  assert.equal(g1.requestVoice, "no-match");
  const g2 = voiceGate({ ...base, said: "yes", answering: true, newRequest: false, voice: "unknown", requestVoice: g1.requestVoice, category: "delete" });
  assert.equal(g2.kind, "notOwner");
  // ...while the owner's own long "yes" still approves
  assert.equal(voiceGate({ ...base, said: "yes", answering: true, newRequest: false, voice: "match", requestVoice: g1.requestVoice, score: 0.8 }).kind, "pass");
  // I1: a refused request marks the conversation, so a short "yes" to the next card is asked again
  const r = voiceGate({ ...base, said: "other", answering: false, newRequest: true, voice: "no-match", requestVoice: "match" });
  assert.equal(r.kind, "refuse");
  assert.equal(r.requestVoice, "no-match");
  assert.equal(r.note, "(voice: no-match 0.20, ignored)");
  assert.equal(voiceGate({ ...base, said: "yes", answering: true, newRequest: false, voice: "unknown", requestVoice: r.requestVoice }).kind, "notOwner");
  // an accepted new request sets the request's voice and note; an answer to the repeat-back doesn't
  const ok = voiceGate({ ...base, said: "other", answering: false, newRequest: true, voice: "match", requestVoice: "no-match", score: 0.81 });
  assert.deepEqual(ok, { kind: "pass", requestVoice: "match", note: "(voice: match 0.81)" });
  assert.equal(voiceGate({ ...base, said: "yes", answering: false, newRequest: false, voice: "unknown", requestVoice: "match", score: null }).requestVoice, "match");
  // "no" is never checked; Strict's risky "yes" needs a tap; Relaxed and no voiceprint pass everything
  assert.equal(voiceGate({ ...base, strictness: "strict", said: "no", answering: true, newRequest: false, voice: "no-match", requestVoice: "match" }).kind, "pass");
  assert.equal(voiceGate({ ...base, strictness: "strict", said: "yes", answering: true, newRequest: false, voice: "match", requestVoice: "match", category: "pay" }).kind, "needsTap");
  assert.equal(voiceGate({ ...base, strictness: "relaxed", said: "other", answering: false, newRequest: true, voice: "no-match", requestVoice: "match" }).kind, "pass");
  assert.equal(voiceGate({ ...base, hasPrint: false, said: "yes", answering: true, newRequest: false, voice: "unknown", requestVoice: "unknown" }).kind, "pass");
}

// measuring (Plan 6)
assert.equal(heardScoreLabel("match", 0.823), "match 0.82");
assert.equal(heardScoreLabel("no-match", 0.2), "no-match 0.20");
assert.equal(heardScoreLabel("unknown", null), "");
assert.equal(missAudited(false), true, "a wake that heard nothing is logged");
assert.equal(missAudited(true), false, "a follow-up window passing in silence isn't a false wake");

// final review I1: the note on a spoken approval is the voice that decided it, whatever the window
assert.equal(answerNoteFor(true, "no-match", 0.31, true), "(voice: no-match 0.31)", "a fresh 'Hey Chief, stop' during a card");
assert.equal(answerNoteFor(true, "unknown", null, false), "(no voiceprint)");
assert.equal(answerNoteFor(false, "match", 0.82, true), "", "no card awaited: no note to carry over");

console.log("voiceCheck checks passed");
