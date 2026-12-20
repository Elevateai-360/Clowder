// Run: npx esbuild src/host/visionGeometry.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/visionGeometry.cjs && node node_modules/.cache/visionGeometry.cjs
// Vision mode maths: picture size, picture point -> screen point, drag path, blank/same picture tests.
import assert from "node:assert/strict";
import { dragPath, fitSize, isBlank, sameImage, sameRect, toScreen, type Shot } from "./visionGeometry";

assert.deepEqual(fitSize(2560, 1440), { width: 1280, height: 720, scale: 0.5 });
assert.deepEqual(fitSize(800, 600), { width: 800, height: 600, scale: 1 });

const left: Shot = { id: "a", handle: 1, rect: { x: -1920, y: 100, w: 2560, h: 1440 }, width: 1280, height: 720, scale: 0.5 };
assert.deepEqual(toScreen(left, { x: 640, y: 360 }), { x: -640, y: 820 });
const odd: Shot = { id: "b", handle: 2, rect: { x: 0, y: 0, w: 1920, h: 1080 }, width: 1280, height: 720, scale: 2 / 3 };
assert.deepEqual(toScreen(odd, { x: 100, y: 50 }), { x: 150, y: 75 });
assert.throws(() => toScreen(odd, { x: 1280, y: 0 }), /outside/);
assert.throws(() => toScreen(odd, { x: 0, y: -1 }), RangeError);

const r = { x: 10, y: 10, w: 500, h: 400 };
assert.equal(sameRect(r, { x: 11, y: 9, w: 501, h: 400 }), true);
assert.equal(sameRect(r, { x: 13, y: 10, w: 500, h: 400 }), false);

const path = dragPath({ x: 0, y: 0 }, { x: 120, y: 0 }, 12);
assert.equal(path.length, 13);
assert.deepEqual(path[0], { x: 0, y: 0 });
assert.deepEqual(path[12], { x: 120, y: 0 });
for (let i = 1; i < path.length; i++) assert.equal(path[i].x - path[i - 1].x, 10);

const black = new Uint8Array(100 * 100 * 4);
assert.equal(isBlank(black, 100, 100), true);
const withSquare = black.slice();
for (let y = 40; y < 60; y++) for (let x = 40; x < 60; x++) withSquare.fill(255, (y * 100 + x) * 4, (y * 100 + x) * 4 + 4);
assert.equal(isBlank(withSquare, 100, 100), false);

assert.equal(sameImage(black, black.slice()), true);
assert.equal(sameImage(black, new Uint8Array(10)), false);
const changed = black.slice();
for (let p = 0; p < 1000; p++) changed.fill(200, p * 4, p * 4 + 4); // first 10% of pixels
assert.equal(sameImage(black, changed), false);

console.log("visionGeometry checks passed");
