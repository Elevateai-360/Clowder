// Run: npx esbuild src/host/voicePill.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/voicePillHost.cjs && node node_modules/.cache/voicePillHost.cjs
import assert from "node:assert/strict";
import type { PillView } from "../lib/voicePill";
import { PILL_GAP, PillState, pillBounds, validPillView } from "./voicePill";

const working: PillView = { kind: "working", text: "Reading a page…", compact: false };
function make() {
  const shown: (PillView | null)[] = [];
  const timers: { fn: () => void; ms: number; off: boolean }[] = [];
  const active: boolean[] = [];
  const s = new PillState({
    setTimer: (fn, ms) => {
      const t = { fn, ms, off: false };
      timers.push(t);
      return () => void (t.off = true);
    },
    onShow: (v) => shown.push(v),
    onActive: (on) => active.push(on),
  });
  return { s, shown, timers, active, due: () => timers.filter((t) => !t.off) };
}

// the wake shows at once, before the page has said anything
{
  const { s, shown, active } = make();
  s.wake();
  assert.deepEqual(shown, [{ kind: "listening" }]);
  assert.deepEqual(s.shown, { kind: "listening" });
  assert.equal(s.active, true);
  s.page(working);
  s.page(null);
  assert.deepEqual(shown, [{ kind: "listening" }, working, null]);
  assert.deepEqual(active, [true, false]);
}

// the engine is done but the page says nothing (it crashed): gone after 3 s
{
  const { s, shown, due } = make();
  s.wake();
  s.page({ kind: "listening" });
  s.ended();
  assert.deepEqual(due().map((t) => t.ms), [3000]);
  due()[0]!.fn();
  assert.equal(shown.at(-1), null);
  assert.equal(s.active, false);
}

// the page answered in time, or a new wake came: nothing hides it
for (const next of ["page", "wake"] as const) {
  const { s, due } = make();
  s.wake();
  s.ended();
  if (next === "page") s.page(working);
  else s.wake();
  assert.deepEqual(due(), []);
  assert.equal(s.active, true);
}

// nothing on the pill: the engine's "ended" starts no timer
{
  const { s, due } = make();
  s.ended();
  assert.deepEqual(due(), []);
}

// the lock screen hides it, the work behind it still counts, and the latest view comes back
{
  const { s, shown, active } = make();
  s.page({ kind: "thinking", text: "x" });
  s.locked(true);
  assert.equal(shown.at(-1), null);
  assert.equal(s.shown, null);
  assert.equal(s.active, true);
  s.page(working);
  assert.equal(shown.at(-1), null);
  s.locked(false);
  assert.deepEqual(shown.at(-1), working);
  assert.deepEqual(active, [true]);
}

// bottom centre, above the taskbar; above the take-over banner when that shows
{
  const area = { x: -1920, y: 40, width: 1920, height: 1000 };
  const b = pillBounds(area, false);
  assert.equal(b.x + b.width / 2, -960);
  assert.equal(b.y + b.height, 1040 - PILL_GAP);
  assert.equal(PILL_GAP, 16);
  const up = pillBounds(area, true);
  assert.ok(up.y + up.height <= 1040 - 16 - 84 - 8);
  assert.equal(up.x, b.x);
  // a narrow screen: never wider than it
  const small = pillBounds({ x: 0, y: 0, width: 400, height: 600 }, false);
  assert.ok(small.x >= 0 && small.x + small.width <= 400);
}
// what the page sends is checked
assert.deepEqual(validPillView({ kind: "working", text: "x", compact: true, extra: 1 }), { kind: "working", text: "x", compact: true });
assert.deepEqual(validPillView({ kind: "yourTurn" }), { kind: "yourTurn" });
for (const bad of [null, "x", {}, { kind: "thinking" }, { kind: "nope", text: "x" }]) assert.equal(validPillView(bad), null);
// the request was heard and the cloud is working out the words: not "Listening…" any more, and Stop works
{
  const { s, shown, due } = make();
  s.wake();
  s.understanding();
  assert.deepEqual(shown.at(-1), { kind: "working", text: "Understanding…", compact: false });
  assert.equal(due().length, 0, "stays up while the cloud is out");
  s.ended(); // the words arrived and went to the page
  assert.equal(due().length, 1, "then the usual wait for the page");
}
// stopped before it was heard: nothing to show
{
  const { s, shown } = make();
  s.understanding();
  assert.deepEqual(shown, [], "no conversation under way: the pill stays hidden");
}
console.log("voicePill host checks passed");
