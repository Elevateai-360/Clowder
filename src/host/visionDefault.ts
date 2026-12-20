// The vision executor wired to the real computer-use helper and Electron's image codec (kept apart from vision.ts,
// so that one runs under plain node in its checks).
import { nativeImage } from "electron";
import { captureWindow, focusWindow, hitTest, pointer, screenNow, windowRect, windowTitle } from "./computer";
import { Vision } from "./vision";

export function defaultVision(): Vision {
  return new Vision({
    capture: captureWindow,
    rect: windowRect,
    hit: hitTest,
    pointer,
    focus: focusWindow,
    target: () => screenNow().target,
    title: (h) => windowTitle(h),
    decode: (jpeg) => {
      const img = nativeImage.createFromBuffer(Buffer.from(jpeg, "base64"));
      const { width, height } = img.getSize();
      return { bgra: new Uint8Array(img.toBitmap()), width, height };
    },
    encode: (bgra, width, height) => nativeImage.createFromBitmap(Buffer.from(bgra), { width, height }).toJPEG(75).toString("base64"),
    sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  });
}
