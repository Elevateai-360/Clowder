import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Bell,
  Copy,
  Crown,
  EyeOff,
  FolderInput,
  FolderOutput,
  Pencil,
  Pin,
  Share2,
  SquareStack,
  Trash2,
} from "lucide-react";
import type { Bot } from "../types";

export interface MenuAnchor {
  botId: string;
  x: number;
  y: number;
}

interface ContextMenuProps {
  anchor: MenuAnchor;
  bot: Bot;
  onClose: () => void;
  onAction: (action: string, botId: string) => void;
}

const MENU_WIDTH = 252;

export function ContextMenu({ anchor, bot, onClose, onAction }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: anchor.x, y: anchor.y });

  // keep the menu inside the viewport, the way the native menu is clamped
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const x = Math.min(anchor.x, window.innerWidth - width - 8);
    const y = Math.min(anchor.y, window.innerHeight - height - 8);
    setPos({ x: Math.max(8, x), y: Math.max(8, y) });
  }, [anchor]);

  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const item = (
    label: string,
    Icon: typeof Pin,
    action: string,
    opts: { disabled?: boolean; danger?: boolean } = {},
  ) => (
    <button
      key={action}
      type="button"
      role="menuitem"
      disabled={opts.disabled}
      onClick={() => {
        onAction(action, bot.id);
        onClose();
      }}
      className={`flex w-full items-center gap-3 rounded-[8px] px-2.5 py-[9px] text-left text-[13.5px] transition-colors disabled:cursor-default disabled:text-ink-tertiary/70 ${
        opts.danger
          ? "text-[#ff6b62] hover:bg-[#ff6b62]/12"
          : "text-ink hover:bg-white/[0.07]"
      }`}
    >
      <Icon size={15.5} strokeWidth={1.8} className={opts.danger ? "" : "text-ink-tertiary"} />
      {label}
    </button>
  );

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`Actions for ${bot.name}`}
      style={{ left: pos.x, top: pos.y, width: MENU_WIDTH }}
      className="fixed z-50 animate-pop-in rounded-[12px] border border-white/[0.07] bg-surface p-1.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.85)]"
    >
      {item("Pin", Pin, "pin")}
      {item("Make Chief of Staff", Crown, "chief")}
      {item("New thread", FolderInput, "newthread")}

      <div className="my-1.5 h-px bg-white/[0.08]" />

      {item("Mark as Unread", Bell, "unread")}

      <div className="my-1.5 h-px bg-white/[0.08]" />

      {item("Edit Profile", Pencil, "edit")}
      {item("Share agent", Share2, "share")}
      {item("Export to a folder", FolderOutput, "export")}
      {item("Duplicate", Copy, "duplicate")}
      {item("Copy agent ID", SquareStack, "copyid")}
      {item("Hide from sidebar", EyeOff, "hide")}

      <div className="my-1.5 h-px bg-white/[0.08]" />

      {item("Delete", Trash2, "delete", { danger: true })}
    </div>
  );
}
