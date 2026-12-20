// Run: npx esbuild src/host/vision.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/vision.cjs && node node_modules/.cache/vision.cjs
// The vision executor with fake helpers: refusals (no window, no look, moved, outside, Clowder's own), boxes, settling, zoom.
import assert from "node:assert/strict";
import type { Mark, PointerAction } from "./computer";
import type { Pt, Rect } from "./visionGeometry";
import { dragPath } from "./visionGeometry";
import { Vision, type Hit, type VisionDeps } from "./vision";

const W = 2560, H = 1440; // the window, physical px; pictures come back at 1280×720 (scale 0.5)
const WIN: Rect = { x: -1920, y: 100, w: W, h: H };
const APP: Hit = { handle: 77, top: 5, root: 5, pid: 900, own: false };

function fake() {
  const s = {
    target: 5,
    rect: { ...WIN } as Rect | null,
    marks: [] as Mark[],
    /** frames the next captures return, in order; the last one repeats */
    frames: ["A"] as string[],
    captures: [] as { handle: number; o: { max?: number; region?: Rect; marks?: boolean } }[],
    hits: [] as Pt[],
    hit: (_p: Pt): Hit => ({ ...APP, name: "Buy now", type: "Button" }),
    pointer: [] as PointerAction[],
    focused: [] as number[],
    focusFails: "",
    /** where focusing puts the window, when it moves it */
    focusMoves: null as Rect | null,
    clock: 0,
    encoded: 0,
  };
  const deps: VisionDeps & { focus: (h: number) => Promise<string> } = {
    capture: async (handle, o = {}) => {
      s.captures.push({ handle, o });
      const frame = s.frames.length > 1 ? s.frames.shift()! : s.frames[0];
      const width = o.region ? 1280 : 1280, height = o.region ? 640 : 720;
      return { data: `jpeg:${frame}`, width, height, rect: s.rect ?? WIN, marks: o.marks ? s.marks : [] };
    },
    rect: async () => s.rect,
    hit: async (p) => {
      s.hits.push(p);
      return s.hit(p);
    },
    pointer: async (o) => {
      s.pointer.push(o);
    },
    focus: async (h) => {
      if (s.focusFails) throw new Error(s.focusFails);
      s.focused.push(h);
      if (s.focusMoves) s.rect = s.focusMoves;
      return `Brought window ${h} to the front.`;
    },
    target: () => s.target,
    title: (h) => (h === 5 ? "Shop – Chrome" : undefined),
    // a frame's bytes: 0 or 200 by its letter's parity, so letters next to each other differ everywhere
    decode: (jpeg) => ({ bgra: new Uint8Array(1280 * 4 * 4).fill((jpeg.charCodeAt(jpeg.length - 1) % 2) * 200), width: 1280, height: 4 }),
    encode: () => {
      s.encoded++;
      return "boxed";
    },
    sleep: async (ms) => {
      s.clock += ms;
    },
    now: () => s.clock,
  };
  return { s, v: new Vision(deps) };
}

