import { useEffect, useState } from "react";
import { Minus, PanelLeft, Settings, Square, X } from "lucide-react";
import { openSheet } from "../state/actions";
import { ListeningDot } from "./ListeningDot";

const openVoiceSettings = () => openSheet("settings", { section: "voice" });

interface WindowFrameBarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
}

/**
 * The window frame's top bar, as the shipped desktop app draws it on Windows
 * and Linux: a 28px drag strip with the app's own caption buttons on the right,
 * because hiding the native title bar removes them too.
 */
export function WindowFrameBar({ sidebarOpen, onToggleSidebar }: WindowFrameBarProps) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const api = window.desktop;
    if (!api) return;
    void api.isMaximized().then(setMaximized);
    return api.onMaximizeChange(setMaximized);
  }, []);

  const api = window.desktop;

  return (
    <div
      className="drag-region flex h-7 shrink-0 items-center gap-1 border-b border-white/[0.05] bg-canvas pl-2 pr-0"
    >
      <button
        type="button"
        onClick={onToggleSidebar}
        aria-label={sidebarOpen ? "Hide bots panel" : "Show bots panel"}
        aria-pressed={sidebarOpen}
        className="no-drag grid size-[22px] place-items-center rounded-md text-ink-secondary transition-colors hover:bg-white/[0.07] hover:text-ink"
      >
        <PanelLeft size={14} strokeWidth={1.9} />
      </button>

      <span className="flex select-none items-center gap-1.5 text-[11.5px] font-medium tracking-[0.01em] text-ink-tertiary">
        <img src="./icon.png" alt="" width={14} height={14} className="rounded-[3px]" draggable={false} />
        Clowder
      </span>

      <div className="flex-1" />

      <ListeningDot onSettings={openVoiceSettings} />

      <button
        type="button"
        onClick={() => openSheet("settings")}
        aria-label="Settings"
        title="Settings"
        className="no-drag mr-1 grid size-[22px] place-items-center rounded-md text-ink-secondary transition-colors hover:bg-white/[0.07] hover:text-ink"
      >
        <Settings size={14} strokeWidth={1.9} />
      </button>

      <div className="no-drag flex h-7 items-stretch">
        <CaptionButton label="Minimize" onClick={() => api?.minimize()}>
          <Minus size={14} strokeWidth={1.6} />
        </CaptionButton>
        <CaptionButton
          label={maximized ? "Restore" : "Maximize"}
          onClick={() => api?.toggleMaximize().then(setMaximized)}
        >
          {maximized ? <RestoreGlyph /> : <Square size={11.5} strokeWidth={1.6} />}
        </CaptionButton>
        <CaptionButton label="Close" danger onClick={() => api?.close()}>
          <X size={15} strokeWidth={1.6} />
        </CaptionButton>
      </div>
    </div>
  );
}

function CaptionButton({
  children,
  label,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`grid w-[46px] place-items-center text-ink-secondary transition-colors ${
        danger
          ? "hover:bg-[#c42b1c] hover:text-accent-ink"
          : "hover:bg-white/[0.08] hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function RestoreGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
      <rect x="1" y="3.2" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4 3V2.2A1.2 1.2 0 0 1 5.2 1H10a1.2 1.2 0 0 1 1.2 1.2v5.4A1.2 1.2 0 0 1 10 8.8h-.6" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}
