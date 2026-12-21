// Run: bash .superpowers/all.sh followAlong
// Follow along: the ring's timing per setting, the pointer glide path, and that a take-over stops the action.
import assert from "node:assert/strict";
import { FOLLOW_TIMING, glide, glidePath, spotlight, validFollowAlong, type FollowAlong, type SpotlightDeps } from "./followAlong";

assert.equal(validFollowAlong("slow"), "slow");
assert.equal(validFollowAlong("off"), "off");
assert.equal(validFollowAlong("fast"), "normal");
assert.equal(validFollowAlong(undefined), "normal");
assert.equal(FOLLOW_TIMING.off.hold, 0);
assert.ok(FOLLOW_TIMING.slow.hold > FOLLOW_TIMING.normal.hold);

// glide path: ends exactly on the target, moves forward only, none when off or already there
const p = glidePath({ x: 0, y: 0 }, { x: 600, y: 300 }, 250);
assert.ok(p.length >= 3);
assert.deepEqual(p[p.length - 1], { x: 600, y: 300 });
for (let i = 1; i < p.length; i++) assert.ok(p[i].x >= p[i - 1].x && p[i].y >= p[i - 1].y);
assert.deepEqual(glidePath({ x: 0, y: 0 }, { x: 600, y: 300 }, 0), []);
assert.deepEqual(glidePath({ x: 5, y: 5 }, { x: 6, y: 5 }, 250), []);
// a short hop takes fewer steps than a long one
assert.ok(glidePath({ x: 0, y: 0 }, { x: 60, y: 0 }, 700).length < glidePath({ x: 0, y: 0 }, { x: 1200, y: 0 }, 700).length);
// negative coordinates (a monitor left of the main one)
assert.deepEqual(glidePath({ x: 100, y: 100 }, { x: -1500, y: 200 }, 250).at(-1), { x: -1500, y: 200 });

function deps(mode: FollowAlong, o: { failShow?: boolean; pausedAfter?: boolean } = {}) {
  const log: string[] = [];
  let paused = false;
  const d: SpotlightDeps = {
    mode: () => mode,
    show: async () => {
      if (o.failShow) throw new Error("no window");
      log.push("show");
    },
    hide: async () => {
      log.push("hide");
    },
    sleep: async (ms) => {
      log.push(`sleep ${ms}`);
      if (o.pausedAfter) paused = true;
    },
    paused: () => paused,
  };
  return { d, log };
}

(async () => {
  {
    const { d, log } = deps("normal");
    assert.equal(await spotlight({ x: 1, y: 2, w: 30, h: 20 }, d), true);
    assert.deepEqual(log, ["show", "sleep 350", "hide"]);
  }
  {
    const { d, log } = deps("off");
    assert.equal(await spotlight({ x: 1, y: 2 }, d), true);
    assert.deepEqual(log, []);
  }
  {
    // no target (e.g. the Mac helper can't give a control's place): act at once
    const { d, log } = deps("slow");
    assert.equal(await spotlight(null, d), true);
    assert.deepEqual(log, []);
  }
  {
    // the ring couldn't show: no wait, still acts
    const { d, log } = deps("slow", { failShow: true });
    assert.equal(await spotlight({ x: 1, y: 2 }, d), true);
    assert.deepEqual(log, []);
  }
  {
    // the user took over while the ring showed: the ring goes and the action must not run
    const { d, log } = deps("slow", { pausedAfter: true });
    assert.equal(await spotlight({ x: 1, y: 2 }, d), false);
    assert.deepEqual(log, ["show", "sleep 900", "hide"]);
  }
  {
    const moves: string[] = [];
    await glide([{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], async (q) => {
      if (q.x === 2) throw new Error("helper gone");
      moves.push(`${q.x}`);
    }, async () => undefined);
    assert.deepEqual(moves, ["1"]);
  }
  console.log("followAlong checks passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
