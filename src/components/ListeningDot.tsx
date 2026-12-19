import { useEffect, useRef, useState } from "react";
import { AudioLines, Clock3, Mic, MicOff, Power, SlidersHorizontal, Square } from "lucide-react";
import { voiceControls, type VoiceAction } from "../lib/voiceControls";
import type { VoiceListenStatus } from "../lib/voiceListen";

const ITEM = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12px] text-ink-secondary transition-colors hover:bg-white/[0.07] hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/60";
const icons = { stop: Square, hour: Clock3, mute: MicOff, unmute: Mic, off: Power };

export function ListeningDot({ onSettings }: { onSettings: () => void }) {
  const [error, setError] = useState(false);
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
    let initial = true;
    void api.get().then((s) => { if (initial) setStatus(s.status); }).catch(() => { if (initial) setError(true); });
    const off = api.onStatus((s) => {
      initial = false;
      setError(false);
      setStatus(s);
    });
    const offSettings = api.onOpenSettings(() => {
      setOpen(false);
      onSettings();
    });
    return () => {
      initial = false;
      off();
      offSettings();
    };
  }, [api, onSettings]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  if (!api || (!status && !error)) return null;
  const { label, actions } = status ? voiceControls(status) : { label: "Voice unavailable", actions: [] };
  const active = status?.inUse || status?.phase === "listening";
  const Icon = status?.inUse ? AudioLines : status?.phase === "muted" ? MicOff : Mic;
  const run = async (action: VoiceAction) => {
    try {
      const selected = document.activeElement;
      await api.action(action);
      if (document.activeElement === selected || document.activeElement === document.body) close();
    } catch {
      setError(true);
    }
  };

  return (
    <div ref={box} className="no-drag relative mr-1" onKeyDown={(event) => {
      if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Voice controls"
        title={label}
        aria-describedby="voice-status"
        aria-controls="voice-dot-panel"
        aria-expanded={open}
        className="relative grid size-[22px] place-items-center rounded-md text-ink-secondary transition-colors hover:bg-white/[0.07] hover:text-ink aria-expanded:bg-white/10 aria-expanded:text-ink"
      >
        <Icon size={15} />
        {active && <span className="absolute right-0 top-0 size-1.5 rounded-full bg-[#ff716d] ring-2 ring-canvas" />}
      </button>
      <div id="voice-dot-panel" hidden={!open} inert={!open} className="voice-controls absolute right-0 top-full z-50 mt-1 w-60 rounded-[14px] bg-card p-1.5 shadow-xl ring-1 ring-white/10">
        <div className="mb-1 flex items-center gap-2.5 border-b border-white/[0.08] px-2 py-2.5">
          <span className={`grid size-8 shrink-0 place-items-center rounded-[10px] ${active ? "bg-[#ff716d]/10 text-[#ff716d]" : "bg-accent/10 text-accent"}`}>
            <Icon size={17} />
          </span>
          <div>
            <div className="text-[13px] font-medium text-ink">Voice controls</div>
            <div role="status" id="voice-status" className="text-[11.5px] text-ink-secondary">{label}</div>
          </div>
        </div>
        {error && <div role="alert" className="px-2 py-1 text-xs text-ink">Could not reach voice controls. Check voice settings.</div>}
        {actions.map(({ action, label }) => {
          const ActionIcon = icons[action];
          return <button type="button" key={action} className={ITEM} onClick={() => void run(action)}>
            <ActionIcon size={14} />{label}
          </button>;
        })}
        <button type="button" className={ITEM} onClick={() => { close(); onSettings(); }}>
          <SlidersHorizontal size={14} />Voice settings
        </button>
      </div>
    </div>
  );
}
