import { useEffect } from "react";
import { useApp } from "../state/store";

/**
 * Clowder's own cursor: a crisp arrow with a soft accent rim, and the same
 * arrow with a small paw badge over things you can click. The operating system
 * draws it (CSS `cursor: url(...)`), so it never lags behind the pointer.
 * Text fields keep the normal I-beam; see the `.app-cursor` rules in styles.css.
 * Off with Settings → Appearance → Clowder cursor (people who use the system's
 * large or high-contrast pointers keep theirs).
 */
const ARROW = "M3.2 2.2v16.6l4.3-4.1 2.9 6.6 2.6-1.1-2.8-6.4h5.9z";

function arrowSvg(accent: string, size: number, paw: boolean): string {
  const badge = paw
    ? `<circle cx="18" cy="18.2" r="5.2" fill="${accent}" stroke="#fff" stroke-width="1.1"/>` +
      `<ellipse cx="18" cy="19.5" rx="1.9" ry="1.5" fill="#fff"/>` +
      `<circle cx="15.9" cy="17.3" r=".85" fill="#fff"/><circle cx="17.2" cy="16.1" r=".85" fill="#fff"/>` +
      `<circle cx="18.8" cy="16.1" r=".85" fill="#fff"/><circle cx="20.1" cy="17.3" r=".85" fill="#fff"/>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">` +
    `<path d="${ARROW}" fill="none" stroke="${accent}" stroke-opacity=".55" stroke-width="3.4" stroke-linejoin="round"/>` +
    `<path d="${ARROW}" fill="#111113" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/>` +
    badge +
    `</svg>`
  );
}

const url = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

/** 1x and 2x images so the cursor stays sharp on high-density screens; the hot spot is the arrow's tip. */
function cursorValue(accent: string, paw: boolean, fallback: string): string {
  const one = url(arrowSvg(accent, 24, paw));
  const two = url(arrowSvg(accent, 48, paw));
  const set = `image-set(${one} 1x, ${two} 2x) 3 2, ${fallback}`;
  return CSS.supports("cursor", set) ? set : `${one} 3 2, ${fallback}`;
}

const SAFE_HEX = /^#[0-9a-f]{3,8}$/i;

export function useAppCursor(): void {
  const accent = useApp((s) => s.prefs.accent);
  const on = useApp((s) => s.prefs.cursor !== false);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("app-cursor", on);
    if (!on) return;
    const color = SAFE_HEX.test(accent) ? accent : "#1084fe";
    root.style.setProperty("--cursor-arrow", cursorValue(color, false, "default"));
    root.style.setProperty("--cursor-hand", cursorValue(color, true, "pointer"));
  }, [accent, on]);
}
