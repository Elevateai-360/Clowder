import { useEffect, useRef, useState } from "react";
import type { VoiceListenStatus } from "../lib/voiceListen";

const ITEM = "block w-full px-3 py-1.5 text-left text-[12px] text-ink-secondary transition-colors hover:bg-white/[0.07] hover:text-ink";

/** Accessible name for the dot: the muted state must not rely on colour alone. */
export function dotLabel(muted: boolean, inUse = false): string {
  if (inUse) return "Hey Chief is in use";
  return muted ? "Hey Chief is muted" : "Listening for Hey Chief";
}

/** Title-bar dot: red while "Hey Chief" listens, grey while muted, ringed while it is in use. Click for mute and off. */
export function ListeningDot() {
  // Windows-only for now: elsewhere the dot never shows
  const api = typeof window === "undefined" || window.desktop?.platform !== "win32" ? undefined : window.desktop?.voiceListen;
  const [status, setStatus] = useState<VoiceListenStatus | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!api) return;
    let live = true;
    void api.get().then((s) => live && setStatus(s.status)).catch(() => undefined);
    const off = api.onStatus((s) => live && setStatus(s));
    return () => {
      live = false;
      off();
    };
  }, [api]);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const phase = status?.phase;
  if (!api || (phase !== "listening" && phase !== "muted")) return null;
  const muted = phase === "muted";
  const inUse = status?.inUse === true;
  const run = (fn: () => Promise<unknown>) => {
    close();
    void fn().catch(() => undefined);
  };

  return (
    <div ref={box} className="no-drag relative mr-1">
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={dotLabel(muted, inUse)}
        title={dotLabel(muted, inUse)}
        aria-controls="voice-dot-panel"
        aria-expanded={open}
        className="grid size-[22px] place-items-center rounded-md transition-colors hover:bg-white/[0.07]"
      >
        <span className={`size-2 rounded-full transition-[background-color,box-shadow] duration-150 ${inUse ? "shadow-[0_0_0_2px_rgba(255,255,255,0.45)]" : ""} ${muted ? "bg-white/35" : "bg-[#ef4444]"}`} />
      </button>
      {open && (
        <div id="voice-dot-panel" className="select-pop absolute right-0 top-full z-50 mt-1 w-48 overflow-hidden rounded-[10px] bg-card py-1 shadow-lg ring-1 ring-white/[0.08]">
          {muted ? (
            <button type="button" className={ITEM} onClick={() => run(() => api.mute("unmute"))}>
              Unmute
            </button>
          ) : (
            <>
              <button type="button" className={ITEM} onClick={() => run(() => api.mute(60))}>
                Mute for 1 hour
              </button>
              <button type="button" className={ITEM} onClick={() => run(() => api.mute("forever"))}>
                Mute until I unmute
              </button>
            </>
          )}
          <button type="button" className={ITEM} onClick={() => run(() => api.set({ enabled: false }))}>
            Turn off
          </button>
        </div>
      )}
    </div>
  );
}
