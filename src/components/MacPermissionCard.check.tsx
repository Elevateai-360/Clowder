/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { MacPermissionCard } from "./MacPermissionCard";

const noop = () => undefined;
const render = (trust: { accessibility: boolean; inputMonitoring: boolean; screenRecording: boolean } | null, needInput: boolean) =>
  renderToStaticMarkup(<MacPermissionCard trust={trust} needInput={needInput} onOpen={noop} />);

const TITLE = "Allow Clowder to use your other apps";
const BODY = "Clowder reads other apps&#x27; buttons and fields as text to click and type for you.";
const NOTE = "After an update, macOS may ask again: switch Clowder off and on in the list.";
const SECOND = "Allow Esc twice to stop agents";

// not granted: title, body, button, note
const a = render({ accessibility: false, inputMonitoring: true, screenRecording: true }, false);
assert.ok(a.includes(TITLE), "title");
assert.ok(a.includes(BODY), "body");
assert.ok(a.includes("Open System Settings"), "button");
assert.ok(a.includes(NOTE), "note");
assert.ok(!a.includes(SECOND), "no second card when not needed");

// granted: nothing
assert.equal(render({ accessibility: true, inputMonitoring: true, screenRecording: true }, false), "");
assert.equal(render({ accessibility: true, inputMonitoring: false, screenRecording: true }, false), "");
// unknown yet: nothing
assert.equal(render(null, true), "");

// input needed and missing: second card
const b = render({ accessibility: true, inputMonitoring: false, screenRecording: true }, true);
assert.ok(b.includes(SECOND), "second title");
assert.ok(b.includes("So pressing Esc twice in any app stops what an agent is doing."));
assert.ok(!b.includes(TITLE), "first card hidden once granted");
// both missing: both cards
const c = render({ accessibility: false, inputMonitoring: false, screenRecording: true }, true);
assert.ok(c.includes(TITLE) && c.includes(SECOND));
// input granted: no second card
assert.ok(!render({ accessibility: false, inputMonitoring: true, screenRecording: true }, true).includes(SECOND));

// Screen Recording row: shown only when missing
const SHOT = "Allow Clowder to see your screen";
const d = render({ accessibility: true, inputMonitoring: true, screenRecording: false }, false);
assert.ok(d.includes(SHOT), "screen recording title");
assert.ok(d.includes("Open System Settings"), "screen recording button");
assert.ok(!d.includes(TITLE), "accessibility row hidden when granted");
assert.equal(render({ accessibility: true, inputMonitoring: true, screenRecording: true }, true), "", "all three granted: nothing");
assert.ok(!render({ accessibility: true, inputMonitoring: true, screenRecording: true }, false).includes(SHOT));
assert.ok(render({ accessibility: false, inputMonitoring: true, screenRecording: false }, false).indexOf(TITLE) < render({ accessibility: false, inputMonitoring: true, screenRecording: false }, false).indexOf(SHOT), "after Accessibility row");
console.log("MacPermissionCard ok");
