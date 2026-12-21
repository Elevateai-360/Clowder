/**
 * Follow along: so the user can watch an agent use This PC. Before a click or typing into a control, a ring
 * shows on the control for a moment, then goes before the action itself (so it is never in a picture and never
 * under the pointer). In vision mode the real pointer also glides to the point instead of jumping there.
 *
 * Kept free of Electron so it runs under plain node in its checks; the ring window is spotlightOverlay.ts.
 */
import type { Pt, Rect } from "./visionGeometry";

export type FollowAlong = "off" | "normal" | "slow";
export const DEFAULT_FOLLOW_ALONG: FollowAlong = "normal";

/** how long the ring shows before the action, and how long the pointer takes to glide there (ms) */
export const FOLLOW_TIMING: Record<FollowAlong, { hold: number; glide: number }> = {
  off: { hold: 0, glide: 0 },
  normal: { hold: 350, glide: 250 },
  slow: { hold: 900, glide: 700 },
};

export function validFollowAlong(v: unknown): FollowAlong {
  return v === "off" || v === "normal" || v === "slow" ? v : DEFAULT_FOLLOW_ALONG;
}

/** ease-out cubic: quick start, soft landing */
const ease = (t: number) => 1 - Math.pow(1 - t, 3);

/** Points from `from` to `to` over `ms`, one per `stepMs`, eased, ending exactly at `to`; empty when no glide. */
export function glidePath(from: Pt, to: Pt, ms: number, stepMs = 16): Pt[] {
  if (ms <= 0) return [];
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (dist < 2) return [];
  // short hops don't need the whole time
  const time = Math.min(ms, Math.max(stepMs * 3, ms * Math.min(1, dist / 600)));
  const steps = Math.max(1, Math.round(time / stepMs));
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const k = ease(i / steps);
    out.push({ x: Math.round(from.x + (to.x - from.x) * k), y: Math.round(from.y + (to.y - from.y) * k) });
  }
  out[out.length - 1] = { x: Math.round(to.x), y: Math.round(to.y) };
  return out;
}

export type SpotlightDeps = {
  mode: () => FollowAlong;
  /** show the ring on a control (rect) or a point, in physical screen px */
  show: (target: Rect | Pt) => Promise<void>;
  hide: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  /** the user took over while the ring showed */
  paused: () => boolean;
};

/**
 * Show the ring on the target, wait, take it away. Returns false when the user started using the computer
 * meanwhile (the action should not run). Never throws: a ring that can't show just skips the wait.
 */
export async function spotlight(target: Rect | Pt | null, d: SpotlightDeps): Promise<boolean> {
  const { hold } = FOLLOW_TIMING[d.mode()];
  if (!target || hold <= 0) return true;
  let shown = false;
  try {
    await d.show(target);
    shown = true;
    await d.sleep(hold);
  } catch {
    /* no ring: act without waiting */
  } finally {
    if (shown) await d.hide().catch(() => undefined);
  }
  return !d.paused();
}

/** Glide the pointer along the path with `move`, one step each `stepMs`. Stops quietly if a step fails. */
export async function glide(path: Pt[], move: (p: Pt) => Promise<void>, sleep: (ms: number) => Promise<void>, stepMs = 16): Promise<void> {
  for (const p of path) {
    try {
      await move(p);
    } catch {
      return;
    }
    await sleep(stepMs);
  }
}