async function main() {
  // no working window
  {
    const { s, v } = fake();
    s.target = 0;
    const out = await v.look({});
    assert.equal(out.isError, true);
    assert.equal(out.text, "Pick the window first: open it (computer_open) or focus it (computer_focus).");
    assert.equal((await v.click({ at: { x: 1, y: 1 } })).text, out.text);
  }
  // a point action before any look
  {
    const { s, v } = fake();
    const out = await v.click({ at: { x: 10, y: 10 } });
    assert.match(out.text, /Look at the window first \(screen_look\)\./);
    assert.equal(out.isError, true);
    assert.equal(s.pointer.length, 0);
    assert.match(((await v.at({ x: 1, y: 1 })) as { refused: string }).refused, /Look at the window first/);
  }
  // look: picture with boxes and their names, the window's identity from its centre
  {
    const { s, v } = fake();
    s.marks = [{ i: 12, name: "Buy now", type: "button", rect: { x: 800, y: 580, w: 48, h: 40 } }];
    const out = await v.look({});
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.image, { data: "boxed", mediaType: "image/jpeg" });
    assert.match(out.text, /12 Buy now \(button\)/);
    assert.match(out.text, /1280×720/);
    assert.equal(s.captures[0].o.marks, true);
    assert.equal(s.captures[0].o.max, 1280);
    assert.deepEqual(s.hits[0], { x: WIN.x + W / 2, y: WIN.y + H / 2 }, "its centre, for the window's root and process");
    const plain = await v.look({ plain: true });
    assert.equal(plain.image?.data, "jpeg:A", "plain: the capture as it came");
    assert.equal(s.captures[1].o.marks, false);
    assert.doesNotMatch(plain.text, /Buy now/);
  }
  // moved, resized, gone, or another window since the picture
  {
    const { s, v } = fake();
    await v.look({});
    s.rect = { ...WIN, x: WIN.x + 40 };
    const moved = await v.click({ at: { x: 10, y: 10 } });
    assert.equal(moved.text, "The window moved since your last look. Look again.");
    assert.equal(moved.isError, true);
    s.rect = { ...WIN, w: W - 200 };
    assert.match((await v.click({ at: { x: 10, y: 10 } })).text, /moved/);
    s.rect = { ...WIN, x: WIN.x + 1 };
    await v.click({ at: { x: 10, y: 10 } });
    assert.equal(s.pointer.length, 1, "a pixel of jitter is the same place");
    s.rect = null;
    assert.match((await v.click({ at: { x: 10, y: 10 } })).text, /closed or minimised/);
    s.rect = { ...WIN };
    s.target = 6; // computer_focus on another window after the look (Review Focus 5)
    assert.match((await v.click({ at: { x: 10, y: 10 } })).text, /moved/);
    assert.match(((await v.at({ x: 10, y: 10 })) as { refused: string }).refused, /moved/);
    assert.equal(s.pointer.length, 1);
  }
  // hit test: another app, a popup of the target, Clowder's own window
  {
    const { s, v } = fake();
    await v.look({});
    s.hit = () => ({ handle: 300, top: 300, root: 300, pid: 1234, own: false, name: "Inbox" });
    const outside = await v.click({ at: { x: 10, y: 10 } });
    assert.equal(outside.text, "That point is outside the window you're working in.");
    assert.equal(outside.isError, true);
    assert.equal(s.pointer.length, 0);
    const f0 = s.focused.length;
    assert.deepEqual(await v.at({ x: 10, y: 10 }), {}, "at(): something else over the point gives no name, and isn't refused");
    assert.equal(s.focused.length, f0, "at() never brings the window forward (it would hide the approval card)");
    // a popup owned by the target (Review Focus 2): its own handle, the target's root, even another process
    s.hit = () => ({ handle: 301, top: 301, root: 5, pid: 4321, own: false, name: "Copy", type: "MenuItem" });
    assert.equal((await v.click({ at: { x: 10, y: 10 } })).isError, undefined);
    // a window of the same process (a browser's own menu window)
    s.hit = () => ({ handle: 302, top: 302, root: 302, pid: 900, own: false });
    assert.equal((await v.click({ at: { x: 10, y: 10 } })).isError, undefined);
    assert.equal(s.pointer.length, 2);
    // Clowder's own window (Review Focus 3), even with the target's root
    s.hit = () => ({ handle: 400, top: 400, root: 5, pid: 900, own: true });
    const own = await v.click({ at: { x: 10, y: 10 } });
    assert.equal(own.isError, true);
    assert.match(own.text, /Clowder/);
    assert.equal(s.pointer.length, 2);
    // the window is brought to the front first, then the point is checked
    assert.ok(s.focused.length >= 3 && s.focused.every((h) => h === 5));
  }
  // the window can't be brought to the front: nothing is done
  {
    const { s, v } = fake();
    await v.look({});
    s.focusFails = "Windows didn't let Clowder bring 'Shop' to the front.";
    const out = await v.click({ at: { x: 10, y: 10 } });
    assert.equal(out.isError, true);
    assert.equal(out.text, s.focusFails);
    assert.equal(s.pointer.length, 0);
  }
  // a point off the picture
  {
    const { s, v } = fake();
    await v.look({});
    const out = await v.click({ at: { x: 1280, y: 10 } });
    assert.equal(out.isError, true);
    assert.match(out.text, /outside the picture/);
    assert.equal(s.pointer.length, 0);
  }
  // click: the point mapped to the screen, the outcome names what was hit
  {
    const { s, v } = fake();
    s.marks = [{ i: 3, name: "OK", type: "button", rect: { x: 100, y: 100, w: 60, h: 30 } }];
    await v.look({});
    const out = await v.click({ at: { x: 412, y: 300 } });
    assert.deepEqual(s.pointer[0], { kind: "click", at: { x: WIN.x + 824, y: WIN.y + 600 }, button: "left", count: 1 });
    assert.deepEqual(s.hits.at(-1), { x: WIN.x + 824, y: WIN.y + 600 });
    assert.match(out.text, /^Clicked "Buy now" \(button\) at 412,300 in "Shop – Chrome"\./);
    assert.equal(out.image?.data, "boxed", "a fresh picture with boxes");
    await v.click({ at: { x: 412, y: 300 }, button: "right" });
    assert.deepEqual(s.pointer[1], { kind: "click", at: { x: WIN.x + 824, y: WIN.y + 600 }, button: "right", count: 1 });
    const dbl = await v.click({ at: { x: 412, y: 300 }, count: 2 });
    assert.equal((s.pointer[2] as { count: number }).count, 2);
    assert.match(dbl.text, /^Double-clicked/);
    s.hit = () => ({ ...APP });
    assert.match((await v.click({ at: { x: 1, y: 2 } })).text, /^Clicked at 1,2 in "Shop – Chrome"\./, "no name: just the point");
  }
  // box numbers: the centre of that mark in the latest picture
  {
    const { s, v } = fake();
    s.marks = [{ i: 12, name: "Buy now", type: "button", rect: { x: 800, y: 580, w: 48, h: 40 } }];
    await v.look({});
    const out = await v.click({ box: 12 });
    assert.deepEqual(s.pointer[0], { kind: "click", at: { x: WIN.x + 824, y: WIN.y + 600 }, button: "left", count: 1 });
    assert.match(out.text, /Clicked "Buy now" \(button\) at 412,300/);
    const none = await v.click({ box: 13 });
    assert.equal(none.text, "There's no box 13. Look again.");
    assert.equal(none.isError, true);
    assert.equal(s.pointer.length, 1);
    await v.look({ plain: true });
    assert.equal((await v.click({ box: 12 })).text, "There's no box 12. Look again.", "a plain picture has no boxes");
  }
  // settle: after acting, capture until two match; keep the boxes setting of the last look
  {
    const { s, v } = fake();
    await v.look({ plain: true }); // frame A
    s.frames = ["B", "B"];
    const before = s.captures.length;
    const out = await v.click({ at: { x: 5, y: 5 } });
    assert.equal(s.captures.length - before, 2, "B then B: settled after two captures");
    assert.equal(out.image?.data, "jpeg:B");
    assert.ok(s.captures.slice(before).every((c) => !c.o.marks));
    // keeps changing: gives up at 1.5 s on the clock
    s.frames = ["C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z", "a", "b", "c", "d", "e", "f", "g"];
    const t0 = s.clock, n0 = s.captures.length;
    const busy = await v.click({ at: { x: 5, y: 5 } });
    assert.ok(s.clock - t0 >= 1500 && s.clock - t0 <= 1700, `stopped at 1.5 s (${s.clock - t0} ms)`);
    assert.ok(s.captures.length - n0 < 30, "didn't wait for the frames to run out");
    assert.ok(busy.image, "still returns the latest picture");
    assert.equal(busy.isError, undefined);
  }
  {
    const { s, v } = fake();
    s.marks = [{ i: 3, name: "OK", type: "button", rect: { x: 100, y: 100, w: 60, h: 30 } }];
    await v.look({});
    s.frames = ["B"];
    const before = s.captures.length;
    const out = await v.click({ at: { x: 5, y: 5 } });
    const after = s.captures.slice(before);
    assert.equal(after.length, 3, "settled on plain captures, then one with boxes");
    assert.equal(after.at(-1)?.o.marks, true);
    assert.match(out.text, /3 OK \(button\)/);
    assert.equal(out.image?.data, "boxed");
  }
  // drag: both ends checked, the path between their screen points
  {
    const { s, v } = fake();
    await v.look({});
    const out = await v.drag({ from: { x: 100, y: 100 }, to: { x: 300, y: 200 } });
    assert.equal(out.isError, undefined);
    assert.deepEqual(s.pointer[0], { kind: "drag", path: dragPath({ x: WIN.x + 200, y: WIN.y + 200 }, { x: WIN.x + 600, y: WIN.y + 400 }) });
    assert.match(out.text, /^Dragged/);
    s.hit = (p) => (p.x === WIN.x + 600 ? { handle: 300, top: 300, root: 300, pid: 1234, own: false } : { ...APP });
    const half = await v.drag({ from: { x: 100, y: 100 }, to: { x: 300, y: 200 } });
    assert.match(half.text, /outside the window/);
    s.hit = (p) => (p.x === WIN.x + 200 ? { handle: 300, top: 300, root: 300, pid: 1234, own: false } : { ...APP });
    assert.match((await v.drag({ from: { x: 100, y: 100 }, to: { x: 300, y: 200 } })).text, /outside the window/);
    assert.match((await v.drag({ from: { x: 100, y: 100 }, to: { x: 3000, y: 200 } })).text, /outside the picture/);
    assert.equal(s.pointer.length, 1);
  }
  // move and scroll
  {
    const { s, v } = fake();
    await v.look({});
    assert.equal((await v.move({ at: { x: 10, y: 20 } })).isError, undefined);
    assert.deepEqual(s.pointer[0], { kind: "move", at: { x: WIN.x + 20, y: WIN.y + 40 } });
    await v.scroll({ at: { x: 10, y: 20 }, direction: "down" });
    assert.deepEqual(s.pointer[1], { kind: "scroll", at: { x: WIN.x + 20, y: WIN.y + 40 }, dx: 0, dy: 3 });
    await v.scroll({ at: { x: 10, y: 20 }, direction: "up", amount: 5 });
    assert.deepEqual(s.pointer[2], { kind: "scroll", at: { x: WIN.x + 20, y: WIN.y + 40 }, dx: 0, dy: -5 });
    await v.scroll({ at: { x: 10, y: 20 }, direction: "left", amount: 2 });
    assert.deepEqual(s.pointer[3], { kind: "scroll", at: { x: WIN.x + 20, y: WIN.y + 40 }, dx: -2, dy: 0 });
    const right = await v.scroll({ at: { x: 10, y: 20 }, direction: "right" });
    assert.deepEqual(s.pointer[4], { kind: "scroll", at: { x: WIN.x + 20, y: WIN.y + 40 }, dx: 3, dy: 0 });
    assert.match(right.text, /^Scrolled right 3/);
  }
  // zoom: a close-up of part of the picture; later actions keep the full picture's coordinates
  {
    const { s, v } = fake();
    await v.look({});
    const z = await v.zoom({ region: { x: 100, y: 50, w: 200, h: 100 } });
    assert.equal(z.isError, undefined);
    assert.deepEqual(s.captures.at(-1)?.o.region, { x: 200, y: 100, w: 400, h: 200 }, "window px");
    assert.equal(s.captures.at(-1)?.o.max, 1280);
    assert.ok(z.image);
    assert.match((await v.zoom({ region: { x: 2000, y: 50, w: 200, h: 100 } })).text, /outside the picture/);
    await v.click({ at: { x: 412, y: 300 } });
    assert.deepEqual(s.pointer[0], { kind: "click", at: { x: WIN.x + 824, y: WIN.y + 600 }, button: "left", count: 1 });
    s.rect = { ...WIN, y: 0 };
    assert.match((await v.zoom({ region: { x: 0, y: 0, w: 10, h: 10 } })).text, /moved/);
  }
  // picture: false — settles, but returns no picture and keeps the picture Chief is aiming from
  {
    const { s, v } = fake();
    await v.look({});
    const out = await v.click({ at: { x: 412, y: 300 }, picture: false });
    assert.equal(out.image, undefined);
    assert.match(out.text, /^Clicked/);
    s.rect = { ...WIN, x: 0 }; // the click moved the window: the next point is refused
    assert.match((await v.click({ at: { x: 412, y: 300 }, picture: false })).text, /moved/);
  }
  // at(): the checks and the hit, without acting
  {
    const { s, v } = fake();
    await v.look({});
    assert.deepEqual(await v.at({ x: 412, y: 300 }), { name: "Buy now", type: "Button" });
    assert.equal(s.pointer.length, 0);
    s.hit = () => ({ handle: 400, top: 400, root: 5, pid: 900, own: true, name: "Allow" });
    assert.deepEqual(await v.at({ x: 412, y: 300 }), {}, "Clowder's card over the point: no name");
    assert.equal(s.focused.length, 1, "only the look focused");
    assert.match(((await v.at({ x: 5000, y: 300 })) as { refused: string }).refused, /outside the picture/);
    s.rect = { ...WIN, x: 0 };
    assert.match(((await v.at({ x: 412, y: 300 })) as { refused: string }).refused, /moved/);
  }
  // at() on a box: its own control's name, even with something over it; an unknown box is refused
  {
    const { s, v } = fake();
    s.marks = [{ i: 12, name: "Place order", type: "button", rect: { x: 800, y: 580, w: 48, h: 40 } }];
    await v.look({});
    s.hit = () => ({ handle: 400, top: 400, root: 5, pid: 900, own: true, name: "Allow" });
    assert.deepEqual(await v.at({ box: 12 }), { name: "Place order", type: "button" });
    assert.match(((await v.at({ box: 99 })) as { refused: string }).refused, /no box 99/);
    assert.equal(s.pointer.length, 0);
  }
  // identity: a foreign always-on-top window over the centre at look time is never taken for the target
  {
    const { s, v } = fake();
    s.hit = () => ({ handle: 300, top: 300, root: 300, pid: 1234, own: false, name: "Picture in picture" });
    await v.look({});
    assert.equal(s.focused.length, 1, "focus succeeded");
    s.hit = (p) => (p.x === WIN.x + 20 ? { handle: 300, top: 300, root: 300, pid: 1234, own: false } : { handle: 5, top: 5, root: 5, pid: 900, own: false, name: "Buy now" });
    assert.match((await v.click({ at: { x: 10, y: 10 } })).text, /outside the window/, "a point on window 300 is refused");
    assert.equal((await v.click({ at: { x: 400, y: 300 } })).isError, undefined, "a point on the target is allowed");
    s.hit = () => ({ handle: 88, top: 5, root: 5, pid: 900, own: false }); // a child control of the target
    assert.equal((await v.click({ at: { x: 400, y: 300 } })).isError, undefined);
    assert.equal(s.pointer.length, 2);
  }
  // the target is an owned dialog (Windows: its root is the owner): its top-level window ties it
  {
    const { s, v } = fake();
    s.hit = () => ({ handle: 50, top: 5, root: 4, pid: 900, own: false }); // a child control at the dialog's centre
    await v.look({});
    s.hit = () => ({ handle: 51, top: 5, root: 4, pid: 900, own: false, name: "Save" });
    const out = await v.click({ at: { x: 10, y: 10 } });
    assert.equal(out.isError, undefined, "a control on the dialog");
    assert.match(out.text, /"Save"/);
    assert.deepEqual(await v.at({ x: 10, y: 10 }), { name: "Save" });
    s.hit = () => ({ handle: 41, top: 4, root: 4, pid: 900, own: false });
    assert.equal((await v.click({ at: { x: 10, y: 10 } })).isError, undefined, "the owner window: same root and process, allowed by the identity rule");
    s.hit = () => ({ handle: 300, top: 300, root: 300, pid: 1234, own: false });
    assert.match((await v.click({ at: { x: 10, y: 10 } })).text, /outside the window/);
    assert.deepEqual(await v.at({ x: 10, y: 10 }), {});
    assert.equal(s.pointer.length, 2);
  }
  // a top-level window that is the target counts even when the look's sample wasn't adopted
  {
    const { s, v } = fake();
    s.hit = () => ({ handle: 300, top: 300, root: 300, pid: 1234, own: false });
    await v.look({});
    s.hit = () => ({ handle: 60, top: 5, root: 4, pid: 901, own: false });
    assert.equal((await v.click({ at: { x: 10, y: 10 } })).isError, undefined);
  }
  // focusing moved the window: refused after the focus, before any hit or input
  {
    const { s, v } = fake();
    await v.look({});
    s.focusMoves = { ...WIN, x: 0, y: 0 };
    const h0 = s.hits.length;
    assert.equal((await v.click({ at: { x: 10, y: 10 } })).text, "The window moved since your last look. Look again.");
    assert.equal(s.hits.length, h0);
    assert.equal(s.pointer.length, 0);
  }
  // a look that fails leaves nothing to aim from
  {
    const { s, v } = fake();
    await v.look({});
    const deps = (v as unknown as { d: VisionDeps }).d;
    const real = deps.capture;
    deps.capture = async () => {
      throw new Error("The helper stopped.");
    };
    const out = await v.look({});
    assert.equal(out.isError, true);
    assert.equal(out.text, "The helper stopped.");
    deps.capture = real;
    assert.match((await v.click({ at: { x: 1, y: 1 } })).text, /Look at the window first/);
    assert.equal(s.pointer.length, 0);
  }
  // the window closes after a click: the outcome says so, and the next point needs a new look
  {
    const { s, v } = fake();
    await v.look({});
    const deps = (v as unknown as { d: VisionDeps }).d;
    const real = deps.capture;
    deps.capture = async () => {
      throw new Error("That window is closed.");
    };
    const out = await v.click({ at: { x: 1, y: 1 } });
    assert.equal(out.isError, undefined, "the click itself happened");
    assert.match(out.text, /That window is closed/);
    assert.equal(out.image, undefined);
    deps.capture = real;
    assert.match((await v.click({ at: { x: 1, y: 1 } })).text, /Look at the window first/);
    assert.equal(s.pointer.length, 1);
  }
  console.log("vision: ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
