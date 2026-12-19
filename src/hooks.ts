import { useEffect, useRef, useState } from "react";

/** True while the viewport is at or below `query`'s breakpoint. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/** Only the front dialog should handle Escape. Keep the listener in place
 * when the app's other shortcuts cause a synchronous render. */
export function useDialogEscape(onClose: () => void) {
  const container = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
      const dialogs = document.querySelectorAll('[aria-modal="true"]');
      const front = dialogs[dialogs.length - 1];
      if (front && container.current?.contains(front)) {
        event.preventDefault();
        close.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return container;
}

/** Calls `handler` on a pointer press or Escape outside `ref`. */
export function useDismiss(
  ref: React.RefObject<HTMLElement | null>,
  handler: () => void,
  active = true,
): void {
  const saved = useRef(handler);
  saved.current = handler;

  useEffect(() => {
    if (!active) return;
    const onPointer = (e: PointerEvent) => {
      const el = ref.current;
      if (!el || el.contains(e.target as Node)) return;
      // Allow a press on this menu's own trigger to toggle it. Other menus
      // must still see the press so they can close.
      if (el.id && e.target instanceof Element && e.target.closest("[aria-controls]")?.getAttribute("aria-controls") === el.id) return;
      saved.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = ref.current;
      if (el?.contains(document.activeElement)) {
        const trigger = el.id
          ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(el.id)}"]`)
          : el.querySelector<HTMLElement>('button[aria-expanded="true"]');
        trigger?.focus({ preventScroll: true });
      }
      saved.current();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, active]);
}

/** A short physical press even when pointer down and up fall in one frame.
 * Use the independent scale property so entrance and position transforms stay intact. */
export function usePressFeedback() {
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const running = new WeakMap<HTMLElement, Animation>();
    const press = (event: PointerEvent | KeyboardEvent) => {
      if (reduce.matches || document.documentElement.classList.contains("reduce-motion")) return;
      if (event instanceof KeyboardEvent ? event.repeat || ![" ", "Enter"].includes(event.key) : event.button !== 0) return;
      if (!(event.target instanceof Element)) return;
      const el = event.target.closest<HTMLElement>('button, [role="option"], summary');
      if (!el || el.matches(':disabled, [aria-disabled="true"], [role="switch"], .bg-accent, .lift, .upgrade-btn, .crew-keys button, .absolute.inset-0')) return;
      if (el.offsetWidth > 375 || el.offsetHeight > 100) return;
      running.get(el)?.cancel();
      const scale = Math.max(.92, 1 - 4 / Math.max(1, el.offsetWidth));
      const animation = el.animate([{ scale: "1" }, { scale: String(scale), offset: .32 }, { scale: "1" }], {
        duration: 250, easing: "ease-out", composite: "add",
      });
      running.set(el, animation);
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", press, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", press, true);
    };
  }, []);
}

/** Pointer position normalised to −1…1 over the viewport, for mascot eyes. */
export function usePointerVector(enabled = true): { x: number; y: number } {
  const [vec, setVec] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const x = (e.clientX / window.innerWidth) * 2 - 1;
        const y = (e.clientY / window.innerHeight) * 2 - 1;
        setVec({ x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) });
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled]);

  return vec;
}
