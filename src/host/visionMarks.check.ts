// Run: npx esbuild src/host/visionMarks.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/visionMarks.cjs && node node_modules/.cache/visionMarks.cjs
// Numbered boxes on a vision picture: which controls get one, the text list beside the picture, and the drawing.
import assert from "node:assert/strict";
import type { Mark } from "./computer";
import { drawMarks, marksText, pickMarks } from "./visionMarks";

const mark = (i: number, x: number, y: number, w: number, h: number, name = `c${i}`, type = "Button"): Mark => ({ i, name, type, rect: { x, y, w, h } });

function main() {
  // pickMarks: rects are window px; scale 0.5 makes an 8×8 window rect 4×4 in the picture
  const tiny = mark(1, 10, 10, 8, 8);
  const ok = mark(2, 10, 30, 40, 20);
  assert.deepEqual(pickMarks([tiny, ok], 200, 200, 0.5).map((m) => m.i), [2], "under 6×6 picture px is dropped");
  assert.deepEqual(pickMarks([mark(3, 10, 10, 12, 12)], 200, 200, 0.5).map((m) => m.i), [3], "6×6 exactly is kept");
  const half = mark(4, 380, 10, 40, 20); // 190..210 in a 200-wide picture
  assert.deepEqual(pickMarks([half, mark(5, -4, 10, 40, 20), mark(6, 10, -2, 40, 20)], 200, 200, 0.5), [], "only fully inside the picture");
  // reading order, then capped
  const many: Mark[] = [];
  for (let k = 0; k < 80; k++) many.push(mark(100 + k, (79 - k) % 8 * 50, Math.floor((79 - k) / 8) * 30, 40, 20));
  const picked = pickMarks(many, 1280, 1280, 1);
  assert.equal(picked.length, 60);
  for (let k = 1; k < picked.length; k++) {
    const a = picked[k - 1].rect, b = picked[k].rect;
    assert.ok(a.y < b.y || (a.y === b.y && a.x < b.x), "top to bottom, then left to right");
  }
  assert.equal(picked[0].rect.y, 0);
  assert.equal(picked[0].rect.x, 0);
  assert.equal(Math.max(...picked.map((m) => m.rect.y)), 7 * 30, "the first 60 in reading order: rows 0..7 (8 per row), the last row half");
  assert.equal(pickMarks(many, 1280, 1280, 1, 10).length, 10, "max is a parameter");

  // marksText
  assert.equal(marksText([mark(12, 0, 0, 9, 9, "Buy now", "button"), mark(13, 0, 0, 9, 9, "Quantity", "spinner")]), "12 Buy now (button), 13 Quantity (spinner)");
  assert.equal(marksText([mark(7, 0, 0, 9, 9, "Save", "Button")]), "7 Save (button)", "types read in lower case");
  assert.equal(marksText([mark(8, 0, 0, 9, 9, "", "Edit")]), "8 (edit)");
  assert.equal(marksText([mark(9, 0, 0, 9, 9, "Go", "")]), "9 Go");
  const long = "x".repeat(60);
  assert.equal(marksText([mark(1, 0, 0, 9, 9, long, "text")]), `1 ${"x".repeat(40)} (text)`, "names cut at 40 chars");
  assert.equal(marksText([mark(1, 0, 0, 9, 9, "  two\n lines ", "text")]), "1 two lines (text)");
  assert.equal(marksText([]), "");

  // drawMarks: outline changes, centre stays
  const W = 100, H = 80;
  const bg = (n: number) => new Uint8Array(n).fill(40);
  const px = (b: Uint8Array, x: number, y: number) => Array.from(b.subarray((y * W + x) * 4, (y * W + x) * 4 + 4));
  const img = bg(W * H * 4);
  drawMarks(img, W, H, [mark(5, 20, 20, 120, 80)], 0.5); // picture rect 10,10 60×40
  assert.notDeepEqual(px(img, 40, 10), [40, 40, 40, 40], "top edge");
  assert.notDeepEqual(px(img, 40, 11), [40, 40, 40, 40], "2 px thick");
  assert.notDeepEqual(px(img, 10, 40), [40, 40, 40, 40], "left edge");
  assert.notDeepEqual(px(img, 69, 40), [40, 40, 40, 40], "right edge");
  assert.notDeepEqual(px(img, 40, 49), [40, 40, 40, 40], "bottom edge");
  assert.deepEqual(px(img, 40, 30), [40, 40, 40, 40], "centre unchanged");
  assert.deepEqual(px(img, 5, 5), [40, 40, 40, 40], "outside unchanged");
  assert.notDeepEqual(px(img, 13, 14), [40, 40, 40, 40], "the number's tag at the top-left");

  // a box touching the right edge: its tag stays inside the picture, nothing wraps to the next row or past the end
  const buf = bg(W * H * 4 + 64);
  drawMarks(buf.subarray(0, W * H * 4), W, H, [mark(123, 190, 140, 10, 20)], 0.5); // picture rect 95,70 5×10, 3 digits
  assert.ok(buf.subarray(W * H * 4).every((v) => v === 40), "nothing past the end");
  let tagLeft = W;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px(buf, x, y)[0] !== 40) tagLeft = Math.min(tagLeft, x);
  assert.ok(tagLeft > 50 && tagLeft < 95, `tag moved left to fit (left ${tagLeft})`);
  for (let y = 0; y < H; y++) assert.deepEqual(px(buf, 0, y), [40, 40, 40, 40], "no wrap into column 0");
  let maxY = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px(buf, x, y)[0] !== 40) maxY = Math.max(maxY, y);
  assert.equal(maxY, H - 1, "clamped to the bottom row, not beyond");

  console.log("visionMarks: ok");
}

main();
