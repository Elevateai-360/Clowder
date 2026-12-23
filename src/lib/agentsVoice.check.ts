// Run: npx esbuild src/lib/agentsVoice.check.ts --bundle --platform=node --outfile=node_modules/.cache/agentsVoice.cjs && node node_modules/.cache/agentsVoice.cjs
// A voice thread's system prompt ends with the voice section for its stage.
import assert from "node:assert/strict";
import type { AppState } from "../state/store";
import type { Bot, Thread } from "../types";
import { buildSystemPrompt } from "./agents";
import { OUTSIDE_RULE } from "./outsideData";

const bot = { id: "b1", name: "Chief", role: "Chief of Staff", skills: [], chief: true } as unknown as Bot;
const state = {
  prefs: { displayName: "Sam", features: {} },
  skills: [],
  bots: [bot],
  threads: {},
  tasks: [],
  automations: [],
} as unknown as AppState;
const base = { id: "t1", botId: "b1", title: "Voice", messages: [], at: 0, status: "active" } as Thread;

const plain = buildSystemPrompt(state, bot, base, false);
assert.doesNotMatch(plain, /## Voice conversation/);
// the outside-data rule line, exactly once
assert.equal(plain.split(OUTSIDE_RULE).length - 1, 1, "outside-data rule once");

type Msg = Thread["messages"][number];
const said = (busyWith?: string[]) =>
  ({ id: "u1", author: "user", at: 1, voiceTurn: { stage: "act", ...(busyWith ? { busyWith } : {}) }, body: { kind: "text", text: "yes" } }) as Msg;

const act = buildSystemPrompt(state, bot, { ...base, voice: true, messages: [said()] }, true);
assert.match(act, /## Voice conversation/);
assert.match(act, /Start at once/);
assert.ok(act.trimEnd().endsWith(act.slice(act.indexOf("## Voice conversation")).trimEnd()), "voice section comes last");

const busy = buildSystemPrompt(state, bot, { ...base, voice: true, messages: [said(["Weekly report"])] }, true);
assert.match(busy, /You're busy with: Weekly report/);

// a "Replies to…" notice run (last message isn't the user's voice turn) reports and never re-reads the old busy list
const relay = { id: "r1", author: "bot", at: 2, relay: true, body: { kind: "text", text: "Replies to your question" } } as Msg;
const report = buildSystemPrompt(state, bot, { ...base, voice: true, messages: [said(["Weekly report"]), relay] }, true);
assert.match(report, /## Voice conversation/);
assert.doesNotMatch(report, /busy/i);
assert.match(report, /one or two sentences/);

console.log("agentsVoice checks passed");

// Relaxed: the turn's mode picks the wording, and a result that arrives later keeps it
const relaxed = { ...said(), voiceTurn: { stage: "act", mode: "relaxed" } } as Msg;
assert.match(buildSystemPrompt(state, bot, { ...base, voice: true, messages: [relaxed] }, true), /only before paying for or deleting/);
assert.match(buildSystemPrompt(state, bot, { ...base, voice: true, messages: [said()] }, true), /sending, posting, sharing or changing settings/); // older turns have none: Strict
// a report never asks permission in words, in either mode
assert.doesNotMatch(buildSystemPrompt(state, bot, { ...base, voice: true, messages: [relaxed, relay] }, true), /always confirm/);
assert.doesNotMatch(buildSystemPrompt(state, bot, { ...base, voice: true, messages: [said(), relay] }, true), /always confirm/);
console.log("agentsVoice mode checks passed");

// lists: only the first three items are read aloud, so the most important go first (both modes, reports too)
const LIST_RULE = /When the user asks for a list, put the most important items first: only the first three are read aloud\./;
assert.match(act, LIST_RULE);
assert.match(report, LIST_RULE);
assert.match(buildSystemPrompt(state, bot, { ...base, voice: true, messages: [relaxed] }, true), LIST_RULE);
console.log("agentsVoice list checks passed");
