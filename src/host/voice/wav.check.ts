/** Run: esbuild this file (bundle, platform=node) to node_modules/.cache, then node it. */
import assert from "node:assert/strict";
import { wavBytes } from "./wav";

const samples = Float32Array.from([0, 0.5, -0.5, 1, -1, 2]);
const b = wavBytes(samples);
assert.equal(b.toString("ascii", 0, 4), "RIFF");
assert.equal(b.toString("ascii", 8, 12), "WAVE");
assert.equal(b.toString("ascii", 12, 16), "fmt ");
assert.equal(b.readUInt16LE(20), 1, "PCM");
assert.equal(b.readUInt16LE(22), 1, "mono");
assert.equal(b.readUInt32LE(24), 16000, "16 kHz");
assert.equal(b.readUInt16LE(34), 16, "16-bit");
assert.equal(b.toString("ascii", 36, 40), "data");
assert.equal(b.readUInt32LE(40), samples.length * 2);
assert.equal(b.readUInt32LE(4), b.length - 8);
assert.equal(b.length, 44 + samples.length * 2);
assert.equal(b.readInt16LE(44), 0);
assert.equal(b.readInt16LE(46), 16384);
assert.equal(b.readInt16LE(50), 32767, "1.0 clamps to 32767");
assert.equal(b.readInt16LE(52), -32768);
assert.equal(b.readInt16LE(54), 32767, "out of range clamps");

console.log("wav ok");
