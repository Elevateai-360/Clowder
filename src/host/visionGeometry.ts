// Pure maths for vision mode: the picture Chief sees is a scaled copy of one window; its points map back to screen pixels here.
export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
/** `rect` is the window on screen in physical px; width/height the picture; scale = width / rect.w. */
export type Shot = { id: string; handle: number; rect: Rect; width: number; height: number; scale: number };

/** Picture size for a window of w×h, longest side at most `max`; never upscales. */
export function fitSize(w: number, h: number, max = 1280): { width: number; height: number; scale: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  if (scale === 1) return { width: w, height: h, scale: 1 };
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), scale };
}

/** A point in the picture -> physical screen pixels. Throws RangeError("outside") when off the picture. */
export function toScreen(shot: Shot, p: Pt): Pt {
  if (!(p.x >= 0 && p.y >= 0 && p.x <= shot.width - 1 && p.y <= shot.height - 1)) throw new RangeError("outside");
  return { x: Math.round(shot.rect.x + p.x / shot.scale), y: Math.round(shot.rect.y + p.y / shot.scale) };
}

export function sameRect(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1;
}

/** steps + 1 integer points from `from` to `to`, both included, evenly spaced. */
export function dragPath(from: Pt, to: Pt, steps = 12): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    out.push({ x: Math.round(from.x + ((to.x - from.x) * i) / steps), y: Math.round(from.y + ((to.y - from.y) * i) / steps) });
  }
  return out;
}

/** True when at least 98% of sampled pixels (every 16th) equal the first sampled one. */
export function isBlank(bgra: Uint8Array, width: number, height: number): boolean {
  const total = Math.min(width * height, Math.floor(bgra.length / 4));
  if (total <= 0) return true;
  let n = 0, same = 0;
  for (let p = 0; p < total; p += 16) {
    const o = p * 4;
    n++;
    if (bgra[o] === bgra[0] && bgra[o + 1] === bgra[1] && bgra[o + 2] === bgra[2] && bgra[o + 3] === bgra[3]) same++;
  }
  return same / n >= 0.98;
}

/** Equal length and at most 0.5% of sampled bytes (every 16th) differ by more than 8. */
export function sameImage(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let n = 0, diff = 0;
  for (let i = 0; i < a.length; i += 16) {
    n++;
    if (Math.abs(a[i] - b[i]) > 8) diff++;
  }
  return n === 0 || diff / n <= 0.005;
}
