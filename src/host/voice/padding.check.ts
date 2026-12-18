/** Run: esbuild this file (bundle, platform=node) to node_modules/.cache, then node it. */
import assert from "node:assert/strict";
import { AudioHistory, PAD_AFTER, PAD_BEFORE } from "./padding";

const ramp = (from: number, n: number) => Float32Array.from({ length: n }, (_, i) => from + i);
const first = (a: Float32Array) => a[0];
const last = (a: Float32Array) => a[a.length - 1];

assert.equal(PAD_BEFORE, 4000);
assert.equal(PAD_AFTER, 2400);

// a piece gets 250 ms before and 150 ms after it
{
  const h = new AudioHistory(64000);
  h.push(ramp(0, 30000));
  const p = h.padded(10000, 3000);
  assert.equal(p.length, 9400);
  assert.equal(first(p), 6000);
  assert.equal(last(p), 15399);
}

// nothing before the stream started
{
  const h = new AudioHistory(64000);
  h.push(ramp(0, 10000));
  const p = h.padded(1000, 2000);
  assert.equal(first(p), 0);
  assert.equal(last(p), 5399);
}

// overlapping pieces don't repeat audio: the next starts where the last ended
{
  const h = new AudioHistory(64000);
  h.push(ramp(0, 30000));
  const a = h.padded(10000, 3000); // ends at 15399
  const b = h.padded(17000, 2000); // would start at 13000
  assert.equal(last(a), 15399);
  assert.equal(first(b), 15400);
  assert.equal(last(b), 21399);
}

// the tail is clipped to what has arrived
{
  const h = new AudioHistory(64000);
  h.push(ramp(0, 14000));
  const p = h.padded(10000, 3000);
  assert.equal(last(p), 13999);
}

// reset starts counting again and forgets earlier audio
{
  const h = new AudioHistory(64000);
  h.push(ramp(0, 20000));
  h.padded(10000, 3000);
  h.reset();
  h.push(ramp(100000, 8000));
  const p = h.padded(500, 1000);
  assert.equal(first(p), 100000, "first sample after the reset");
  assert.equal(p.length, 1000 + 500 + 2400);
}

// audio older than the buffer is gone: only what's still held comes back
{
  const h = new AudioHistory(32000);
  h.push(ramp(0, 50000)); // holds 18000..49999
  const p = h.padded(19000, 2000);
  assert.equal(first(p), 18000);
  assert.equal(last(p), 23399);
}

// frames pushed one by one give the same result as one push
{
  const h = new AudioHistory(64000);
  for (let i = 0; i < 30000; i += 1600) h.push(ramp(i, Math.min(1600, 30000 - i)));
  const p = h.padded(10000, 3000);
  assert.equal(first(p), 6000);
  assert.equal(last(p), 15399);
}

console.log("padding ok");
