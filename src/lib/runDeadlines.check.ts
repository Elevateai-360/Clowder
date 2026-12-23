// Time limits counted on a short tick (sleep doesn't count) and the one-minute force after Stop, on a fake clock.
import assert from "node:assert/strict";
import { countWork, createStopWatch, FORCE_AFTER, MAX_STEP, startWork } from "./runDeadlines";

// a budget used up by awake ticks
{
  const w = startWork(5 * 60_000, 0);
  let t = 0;
  let expired = false;
  for (let i = 0; i < 9; i++) expired = countWork(w, (t += 30_000));
  assert.equal(expired, false, "4.5 minutes of a 5-minute budget");
  assert.equal(countWork(w, (t += 30_000)), true, "5 minutes: used up");
}

// a sleep between two ticks counts as one step at most
{
  const w = startWork(5 * 60_000, 0);
  assert.equal(countWork(w, 30_000), false);
  assert.equal(countWork(w, 30_000 + 3 * 3_600_000), false, "three hours asleep");
  assert.equal(w.used, 30_000 + MAX_STEP);
  // the clock going backwards (a time change) adds nothing
  assert.equal(countWork(w, 1_000), false);
  assert.equal(w.used, 30_000 + MAX_STEP);
}

// Stop, then forced off two minutes later if the run is still going
{
  assert.equal(FORCE_AFTER, 120_000);
  let now = 1_000;
  const live = new Set(["a", "b"]);
  const forced: string[] = [];
  const watch = createStopWatch({ now: () => now, isLive: (id) => live.has(id), force: (id) => (forced.push(id), live.delete(id)) });
  watch.stopped("a");
  watch.stopped("b");
  now += 30_000;
  assert.deepEqual(watch.check(), [], "30 s: still waiting");
  watch.stopped("a"); // a second Stop doesn't restart the count
  live.delete("b"); // b ended on its own
  now += 60_000;
  assert.deepEqual(watch.check(), [], "90 s: still waiting");
  assert.ok(watch.isPending("a") && !watch.isPending("b"));
  now += 30_000;
  assert.deepEqual(watch.check(), ["a"], "two minutes after Stop");
  assert.deepEqual(forced, ["a"]);
  assert.equal(watch.pending(), 0);
}

// a Stop sent just before a sleep isn't forced on the first tick after waking
{
  let now = 0;
  const forced: string[] = [];
  const watch = createStopWatch({ now: () => now, isLive: () => true, force: (id) => forced.push(id) });
  watch.stopped("r");
  now += 20_000;
  watch.check();
  now += 8 * 3_600_000; // asleep: counts as one minute at most
  watch.check();
  assert.deepEqual(forced, [], "80 s counted of 120");
  now += 30_000;
  watch.check();
  assert.deepEqual(forced, [], "110 s");
  now += 30_000;
  watch.check();
  assert.deepEqual(forced, ["r"]);
}

console.log("runDeadlines checks passed");
