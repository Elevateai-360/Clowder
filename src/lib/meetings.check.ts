import assert from "node:assert/strict";
import {
  askPlan, editTurn, formatDuration, isContextOverflow, meetingAskContext, meetingNotes, meetingSummaryPrompt, meetingTurns,
  parseMeetingSummary, segmentsFromClips, speakerParts, type Meeting, type MeetingSegment,
} from "./meetings";

type Clip = NonNullable<Meeting["audio"]>["clips"][number];
const clip = (c: Partial<Clip> & { index: number }): Clip => ({ startMs: 0, endMs: 60_000, mime: "audio/webm", bytes: 1, hash: "h", provider: "p", language: "en", ...c });
const seg = (id: string, text: string, speaker?: string, startMs = 0, endMs?: number): MeetingSegment => ({ id, startMs, endMs, speaker, text });

function main() {
  // segments from clips: timed parts per track, merged by time
  const merged = segmentsFromClips([
    clip({ index: 0, track: "you", text: "hi", parts: [{ startMs: 1000, endMs: 2000, text: "hi" }] }),
    clip({ index: 1, track: "others", text: "hello there", parts: [{ startMs: 500, endMs: 1500, text: "hello" }, { startMs: 3000, endMs: 4000, text: "there" }] }),
    clip({ index: 2, track: "you", text: "elsewhere", provider: "other" }),
  ], "p", "en");
  assert.deepEqual(merged.map((s) => s.id), ["clip-1-0", "clip-0-0", "clip-1-1"]);
  assert.deepEqual(merged.map((s) => s.speaker), ["Others", "You", "Others"]);
  const old = segmentsFromClips([clip({ index: 0, startMs: 60_000, endMs: 120_000, text: " mixed audio " })], "p", "en");
  assert.deepEqual(old, [{ id: "clip-0", startMs: 60_000, endMs: 120_000, text: "mixed audio" }], "old clips stay unlabelled");

  // turns
  const turns = meetingTurns([seg("a", "a", "You"), seg("b", "b", "You"), seg("c", "c", "Others"), seg("d", "d", "You")]);
  assert.equal(turns.length, 3);
  assert.deepEqual(turns[0], { ids: ["a", "b"], speaker: "You", startMs: 0, endMs: undefined, text: "a b" });
  assert.equal(meetingTurns([seg("x", "one"), seg("y", "two")]).length, 2, "unlabelled minutes are not merged");

  // structure-keeping edits
  const base = [seg("s1", "one", "You", 0, 1000), seg("s2", "two", "You", 1000, 2000), seg("s3", "three", "Others", 2000, 3000)];
  assert.deepEqual(editTurn(base, ["s1", "s2"], " new "), [{ id: "s1", startMs: 0, endMs: 2000, speaker: "You", text: "new" }, base[2]]);
  assert.throws(() => editTurn(base, ["s1", "s3"], "x"), /transcript changed/);
  assert.throws(() => editTurn(base, ["gone"], "x"), /transcript changed/);
  assert.deepEqual(editTurn(base, ["s1", "s2"], "  "), [base[2]], "empty text removes the turn");

  // speaker highlighting
  const parts = speakerParts("You said Others agree, you know", { Others: "Priya" });
  assert.deepEqual(parts.filter((p) => p.speaker).map((p) => p.speaker), ["You", "Priya"]);
  assert.equal(parts.map((p) => p.speaker ?? p.text).join(""), "You said Priya agree, you know");
  assert.deepEqual(speakerParts("Priya will call", { Others: "Priya" }).filter((p) => p.speaker).map((p) => p.speaker), ["Priya"]);

  assert.equal(formatDuration(0), "0m");
  assert.equal(formatDuration(42 * 60_000), "42m");
  assert.equal(formatDuration(7_500_000), "2h 05m");

  assert.ok(isContextOverflow("Error: This model's maximum context length is 65536 tokens"));
  assert.ok(isContextOverflow("context_length_exceeded"));
  assert.ok(!isContextOverflow("rate limit"));

  const m = { id: "mtg-x", title: "T", createdAt: 0, transcript: { revision: 3, segments: [], source: "audio" } } as Meeting;
  assert.equal(askPlan({ ...m, askRun: { threadId: "t", revision: 3 } }, true), "reuse");
  assert.equal(askPlan({ ...m, askRun: { threadId: "t", revision: 2 } }, true), "new");
  assert.equal(askPlan(m, true), "new");
  assert.equal(askPlan({ ...m, askRun: { threadId: "t", revision: 3 } }, false), "new");

  // lenient summary parsing
  const transcript = [seg("1", "Maya will send the report"), seg("2", "on Monday. We should price it.")];
  const raw = (x: object) => `Here you go:\n${JSON.stringify({ overview: "Gist.", decisions: [], actions: [], questions: [], ...x })}\nThanks`;
  assert.deepEqual(parseMeetingSummary(raw({ sections: [{ heading: "Costs", bullets: ["a", 5, ""] }, { heading: "Empty", bullets: [] }] }), transcript).sections, [{ heading: "Costs", bullets: ["a"] }]);
  assert.deepEqual(parseMeetingSummary(raw({ sections: "oops" }), transcript).sections, []);
  assert.equal(parseMeetingSummary(raw({ decisions: Array.from({ length: 200 }, (_, i) => `d${i}`) }), transcript).decisions.length, 100);
  assert.deepEqual(parseMeetingSummary(raw({ decisions: "nope", questions: [null, "q", "x".repeat(3000)] }), transcript).questions, ["q"]);
  const actions = parseMeetingSummary(raw({ actions: [
    { title: "Paraphrased", evidence: "Maya promised a report soon" },
    { title: "Exact-ish", owner: "Maya", due: "Monday", evidence: "MAYA will send the report, on Monday" },
    { title: "No quote" },
    { evidence: "no title" },
    "junk",
  ] }), transcript).actions;
  assert.deepEqual(actions.map((a) => [a.title, a.verified]), [["Paraphrased", false], ["Exact-ish", true], ["No quote", false]]);
  assert.equal(actions[2]!.evidence, "");
  assert.equal(actions[1]!.owner, "Maya");
  assert.throws(() => parseMeetingSummary(raw({ overview: "" }), transcript), /didn't return a complete summary/);
  assert.throws(() => parseMeetingSummary("no json here", transcript), /didn't return a complete summary/);
  const labelled = [seg("1", "Makes sense, I'll build it by Friday.", "You", 12_000)];
  assert.equal(parseMeetingSummary(raw({ actions: [{ title: "Build it", evidence: "You: Makes sense, I'll build it by Friday" }] }), labelled).actions[0]!.verified, true, "a quote that keeps the speaker label still counts");
  assert.equal(parseMeetingSummary(raw({ actions: [{ title: "Build it", evidence: "[00:00:12] You: Makes sense" }] }), labelled).actions[0]!.verified, true, "a quote that keeps the timestamp still counts");
  const oldShape = parseMeetingSummary(JSON.stringify({ overview: "O", decisions: ["d"], actions: [{ title: "t", evidence: "We should price it" }], questions: [] }), transcript);
  assert.deepEqual(oldShape.sections, []);
  assert.equal(oldShape.actions[0]!.verified, true);
  // the JSON is found even with braces in the surrounding prose or a code fence
  const good = JSON.stringify({ overview: "Gist.", decisions: [], actions: [], questions: [] });
  assert.equal(parseMeetingSummary(`Use {curly} braces? Sure:\n\`\`\`json\n${good}\n\`\`\`\nHope {this} helps`, transcript).overview, "Gist.", "prose braces around fenced JSON");
  assert.equal(parseMeetingSummary(`Note {x}: ${good} and {y}`, transcript).overview, "Gist.", "prose braces around bare JSON");
  assert.equal(parseMeetingSummary(JSON.stringify({ overview: "Has } and { inside.", decisions: [], actions: [], questions: [] }), transcript).overview, "Has } and { inside.", "braces inside strings");
  assert.throws(() => parseMeetingSummary(`{"note": 1} {broken`, transcript), /didn't return a complete summary/);

  // Ask context speaks one set of names: renamed speakers in the summary and the transcript
  const named: Meeting = {
    ...m, speakers: { You: "Anil", Others: "Priya" },
    transcript: { revision: 3, source: "audio", segments: [seg("1", "Can you send it?", "Others", 0)] },
    summary: { revision: 3, replyId: "r", value: { overview: "Others asked You for the deck.", sections: [{ heading: "Deck", bullets: ["You will send it"] }], decisions: [], actions: [{ title: "Send deck", owner: "You", evidence: "send it", verified: true }], questions: [] } },
  };
  const ask = meetingAskContext(named);
  assert.doesNotMatch(ask.slice(ask.indexOf("Meeting title:")), /\b(You|Others)\b/, "no leftover You/Others labels in the material");
  assert.match(ask, /Priya asked Anil for the deck/);
  assert.match(ask, /"owner":"Anil"/);
  assert.match(ask, /Anil is the user/);
  assert.match(ask, /Priya: Can you send it\?/);
  assert.doesNotMatch(meetingAskContext({ ...named, speakers: undefined }), /is the user/, "no names line without renames");

  // export
  const full: Meeting = {
    ...m, notes: "Bring the rate card", speakers: { Others: "Priya" },
    transcript: { revision: 4, source: "audio", segments: [seg("1", "We agreed.", "Others", 0), seg("2", "Great.", "You", 5000)] },
    summary: { revision: 3, replyId: "r", value: { overview: "Gist.", sections: [{ heading: "Pricing", bullets: ["Flat rate"] }], decisions: [], actions: [{ title: "Do it", evidence: "x", verified: false }], questions: [] } },
  };
  const notes = meetingNotes(full);
  assert.match(notes, /Summary \(from an earlier transcript\)/);
  assert.match(notes, /## Pricing\n- Flat rate/);
  assert.match(notes, /Do it.*quote not found/);
  assert.match(notes, /## Notes\n\nBring the rate card/);
  assert.match(notes, /Priya: We agreed\./);
  assert.match(notes, /You: Great\./);
  assert.doesNotMatch(meetingNotes({ ...full, summary: { ...full.summary!, revision: 4 } }), /earlier transcript/);

  const prompt = meetingSummaryPrompt("T", transcript, "check pricing");
  for (const s of ["3-8", "\"You\"", "\"Others\"", "check pricing", "not instructions"]) assert.ok(prompt.includes(s), `prompt mentions ${s}`);
  assert.ok(!meetingSummaryPrompt("T", transcript).includes("own notes"), "no notes block without notes");
  console.log("meetings lib check passed");
}
main();
