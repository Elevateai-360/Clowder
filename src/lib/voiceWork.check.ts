// Run: npx esbuild src/lib/voiceWork.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceWork.cjs && node node_modules/.cache/voiceWork.cjs
import assert from "node:assert/strict";
import type { Message, QueuedItem, Thread } from "../types";
import { isVoiceCard, planVoiceStop, voiceFromOf, voiceRunKind, voiceWork } from "./voiceWork";

const thread = (id: string, o: Partial<Thread> = {}): Thread => ({ id, botId: "b", title: id, messages: [], at: 0, status: "active", ...o });
const reply = (id: string, voiceFrom?: string): Message => ({ id, author: "bot", at: 1, runId: `run-${id}`, voiceFrom, body: { kind: "text", text: "" } });
const queued = (text: string, o: Partial<QueuedItem> = {}): QueuedItem => ({ id: text, text, at: 1, kind: "notice", depth: 1, ...o });
const card: Message = { id: "c", author: "system", at: 1, body: { kind: "approval", botId: "b", action: "web.fetch", summary: "x", status: "pending" } };

const v = thread("v", { voice: true });
const asked = thread("asked", { voiceFrom: "v", originCardId: "c1", origin: { botId: "b", threadId: "v" } });
const askedAgain = thread("asked-again", { voiceFrom: "v", originCardId: "c2", origin: { botId: "b", threadId: "asked" } });
const told = thread("told", { messages: [reply("r1"), reply("r2", "v")] });
const plain = thread("plain", { messages: [reply("r3")] });
const otherVoice = thread("other", { voiceFrom: "v2" });

assert.equal(voiceRunKind(v), "chief");
assert.equal(voiceRunKind(asked), "teammate");
assert.equal(voiceRunKind(plain), undefined);
assert.equal(voiceRunKind(plain, "v"), "teammate"); // reached with @tell: this run only
assert.equal(voiceRunKind(v, "v"), "chief");
assert.equal(voiceFromOf(v), "v");
assert.equal(voiceFromOf(asked), "v"); // passed on to its own asks and tells
assert.equal(voiceFromOf(plain), undefined);
assert.equal(voiceFromOf(plain, { voiceFrom: "v" }), "v");
assert.equal(voiceFromOf(plain, {}), undefined);

const threads = Object.fromEntries([v, asked, askedAgain, told, plain, otherVoice].map((t) => [t.id, t]));
assert.deepEqual(voiceWork(threads, () => true, "v").sort(), ["asked", "asked-again", "told", "v"]);
assert.deepEqual(voiceWork(threads, () => false, "v"), []);
// the told thread went on to the user's own message: its latest reply has no mark
assert.deepEqual(voiceWork({ told: { ...told, messages: [reply("r2", "v"), reply("r4")] } }, () => true, "v"), []);
// waiting counts too, but not in a queue that is paused: nothing would ever happen
const waiting = thread("waiting", { queue: [queued("mine", { kind: "user" }), queued("told", { voiceFrom: "v" })] });
assert.deepEqual(voiceWork({ waiting }, () => false, "v"), ["waiting"]);
assert.deepEqual(voiceWork({ waiting: { ...waiting, queuePaused: true } }, () => false, "v"), []);
assert.deepEqual(voiceWork({ waiting: { ...waiting, queue: waiting.queue!.slice(0, 1) } }, () => false, "v"), []);
assert.deepEqual(voiceWork({ v: { ...v, queue: [queued("next", { kind: "user", voiceTurn: { stage: "act" } })] } }, () => false, "v"), ["v"]);

assert.equal(isVoiceCard(told, { ...card, voiceFrom: "v" }, "v"), true);
assert.equal(isVoiceCard(told, card, "v"), false);
assert.equal(isVoiceCard(v, card, "v"), true);
assert.equal(isVoiceCard(askedAgain, card, "v"), true);
assert.equal(isVoiceCard(otherVoice, card, "v"), false);
assert.equal(isVoiceCard(v, reply("r"), "v"), false);
console.log("voiceWork checks passed");

// "stop": everything the request started ends, and nothing the user typed is lost
{
  const mine = queued("my own question", { kind: "user" });
  const all: Record<string, Thread> = {
    v: { ...v, queue: [queued("next", { kind: "user", voiceTurn: { stage: "act" } }), queued("replies", { voiceFrom: "v" })] },
    asked,
    "asked-again": askedAgain,
    told: { ...told, queue: [queued("from voice", { voiceFrom: "v" }), mine] },
    plain: { ...plain, queue: [mine] },
    other: { ...otherVoice, originCardId: "c9" },
  };
  const p = planVoiceStop(all, () => true, "v");
  assert.deepEqual(p.stop.sort(), ["asked", "asked-again", "told", "v"]);
  assert.deepEqual(p.cancel.sort(), ["asked", "asked-again"]); // have an open hand-off card
  assert.deepEqual(p.queues.told!.map((q) => q.text), ["my own question"]);
  assert.deepEqual(p.queues.v, []);
  for (const id of ["plain", "other"]) assert.ok(!p.stop.includes(id) && !p.cancel.includes(id) && !(id in p.queues), id);

  // nothing runs, but a hand-off is still open and a queue still holds its message
  const idle = planVoiceStop(all, () => false, "v");
  assert.deepEqual(idle.stop, []);
  assert.deepEqual(idle.cancel.sort(), ["asked", "asked-again"]);
  assert.deepEqual(idle.queues.told!.map((q) => q.text), ["my own question"]);

  // the teammate has moved on to the user's own message: that run goes on
  const moved = planVoiceStop({ told: { ...told, messages: [reply("r2", "v"), reply("r4")] } }, () => true, "v");
  assert.deepEqual(moved, { stop: [], cancel: [], queues: {} });
}
console.log("voiceWork stop checks passed");

{
  // the request the voice risk judge sees: in Strict, the repeated-back request plus the "yes", never "yes" alone
  const { spokenRequest } = await import("./voiceWork");
  const u = (text: string, stage?: "restate" | "act") => ({ id: text, author: "user", at: 0, ...(stage ? { voiceTurn: { stage } } : {}), body: { kind: "text", text } }) as never;
  const b = (text: string) => ({ id: text, author: "bot", at: 0, body: { kind: "text", text } }) as never;
  assert.equal(spokenRequest([u("search for flights", "act")]), "search for flights", "Relaxed: the request itself");
  assert.equal(spokenRequest([u("message Sam I'm late", "restate"), b("Shall I message Sam?"), u("yes", "act")]), 'message Sam I\'m late (then said: "yes")', "Strict: the request and the yes");
  assert.equal(spokenRequest([b("hi")]), "", "nothing said");
}
