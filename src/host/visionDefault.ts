// The vision executor wired to the real computer-use helper and Electron's image codec (kept apart from vision.ts,
// so that one runs under plain node in its checks).
import { nativeImage, screen } from "electron";
import { captureWindow, focusWindow, hitTest, pointer, screenNow, windowRect, windowTitle, type PointerAction } from "./computer";
import { FOLLOW_TIMING, glide, glidePath, spotlight, type SpotlightDeps } from "./followAlong";
import { hideSpotlight, showSpotlight } from "./spotlightOverlay";
import { followAlongMode, takeoverPaused } from "./takeover";
import { Vision } from "./vision";
import type { Pt } from "./visionGeometry";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The follow-along ring, as computer.ts and vision mode use it. */
export const followDeps: SpotlightDeps = { mode: followAlongMode, show: showSpotlight, hide: hideSpotlight, sleep, paused: takeoverPaused };

/** where the real pointer is, in the helper's screen px (physical on Windows) */
function cursor(): Pt {
  const p = screen.getCursorScreenPoint();
  return process.platform === "win32" ? screen.dipToScreenPoint(p) : p;
}

/**
 * Follow along in vision mode: the ring shows on the point while the real pointer glides there, the ring goes,
 * then the click, drag or scroll. A plain move only glides. The user taking over meanwhile cancels the action.
 */
async function followPointer(o: PointerAction): Promise<void> {
  const mode = followAlongMode();
  if (mode === "off") return pointer(o);
  const at = o.kind === "drag" ? o.path[0]! : o.at;
  const { hold, glide: glideMs } = FOLLOW_TIMING[mode];
  const started = Date.now();
  let ringed = false;
  if (o.kind !== "move") ringed = await showSpotlight(at).then(() => true, () => false);
  try {
    await glide(glidePath(cursor(), at, glideMs), (p) => pointer({ kind: "move", at: p }), sleep);
    const left = hold - (Date.now() - started);
    if (ringed && left > 0) await sleep(left);
  } finally {
    if (ringed) await hideSpotlight().catch(() => undefined);
  }
  if (takeoverPaused()) throw new Error("The user started using the computer just before it, so nothing was done. Look again before you act.");
  await pointer(o);
}

export function defaultVision(): Vision {
  return new Vision({
    capture: captureWindow,
    rect: windowRect,
    hit: hitTest,
    pointer: followPointer,
    focus: focusWindow,
    target: () => screenNow().target,
    title: (h) => windowTitle(h),
    decode: (jpeg) => {
      const img = nativeImage.createFromBuffer(Buffer.from(jpeg, "base64"));
      const { width, height } = img.getSize();
      return { bgra: new Uint8Array(img.toBitmap()), width, height };
    },
    encode: (bgra, width, height) => nativeImage.createFromBitmap(Buffer.from(bgra), { width, height }).toJPEG(75).toString("base64"),
    sleep,
    now: () => Date.now(),
  });
}

/** computer.ts's click and typing into a numbered control show the ring first */
export const followControl = (target: Parameters<typeof spotlight>[0]) => spotlight(target, followDeps);
