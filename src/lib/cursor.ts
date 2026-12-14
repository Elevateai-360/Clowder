import { useEffect } from "react";
import { useApp } from "../state/store";

/**
 * Clowder's own cursors: the Invoker cat-paw set, one look for dark mode and one for light.
 * The images are in public/cursors/<theme>/<32|64>/<action>.png (the source pack, with its
 * sheet and 96px sizes, is in design/cursor-pack). The operating system draws them (CSS
 * `cursor: url(...)`), so they never lag behind the pointer.
 *
 * This sets --cur-dark-<action> and --cur-light-<action> on <html>; styles.css picks the set
 * for the theme (the opposite one, for contrast: white paws on dark, dark paws on light).
 * Off with Settings → Appearance → Clowder cursor (people with large or high-contrast system
 * pointers keep theirs).
 */

type Theme = "dark" | "light";

/** Action → the CSS cursor it falls back to, and its hot spot at 32px per theme (from the pack's manifest, checked by eye). */
const CURSORS: Record<string, { fallback: string; hot: Record<Theme, [number, number]> }> = {
  default: { fallback: "default", hot: { dark: [15, 4], light: [15, 4] } },
  pointer: { fallback: "pointer", hot: { dark: [6, 4], light: [5, 4] } },
  help: { fallback: "help", hot: { dark: [4, 4], light: [4, 4] } },
  wait: { fallback: "wait", hot: { dark: [14, 12], light: [14, 12] } },
  progress: { fallback: "progress", hot: { dark: [10, 7], light: [10, 8] } },
  drag: { fallback: "grab", hot: { dark: [11, 6], light: [10, 6] } },
  move: { fallback: "move", hot: { dark: [16, 16], light: [16, 16] } },
  "not-allowed": { fallback: "not-allowed", hot: { dark: [11, 5], light: [11, 6] } },
  "nwse-resize": { fallback: "nwse-resize", hot: { dark: [21, 10], light: [21, 9] } },
  "nesw-resize": { fallback: "nesw-resize", hot: { dark: [21, 9], light: [21, 9] } },
  "ns-resize": { fallback: "ns-resize", hot: { dark: [16, 16], light: [16, 16] } },
  "ew-resize": { fallback: "ew-resize", hot: { dark: [17, 6], light: [16, 7] } },
  text: { fallback: "text", hot: { dark: [25, 20], light: [26, 20] } },
  crosshair: { fallback: "crosshair", hot: { dark: [16, 15], light: [16, 16] } },
};

const fileUrl = (theme: Theme, size: 32 | 64, action: string) =>
  `url("${new URL(`cursors/${theme}/${size}/${action}.png`, document.baseURI).href}")`;

/** 1x and 2x images so the cursor stays sharp on high-density screens. */
function cursorValue(theme: Theme, action: string): string {
  const { fallback, hot } = CURSORS[action];
  const [x, y] = hot[theme];
  const set = `image-set(${fileUrl(theme, 32, action)} 1x, ${fileUrl(theme, 64, action)} 2x) ${x} ${y}, ${fallback}`;
  return CSS.supports("cursor", set) ? set : `${fileUrl(theme, 32, action)} ${x} ${y}, ${fallback}`;
}

export function useAppCursor(): void {
  const on = useApp((s) => s.prefs.cursor !== false);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("app-cursor", on);
    if (!on) return;
    for (const action of Object.keys(CURSORS)) {
      for (const theme of ["dark", "light"] as const) root.style.setProperty(`--cur-${theme}-${action}`, cursorValue(theme, action));
    }
  }, [on]);
}
