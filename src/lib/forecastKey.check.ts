// Run: bash .superpowers/all.sh forecastKey
// The cost forecast redraws when a run thread starts, gets a message or finishes, not on every streamed word.
import assert from "node:assert/strict";
import type { Thread } from "../types";
import { forecastThreadsKey } from "./costForecast";

const msg = (text: string, streaming = false) => ({ id: "m1", author: "bot", at: 1, body: { kind: "text", text }, streaming });
const threads = (m: object[]) => ({ t1: { id: "t1", botId: "b", title: "⏱ x", at: 1, status: "active", messages: m } as unknown as Thread });
const k0 = forecastThreadsKey(threads([msg("he", true)]));
assert.equal(forecastThreadsKey(threads([msg("hello there", true)])), k0, "streamed words don't change it");
assert.notEqual(forecastThreadsKey(threads([msg("hello there")])), k0, "finishing changes it");
assert.notEqual(forecastThreadsKey(threads([msg("a"), msg("b", true)])), k0, "a new message changes it");
assert.notEqual(forecastThreadsKey({ ...threads([msg("he", true)]), t2: { id: "t2", botId: "b", title: "x", at: 2, status: "active", messages: [] } as unknown as Thread }), k0, "a new thread changes it");
console.log("forecastKey checks passed");
