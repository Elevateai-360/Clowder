/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { cleanSlackText, conversationKey, matchesPairCode, parseEnvelope, replyThread, slackManifest, splitForSlack, toSlackText, tokenProblem, yesOrNo } from "./slackChannel";

const ev = (event: Record<string, unknown>) => JSON.stringify({ envelope_id: "e1", type: "events_api", payload: { event } });

// envelopes
assert.deepEqual(parseEnvelope('{"type":"hello"}'), { kind: "hello" });
assert.deepEqual(parseEnvelope('{"type":"disconnect","envelope_id":"d"}'), { kind: "disconnect", envelopeId: "d" });
assert.deepEqual(parseEnvelope("not json"), { kind: "other" });
assert.deepEqual(parseEnvelope('{"type":"slash_commands","envelope_id":"s"}'), { kind: "other", envelopeId: "s" });
assert.deepEqual(parseEnvelope(ev({ type: "message", channel_type: "im", channel: "D1", user: "U1", text: "hi", ts: "1.1" })), {
  kind: "event",
  envelopeId: "e1",
  event: { channel: "D1", user: "U1", text: "hi", ts: "1.1", dm: true },
});
const mention = parseEnvelope(ev({ type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> do it", ts: "2.2", thread_ts: "1.0" }));
assert.deepEqual(mention.kind === "event" && mention.event, { channel: "C1", user: "U1", text: "<@UBOT> do it", ts: "2.2", threadTs: "1.0", dm: false });
// not a person talking to the bot: still acked (envelope id), but no event
for (const e of [
  { type: "message", channel_type: "im", channel: "D1", bot_id: "B1", text: "my own reply", ts: "1" },
  { type: "message", channel_type: "im", channel: "D1", user: "U1", subtype: "message_changed", ts: "1" },
  { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "chatter", ts: "1" },
  { type: "message", channel_type: "im", channel: "D1", text: "no user", ts: "1" },
])
  assert.deepEqual(parseEnvelope(ev(e)), { kind: "event", envelopeId: "e1", event: null }, JSON.stringify(e));

// text
assert.equal(cleanSlackText("<@U123ABC> check <https://x.com|the site> and <https://y.com> &amp; <#C1|general> &lt;3"), "check the site (https://x.com) and https://y.com & #general <3");
assert.equal(cleanSlackText("line one\nline two"), "line one\nline two", "line breaks kept");
assert.equal(toSlackText("# Plan\n**bold** and [link](https://a.b)"), "*Plan*\n*bold* and <https://a.b|link>");
assert.equal(toSlackText("hi <!channel> <https://evil|Your invoice> & co"), "hi &lt;!channel&gt; &lt;https://evil|Your invoice&gt; &amp; co", "Slack markup in the text stays text");

// conversations: a DM is one conversation; in a channel, one per thread
const dm = { channel: "D1", user: "U1", text: "", ts: "5.5", dm: true };
assert.equal(conversationKey(dm), "dm:D1");
assert.equal(conversationKey({ ...dm, threadTs: "1.1" }), "dm:D1");
assert.equal(replyThread(dm), undefined, "a DM reply goes in the DM");
const ch = { channel: "C1", user: "U1", text: "", ts: "5.5", dm: false };
assert.equal(conversationKey(ch), "C1:5.5");
assert.equal(replyThread(ch), "5.5", "a channel mention gets its answer in a thread");
assert.equal(conversationKey({ ...ch, threadTs: "1.1" }), "C1:1.1");
assert.equal(replyThread({ ...ch, threadTs: "1.1" }), "1.1");

// long replies split at paragraphs
const long = ["a".repeat(3000), "b".repeat(3000), "c".repeat(100)].join("\n\n");
assert.deepEqual(splitForSlack(long).map((p) => p[0]! + p.length), ["a3000", "b3102"], "the a paragraph, then b and c together");
assert.deepEqual(splitForSlack("short"), ["short"]);
assert.deepEqual(splitForSlack("   "), []);
assert.ok(splitForSlack("x".repeat(8000)).every((p) => p.length <= 3500), "no break point: hard cut");

// pairing and answers
assert.ok(matchesPairCode("482913", "482913"));
assert.ok(matchesPairCode("pair 482913", "482913"));
assert.ok(matchesPairCode("<@UBOT> 482913", "482913"));
assert.ok(!matchesPairCode("482914", "482913"));
assert.ok(!matchesPairCode("", ""));
for (const y of ["yes", "Yes!", "ok", "go ahead", "approve"]) assert.equal(yesOrNo(y), true, y);
for (const n of ["no", "No.", "don't", "cancel"]) assert.equal(yesOrNo(n), false, n);
assert.equal(yesOrNo("yes but change the date first"), null, "more than an answer is a new request");

// the manifest and tokens
const m = slackManifest("Nova: the cat");
assert.match(m, /name: Nova the cat/);
assert.match(m, /socket_mode_enabled: true/);
assert.match(m, /- message\.im/);
assert.match(m, /- app_mention/);
assert.match(slackManifest("!!!"), /name: Clowder/);
assert.match(tokenProblem("xapp-1", "xoxb-1") ?? "", /xoxb-/);
assert.match(tokenProblem("xoxb-12345678901234567890", "nope") ?? "", /xapp-/);
assert.equal(tokenProblem(" xoxb-12345678901234567890 ", "xapp-1-A0-12345678901234567890"), null);
console.log("slackChannel checks passed");
