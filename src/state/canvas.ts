/**
 * Opening the canvas window (components/CanvasWindow.tsx, loaded on first use).
 * Canvases are .excalidraw files in the agent's working folder, so they live
 * with the project and agents can edit them too (canvas_read / canvas_edit).
 */
import { toast } from "./actions";
import { setUi, type CanvasTarget } from "./store";

export const isCanvasFile = (path: string) => /\.excalidraw$/i.test(path);

/** The desktop app can save canvases; the browser preview can't. */
export const canvasAvailable = () => !!window.desktop?.files?.writeCanvas;

export function openCanvas(target: Omit<CanvasTarget, "key">): void {
  if (!canvasAvailable()) {
    toast("The canvas needs the desktop app");
    return;
  }
  setUi({ canvas: { ...target, key: Date.now() } });
}

export function closeCanvas(): void {
  setUi({ canvas: null });
}
