/**
 * Vision mode's executor: Chief sees the one window it's working in as a picture (with numbered boxes on its
 * controls) and clicks, drags, hovers and scrolls at points in it. Every point is checked before anything is done:
 * the picture must be of this window and still where it was, and the point must land on that window (or a popup of
 * it), never on another app or on Clowder. After acting it waits for the window to settle and returns a fresh picture.
 *
 * Everything Electron-specific comes in through VisionDeps (wired in visionDefault.ts), so this runs under plain node
 * in its checks.
 */
import type { ToolOutcome } from "../lib/tools";
import type { Mark, PointerAction } from "./computer";
import { dragPath, fitSize, sameImage, sameRect, toScreen, type Pt, type Rect, type Shot } from "./visionGeometry";
import { drawMarks, marksText, pickMarks } from "./visionMarks";

/** What is at a screen point (computer.ts hitTest). */
export type Hit = { handle: number; top: number; root: number; pid: number; own: boolean; name?: string; type?: string };
type Capture = { data: string; width: number; height: number; rect: Rect; marks: Mark[] };

export type VisionDeps = {
  capture: (handle: number, o?: { max?: number; region?: Rect; marks?: boolean }) => Promise<Capture>;
  rect: (handle: number) => Promise<Rect | null>;
  hit: (p: Pt) => Promise<Hit>;
  pointer: (o: PointerAction) => Promise<void>;
  /** bring the window to the front (does nothing when it already is); throws with a message for the model */
  focus: (handle: number) => Promise<string>;
  /** the window Chief is working in; 0 when none */
  target: () => number;
  title: (h: number) => string | undefined;
  decode: (jpeg: string) => { bgra: Uint8Array; width: number; height: number };
  encode: (bgra: Uint8Array, width: number, height: number) => string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

const MAX = 1280;
const SETTLE_MS = 1500;
const SETTLE_GAP_MS = 100;

export const PICK_WINDOW = "Pick the window first: open it (computer_open) or focus it (computer_focus).";
export const LOOK_FIRST = "Look at the window first (screen_look).";
export const MOVED = "The window moved since your last look. Look again.";
export const OUTSIDE = "That point is outside the window you're working in.";
const GONE = "The window was closed or minimised since your last look. Look again.";
const OWN = "That point is on Clowder's own window, which can't be used.";

/** The latest picture of the working window, its boxes, and who the window is (root window and process). */
type Seen = Shot & { marks: Mark[]; root: number; pid: number };
/** A point to act at: in picture px (for the outcome text) and on screen. */
type Aim = { pic: Pt; screen: Pt };

const refused = (text: string): ToolOutcome => ({ text, isError: true });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const xy = (p: Pt) => `${Math.round(p.x)},${Math.round(p.y)}`;
const finite = (p: Pt | undefined): p is Pt => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

/** `"Buy now" (button) ` for a hit with a name, else nothing. */
function named(h: Hit | undefined): string {
  if (!h?.name) return "";
  const type = h.type?.trim().toLowerCase();
  return `"${h.name}"${type ? ` (${type})` : ""} `;
}

export class Vision {
  private shot: Seen | undefined;
  private plain = false;
  private seq = 0;

  constructor(private d: VisionDeps) {}

  /** A picture of the working window, with numbered boxes unless `plain`. */
  async look(o: { plain?: boolean } = {}): Promise<ToolOutcome> {
    const t = this.d.target();
    if (!t) return refused(PICK_WINDOW);
    this.shot = undefined; // a failed look leaves nothing to aim from
    try {
      const pic = await this.picture(t, !o.plain);
      const who = await this.identify(t, pic.rect);
      this.plain = !!o.plain;
      this.shot = { ...pic, ...who };
      const title = this.d.title(t);
      const boxes = pic.marks.length ? `\n\nBoxes: ${marksText(pic.marks)}` : o.plain ? "" : "\n\nNo numbered boxes: this app doesn't name its controls here. Use x,y points.";
      return {
        text: `Picture of ${title ? `"${title}"` : `window ${t}`}, ${pic.width}×${pic.height} px. Points are in this picture's pixels.${boxes}`,
        image: { data: pic.data, mediaType: "image/jpeg" },
      };
    } catch (e) {
      return refused(message(e));
    }
  }

  async click(o: { at?: Pt; box?: number; button?: "left" | "right" | "middle"; count?: 1 | 2 | 3; picture?: boolean }): Promise<ToolOutcome> {
    const button = o.button === "right" || o.button === "middle" ? o.button : "left";
    const count = o.count === 2 || o.count === 3 ? o.count : 1;
    return this.act([o.box !== undefined ? { box: o.box } : { at: o.at }], o.picture, async ([a], [h], where) => {
      await this.d.pointer({ kind: "click", at: a.screen, button, count });
      const verb = count === 2 ? "Double-clicked" : count === 3 ? "Triple-clicked" : button === "right" ? "Right-clicked" : button === "middle" ? "Middle-clicked" : "Clicked";
      const how = count > 1 && button !== "left" ? ` with the ${button} button` : "";
      return `${verb} ${named(h)}at ${xy(a.pic)}${how}${where}.`;
    });
  }

  async drag(o: { from: Pt; to: Pt; picture?: boolean }): Promise<ToolOutcome> {
    return this.act([{ at: o.from }, { at: o.to }], o.picture, async ([a, b], [h], where) => {
      await this.d.pointer({ kind: "drag", path: dragPath(a.screen, b.screen) });
      return `Dragged ${named(h)}from ${xy(a.pic)} to ${xy(b.pic)}${where}.`;
    });
  }

  async move(o: { at: Pt; picture?: boolean }): Promise<ToolOutcome> {
    return this.act([{ at: o.at }], o.picture, async ([a], [h], where) => {
      await this.d.pointer({ kind: "move", at: a.screen });
      return `Moved the pointer to ${xy(a.pic)}${h?.name ? ` over ${named(h).trim()}` : ""}${where}.`;
    });
  }

  async scroll(o: { at: Pt; direction: "up" | "down" | "left" | "right"; amount?: number; picture?: boolean }): Promise<ToolOutcome> {
    const n = Math.max(1, Math.min(30, Math.round(Number.isFinite(o.amount) ? (o.amount as number) : 3)));
    const dir = o.direction;
    if (dir !== "up" && dir !== "down" && dir !== "left" && dir !== "right") return refused('direction must be "up", "down", "left" or "right".');
    const dx = dir === "right" ? n : dir === "left" ? -n : 0;
    const dy = dir === "down" ? n : dir === "up" ? -n : 0;
    return this.act([{ at: o.at }], o.picture, async ([a], [h], where) => {
      await this.d.pointer({ kind: "scroll", at: a.screen, dx, dy });
      return `Scrolled ${dir} ${n} at ${xy(a.pic)}${h?.name ? ` over ${named(h).trim()}` : ""}${where}.`;
    });
  }

  /** A close-up of part of the latest picture (picture px). Later actions still use the full picture's points. */
  async zoom(o: { region: Rect }): Promise<ToolOutcome> {
    const t = this.d.target();
    if (!t) return refused(PICK_WINDOW);
    try {
      const shot = await this.current(t);
      if (typeof shot === "string") return refused(shot);
      const r = o.region;
      const x0 = Math.max(0, r?.x), y0 = Math.max(0, r?.y);
      const x1 = Math.min(shot.width, r?.x + r?.w), y1 = Math.min(shot.height, r?.y + r?.h);
      if (!(x1 - x0 >= 1 && y1 - y0 >= 1)) return refused(`That area is outside the picture, which is ${shot.width}×${shot.height}.`);
      const region = {
        x: Math.round(x0 / shot.scale),
        y: Math.round(y0 / shot.scale),
        w: Math.max(1, Math.round((x1 - x0) / shot.scale)),
        h: Math.max(1, Math.round((y1 - y0) / shot.scale)),
      };
      const c = await this.d.capture(t, { max: MAX, region });
      return {
        text: `Close-up of ${xy({ x: x0, y: y0 })} to ${xy({ x: x1, y: y1 })} of the picture, shown at ${c.width}×${c.height}. Points for actions are still in the full picture (${shot.width}×${shot.height}), not this close-up.`,
        image: { data: c.data, mediaType: "image/jpeg" },
      };
    } catch (e) {
      return refused(message(e));
    }
  }

  /**
   * For the approval card, before acting: the picture checks, then what's at the point, WITHOUT bringing the window
   * forward (that would hide the card). Something else over the point (usually Clowder's card) gives `{}`; the action
   * itself checks everything again after focusing. A box gives its own control's name (it is control [N]).
   */
  async at(p: Pt | { box: number }): Promise<{ name?: string; type?: string } | { refused: string }> {
    try {
      const r = await this.resolve(["box" in p ? { box: p.box } : { at: p }]);
      if ("refused" in r) return { refused: r.refused.text };
      const mark = "box" in p ? r.shot.marks.find((k) => k.i === p.box) : undefined;
      if (mark?.name) return { name: mark.name, ...(mark.type ? { type: mark.type } : {}) };
      const h = await this.d.hit(r.aims[0].screen);
      if (!this.tied(h, r.t, r.shot)) return {};
      return { ...(h.name ? { name: h.name } : {}), ...(h.type ? { type: h.type } : {}) };
    } catch (e) {
      return { refused: message(e) };
    }
  }

  /** Check the points, act, settle, and say what happened (with a fresh picture unless `picture` is false). */
  private async act(
    points: ({ at?: Pt } | { box: number })[],
    picture: boolean | undefined,
    run: (aims: Aim[], hits: Hit[], where: string) => Promise<string>,
  ): Promise<ToolOutcome> {
    let t = 0;
    let text: string;
    try {
      const r = await this.aim(points);
      if ("refused" in r) return r.refused;
      t = r.t;
      const title = this.d.title(t);
      text = await run(r.aims, r.hits, title ? ` in "${title}"` : "");
    } catch (e) {
      return refused(message(e));
    }
    try {
      return await this.after(t, text, picture !== false);
    } catch (e) {
      // the action happened; the window may have closed or changed under it
      this.shot = undefined;
      return { text: `${text} The window can't be seen now: ${message(e)}` };
    }
  }

  /** Every check before a point action: a window, a fresh picture of it, points on it, and on nothing else. */
  private async aim(
    points: ({ at?: Pt } | { box: number })[],
  ): Promise<{ refused: ToolOutcome } | { t: number; aims: Aim[]; hits: Hit[] }> {
    const r = await this.resolve(points);
    if ("refused" in r) return r;
    const { t, shot, aims } = r;
    // in front first, so a window that only covers the target isn't taken for "outside"
    try {
      await this.d.focus(t);
    } catch (e) {
      return { refused: refused(message(e)) };
    }
    // bringing it forward can move it (a minimised or snapped window)
    const now = await this.d.rect(t);
    if (!now) return { refused: refused(GONE) };
    if (!sameRect(now, shot.rect)) return { refused: refused(MOVED) };
    const hits: Hit[] = [];
    for (const a of aims) {
      const h = await this.d.hit(a.screen);
      if (h.own) return { refused: refused(OWN) };
      if (!this.tied(h, t, shot)) return { refused: refused(OUTSIDE) };
      hits.push(h);
    }
    return { t, aims, hits };
  }

  /** The window under a point is the working window, a popup it owns, or a window of its process. */
  private tied(h: Hit, t: number, shot: Seen): boolean {
    return !h.own && (h.top === t || h.handle === t || h.root === shot.root || h.pid === shot.pid);
  }

  /** The picture checks and the points mapped to the screen, with nothing brought forward or hit-tested. */
  private async resolve(
    points: ({ at?: Pt } | { box: number })[],
  ): Promise<{ refused: ToolOutcome } | { t: number; shot: Seen; aims: Aim[] }> {
    const t = this.d.target();
    if (!t) return { refused: refused(PICK_WINDOW) };
    const shot = await this.current(t);
    if (typeof shot === "string") return { refused: refused(shot) };
    const aims: Aim[] = [];
    for (const p of points) {
      if ("box" in p) {
        const m = shot.marks.find((k) => k.i === p.box);
        if (!m) return { refused: refused(`There's no box ${p.box}. Look again.`) };
        const cx = m.rect.x + m.rect.w / 2, cy = m.rect.y + m.rect.h / 2;
        aims.push({ pic: { x: cx * shot.scale, y: cy * shot.scale }, screen: { x: Math.round(shot.rect.x + cx), y: Math.round(shot.rect.y + cy) } });
        continue;
      }
      if (!finite(p.at)) return { refused: refused("Give a point as x,y in the picture's pixels, or a box number.") };
      try {
        aims.push({ pic: p.at, screen: toScreen(shot, p.at) });
      } catch {
        return { refused: refused(`The point ${xy(p.at)} is outside the picture, which is ${shot.width}×${shot.height}.`) };
      }
    }
    return { t, shot, aims };
  }

  /** The latest picture if it is of window `t` and the window hasn't moved since; else why not. */
  private async current(t: number): Promise<Seen | string> {
    const shot = this.shot;
    if (!shot) return LOOK_FIRST;
    if (shot.handle !== t) return MOVED;
    const now = await this.d.rect(t);
    if (!now) return GONE;
    if (!sameRect(now, shot.rect)) return MOVED;
    return shot;
  }

  /** Wait for the window to settle; then, with `picture`, a fresh picture that later points are aimed from. */
  private async after(t: number, text: string, picture: boolean): Promise<ToolOutcome> {
    const settled = await this.settle(t);
    if (!picture) return { text };
    const fresh = this.plain ? settled : await this.picture(t, true);
    const prev = this.shot;
    this.shot = { ...fresh, root: prev?.root ?? t, pid: prev?.pid ?? -1 };
    const boxes = fresh.marks.length ? `\n\nBoxes: ${marksText(fresh.marks)}` : "";
    return { text: `${text}${boxes}`, image: { data: fresh.data, mediaType: "image/jpeg" } };
  }

  /** Capture (without boxes) until two pictures in a row match, or SETTLE_MS passes; the last one. */
  private async settle(t: number): Promise<Shot & { data: string; marks: Mark[] }> {
    const start = this.d.now();
    const grab = async () => {
      const c = await this.d.capture(t, { max: MAX, marks: false });
      return { c, bgra: this.d.decode(c.data).bgra };
    };
    await this.d.sleep(SETTLE_GAP_MS);
    let prev = await grab();
    while (this.d.now() - start < SETTLE_MS) {
      await this.d.sleep(SETTLE_GAP_MS);
      const cur = await grab();
      const same = sameImage(prev.bgra, cur.bgra);
      prev = cur;
      if (same) break;
    }
    const c = prev.c;
    return { id: String(++this.seq), handle: t, rect: c.rect, width: c.width, height: c.height, scale: fitSize(c.rect.w, c.rect.h, MAX).scale, data: c.data, marks: [] };
  }

  /** One capture, with boxes drawn on when asked. */
  private async picture(t: number, boxes: boolean): Promise<Shot & { data: string; marks: Mark[] }> {
    const c = await this.d.capture(t, { max: MAX, marks: boxes });
    const scale = fitSize(c.rect.w, c.rect.h, MAX).scale;
    const marks = boxes ? pickMarks(c.marks, c.width, c.height, scale) : [];
    let data = c.data;
    if (marks.length) {
      const img = this.d.decode(c.data);
      drawMarks(img.bgra, img.width, img.height, marks, scale * (img.width / c.width));
      data = this.d.encode(img.bgra, img.width, img.height);
    }
    return { id: String(++this.seq), handle: t, rect: c.rect, width: c.width, height: c.height, scale, data, marks };
  }

  /**
   * Who the window is, from the point at its centre: its root window and process, so a popup it owns (or one of the
   * same app) counts as the window. Brought to the front first (best effort). The sample is used only when it is tied
   * to the window itself (its handle, top-level window or root; an owned dialog's root is its owner), so an always-on-top window over the centre (a video, a widget) is never
   * taken for it; otherwise only the window's own handle and root count.
   */
  private async identify(t: number, rect: Rect): Promise<{ root: number; pid: number }> {
    await this.d.focus(t).catch(() => undefined);
    const h = await this.d.hit({ x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) }).catch(() => null);
    if (h && !h.own && (h.handle === t || h.top === t || h.root === t)) return { root: h.root, pid: h.pid };
    return { root: t, pid: -1 };
  }
}
