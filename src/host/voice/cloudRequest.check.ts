/** Run: esbuild this file (bundle, platform=node) to node_modules/.cache, then node it. */
import assert from "node:assert/strict";
import { requestText, stripCloudWake } from "./cloudRequest";

// Whisper spells the wake phrase its own way (2026-12-18 measurement)
assert.equal(stripCloudWake("Hey Ceef, stop."), "stop.");
assert.equal(stripCloudWake("I, Cheef, book a table for 4 people on Friday."), "book a table for 4 people on Friday.");
assert.equal(stripCloudWake("Hey Chish, go back."), "go back.");
assert.equal(stripCloudWake("Hey Chief, open Gmail."), "open Gmail.");
assert.equal(stripCloudWake("Hey, chief. Find the presentation."), "Find the presentation.");
assert.equal(stripCloudWake("Hi Charlie, call me"), "Hi Charlie, call me", "a real name stays");
assert.equal(stripCloudWake("What time is it?"), "What time is it?", "no wake phrase at all");

// the cloud text wins when it has a request
assert.deepEqual(requestText("open not pad", { text: "Hey Chief, open Notepad." }, false), { text: "open Notepad.", used: "cloud" });
// …and the PC's text is used when it doesn't
assert.deepEqual(requestText("open Notepad", { error: "timeout" }, false), { text: "open Notepad", used: "local", why: "timeout" });
assert.deepEqual(requestText("open Notepad", { text: "" }, false), { text: "open Notepad", used: "local", why: "empty" });
assert.deepEqual(requestText("open Notepad", { text: "Hey Ceef." }, false), { text: "open Notepad", used: "local", why: "only the wake phrase" });
assert.deepEqual(requestText("open Notepad", {}, false), { text: "open Notepad", used: "local", why: "empty" });
// a reply without a wake phrase is kept whole
assert.deepEqual(requestText("sounds good", { text: "Sounds good, send it." }, true), { text: "Sounds good, send it.", used: "cloud" });
// a reply that calls the Chief again in Whisper's spelling (live, 2026-12-18): the wake phrase goes
assert.deepEqual(requestText("can you open the notepad", { text: "Hey Ceef, can you open the notepad and type hello?" }, true), { text: "can you open the notepad and type hello?", used: "cloud" });

// a reply that calls the wake word again: the wake phrase goes, as on this PC ("Hey Chief, no" must decline)
assert.deepEqual(requestText("no", { text: "Hey Chief, no." }, true), { text: "no.", used: "cloud" });
// a wake spelling it doesn't know: this PC's words, not "Hey Keith, stop."
assert.deepEqual(requestText("stop", { text: "Hey Keith, stop." }, false), { text: "stop", used: "local", why: "wake phrase not found" });

console.log("cloudRequest ok");
