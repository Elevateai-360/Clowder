// Run: npx esbuild src/host/voice/pushController.check.ts --bundle --platform=node --outfile=node_modules/.cache/pushController.cjs && node node_modules/.cache/pushController.cjs
// A push-to-talk press in the main process: what is sent to the worker, when the mic opens and closes, tap or hold.
import assert from "node:assert/strict";
import { PushController } from "./pushController";
import type { ToWorker } from "./worker";

function make(o: { canPress?: boolean; alive?: boolean } = {}) {
  let clock = 1000;
  const sent: ToWorker[] = [];
  const mic: boolean[] = [];
  const watches: { vks: number[]; onUp: () => void }[] = [];
  let cancels = 0;
  let pushes = 0;
  const state = { canPress: o.canPress ?? true, alive: o.alive ?? true };
  const c = new PushController({
    now: () => clock,
    canPress: () => state.canPress,
    toWorker: (m) => sent.push(m),
    setMic: (on) => mic.push(on),
    keys: {
      get alive() {
        return state.alive;
      },
      watch: (vks, onUp) => watches.push({ vks, onUp }),
      cancel: () => cancels++,
    },
    vks: () => [0x11, 0x12, 0x20],
    onPush: () => pushes++,
  });
  return { c, sent, mic, watches, state, cancels: () => cancels, pushes: () => pushes, tick: (ms: number) => (clock += ms) };
}

// a press: mic on, the worker starts collecting, the page is told, and the release is watched for
{
  const t = make();
  t.c.press();
  assert.deepEqual(t.mic, [true]);
  assert.deepEqual(t.sent, [{ type: "push-start" }]);
  assert.equal(t.pushes(), 1);
  assert.deepEqual(t.watches[0]!.vks, [0x11, 0x12, 0x20]);
  assert.equal(t.c.pushing, true);
  // released after 300 ms: a tap
  t.tick(300);
  t.watches[0]!.onUp();
  assert.deepEqual(t.sent.at(-1), { type: "push-end", hold: false });
  t.c.heardOrNothing();
  assert.deepEqual(t.mic, [true, false]);
  assert.equal(t.c.pushing, false);
}
// released after 900 ms: a hold
{
  const t = make();
  t.c.press();
  t.tick(900);
  t.watches[0]!.onUp();
  assert.deepEqual(t.sent.at(-1), { type: "push-end", hold: true });
}
// pressed again while collecting (Windows repeats a held shortcut): nothing new
{
  const t = make();
  t.c.press();
  t.c.press();
  t.c.press();
  assert.equal(t.sent.length, 1);
  assert.equal(t.pushes(), 1);
}
// can't press (locked, off, engine down): nothing at all
{
  const t = make({ canPress: false });
  t.c.press();
  assert.deepEqual(t.sent, []);
  assert.deepEqual(t.mic, []);
  assert.equal(t.pushes(), 0);
}
// no helper: every press is a tap, ended at once
{
  const t = make({ alive: false });
  t.c.press();
  assert.deepEqual(t.sent, [{ type: "push-start" }, { type: "push-end", hold: false }]);
  assert.equal(t.watches.length, 0);
}
// the helper dies mid-hold: ends like a tap (silence ends it), never a 20 s wait
{
  const t = make();
  t.c.press();
  t.tick(2000);
  t.c.helperExited();
  assert.deepEqual(t.sent.at(-1), { type: "push-end", hold: false });
  t.watches[0]!.onUp(); // a stray late "up" changes nothing
  assert.equal(t.sent.filter((m) => m.type === "push-end").length, 1);
}
// cancelled (lock, mute, settings changed, stop) during a press: the worker drops it, the mic closes
{
  const t = make();
  t.c.press();
  t.c.cancel();
  assert.deepEqual(t.sent.at(-1), { type: "cancel" });
  assert.equal(t.cancels(), 1);
  assert.deepEqual(t.mic, [true, false]);
  assert.equal(t.c.pushing, false);
  t.c.cancel(); // nothing to cancel
  assert.equal(t.sent.length, 2);
}
// the request ended while the keys are still held (the 20 s limit): no new press until they're released
{
  const t = make();
  t.c.press();
  t.tick(20_000);
  t.c.heardOrNothing();
  t.c.press(); // the shortcut repeating
  assert.equal(t.sent.filter((m) => m.type === "push-start").length, 1, "still held: no second request");
  t.watches[0]!.onUp();
  assert.equal(t.sent.filter((m) => m.type === "push-end").length, 0, "nothing to end any more");
  t.c.press();
  assert.equal(t.sent.filter((m) => m.type === "push-start").length, 2, "released, then pressed again: a new request");
}
// no helper: a held shortcut keeps repeating; those repeats never start a second request, even after the first ends
{
  const t = make({ alive: false });
  t.c.press();
  for (let i = 0; i < 30; i++) {
    t.tick(100);
    t.c.press(); // Windows repeating the held shortcut meanwhile
  }
  t.c.heardOrNothing(); // the tap's request ended on silence while the keys are still held
  for (let i = 0; i < 10; i++) {
    t.tick(100);
    t.c.press(); // Windows repeating the held shortcut
  }
  assert.equal(t.sent.filter((m) => m.type === "push-start").length, 1, "repeats start nothing");
  t.tick(800); // released a while ago: a real new press
  t.c.press();
  assert.equal(t.sent.filter((m) => m.type === "push-start").length, 2);
}
// the helper died mid-hold: the repeats that follow don't start another request either
{
  const t = make();
  t.c.press();
  t.tick(500);
  t.c.helperExited();
  t.state.alive = false;
  for (let i = 0; i < 20; i++) {
    t.tick(100);
    t.c.press();
  }
  t.c.heardOrNothing();
  t.tick(100);
  t.c.press();
  assert.equal(t.sent.filter((m) => m.type === "push-start").length, 1);
}
console.log("pushController ok");
