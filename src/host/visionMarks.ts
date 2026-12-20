// Numbered boxes (set-of-marks) on a vision picture. Box N is control [N] of the window, so a box can be clicked by number.
import type { Mark } from "./computer";

/** Controls worth a box: fully inside the picture, at least 6×6 picture px, the first `max` in reading order. */
export function pickMarks(marks: Mark[], width: number, height: number, scale: number, max = 60): Mark[] {
  const e = 0.5; // rounding slack at the picture's edges
  return marks
    .filter((m) => {
      const x = m.rect.x * scale, y = m.rect.y * scale, w = m.rect.w * scale, h = m.rect.h * scale;
      return w >= 6 && h >= 6 && x >= -e && y >= -e && x + w <= width + e && y + h <= height + e;
    })
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
    .slice(0, max);
}

/** The boxes as text beside the picture: `12 Buy now (button), 13 Quantity (spinner)`. */
export function marksText(marks: Mark[]): string {
  return marks
    .map((m) => {
      const name = m.name.replace(/\s+/g, " ").trim().slice(0, 40).trim();
      const type = m.type.trim().toLowerCase();
      return [String(m.i), name, type ? `(${type})` : ""].filter(Boolean).join(" ");
    })
    .join(", ");
}

// 5×7 digits, one row per entry, high bit on the left
const FONT: number[][] = [
  [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  [0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111],
  [0b11111, 0b00010, 0b00100, 0b00010, 0b00001, 0b10001, 0b01110],
  [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
  [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
];
const ZOOM = 2; // font drawn at 2×: 10×14 px a digit
const GAP = 2; // between digits
const PAD = 2; // around the number in its tag
/** magenta (B, G, R, A): rare in real interfaces, stands out on light and dark */
const BOX = [255, 0, 255, 255];
const INK = [255, 255, 255, 255];

/** Draws each mark's 2 px outline and its number in a filled tag at the top-left, into BGRA pixels, in place. */
export function drawMarks(bgra: Uint8Array, width: number, height: number, marks: Mark[], scale: number): void {
  const put = (x: number, y: number, c: number[]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 4;
    if (o + 3 >= bgra.length) return;
    bgra[o] = c[0];
    bgra[o + 1] = c[1];
    bgra[o + 2] = c[2];
    bgra[o + 3] = c[3];
  };
  const fill = (x0: number, y0: number, x1: number, y1: number, c: number[]) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) put(x, y, c);
  };
  for (const m of marks) {
    const x0 = Math.round(m.rect.x * scale), y0 = Math.round(m.rect.y * scale);
    const x1 = Math.round((m.rect.x + m.rect.w) * scale), y1 = Math.round((m.rect.y + m.rect.h) * scale);
    fill(x0, y0, x1, y0 + 2, BOX);
    fill(x0, y1 - 2, x1, y1, BOX);
    fill(x0, y0, x0 + 2, y1, BOX);
    fill(x1 - 2, y0, x1, y1, BOX);
    const digits = String(m.i).replace(/\D/g, "");
    const tw = digits.length * 5 * ZOOM + (digits.length - 1) * GAP + PAD * 2;
    const th = 7 * ZOOM + PAD * 2;
    const tx = Math.max(0, Math.min(x0, width - tw));
    const ty = Math.max(0, Math.min(y0, height - th));
    fill(tx, ty, tx + tw, ty + th, BOX);
    [...digits].forEach((d, k) => {
      const gx = tx + PAD + k * (5 * ZOOM + GAP);
      FONT[Number(d)].forEach((row, r) => {
        for (let c = 0; c < 5; c++) if (row & (1 << (4 - c))) fill(gx + c * ZOOM, ty + PAD + r * ZOOM, gx + (c + 1) * ZOOM, ty + PAD + (r + 1) * ZOOM, INK);
      });
    });
  }
}
