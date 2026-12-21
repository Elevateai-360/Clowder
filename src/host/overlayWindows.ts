/**
 * Clowder's small helper windows (the follow-along ring, the quick box). They are never "the main window":
 * code that looks for it, or broadcasts to every window, skips these.
 */
const overlays = new Set<number>();

export function markOverlay(w: { id: number; once: (e: "closed", fn: () => void) => unknown }): void {
  const id = w.id;
  overlays.add(id);
  w.once("closed", () => overlays.delete(id));
}

export function isOverlayWindow(w: { id: number } | null | undefined): boolean {
  return !!w && overlays.has(w.id);
}
