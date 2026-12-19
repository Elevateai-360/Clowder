import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Menu, Monitor, Plus, TerminalSquare, X } from "lucide-react";
import { ACP_PRESETS } from "../host/protocol";
import { resolveModel } from "../lib/providers";
import { closeTab, newThread, openSheet, selectThread } from "../state/actions";
import { setUi, useApp } from "../state/store";
import type { Bot, Thread } from "../types";
import { CatAvatar } from "./CatAvatar";
import { BrandMark, ModelPicker } from "./ModelPicker";
import { NoticeBell, ThreadMenu } from "./ThreadMenu";

export function ChatHeader({ bot, activeThread }: { bot: Bot; activeThread?: Thread }) {
  const connections = useApp((s) => s.connections);
  const threads = useApp((s) => s.threads);
  const tabsByBot = useApp((s) => s.openTabsByBot);
  const running = useApp((s) => s.running);
  const avatar = useApp((s) => s.avatar[bot.id] ?? "idle");
  const pickerOpen = useApp((s) => s.ui.pickerOpen);
  const right = useApp((s) => s.ui.right);

  const { connection, model } = resolveModel(bot.modelId, connections);
  let tabs = (tabsByBot[bot.id] ?? []).map((id) => threads[id]).filter((t): t is Thread => !!t);
  if (activeThread && !tabs.some((t) => t.id === activeThread.id)) tabs = [...tabs, activeThread];

  // a highlight that glides between tabs
  const strip = useRef<HTMLDivElement>(null);
  const [glide, setGlide] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    setGlide(el ? { left: el.offsetLeft, width: el.offsetWidth } : null);
  }, [activeThread?.id, tabs.length, activeThread?.title]);

  return (
    <header className="drag-region relative flex min-h-[56px] shrink-0 flex-wrap items-center gap-2 px-3 py-2 sm:flex-nowrap sm:px-4">
      <button
        type="button"
        onClick={() => setUi({ navOpen: true })}
        aria-label="Open agents"
        className="no-drag grid size-9 place-items-center rounded-lg text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink lg:hidden"
      >
        <Menu size={19} strokeWidth={1.9} />
      </button>

      <div className="contents sm:flex sm:min-w-0 sm:flex-1 sm:justify-center">
        <div className="no-drag contents min-w-0 max-w-full items-center gap-1 rounded-full sm:flex sm:bg-white/[0.045] sm:p-1 sm:pl-1.5 sm:ring-1 sm:ring-white/[0.05]">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 sm:max-w-[140px] sm:flex-auto sm:pr-1.5" title={bot.role}>
            <CatAvatar bot={bot} state={avatar} size={24} />
            <span className="truncate text-[13.5px] font-semibold text-ink">{bot.name}</span>
          </span>

          <div ref={strip} className="relative order-last flex min-w-0 basis-full items-center gap-0.5 overflow-x-auto no-scrollbar empty:hidden sm:order-none sm:basis-auto">
            {glide && (
              <span
                aria-hidden
                className="absolute top-0 h-full rounded-full bg-white/[0.1] transition-[left,width] duration-250 ease-quint"
                style={{ left: glide.left, width: glide.width }}
              />
            )}
            {tabs.map((t) => {
              const active = t.id === activeThread?.id;
              return (
                <div
                  key={t.id}
                  data-active={active}
                  className={`group relative flex h-7 shrink-0 items-center rounded-full text-[12.5px] transition-colors ${
                    active ? "text-ink" : "text-ink-tertiary hover:text-ink-secondary"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => selectThread(t.id)}
                    className="flex h-full max-w-[150px] items-center gap-1.5 truncate pl-3 pr-2"
                    title={t.title}
                  >
                    {running[t.id] && <span className="size-[6px] shrink-0 animate-pulse-dot rounded-full bg-accent" />}
                    {t.parentId && <span className="text-ink-tertiary">↳</span>}
                    <span className="truncate">{t.title}</span>
                  </button>
                  {tabs.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Close ${t.title}`}
                      onClick={() => closeTab(bot.id, t.id)}
                      className="mr-1 grid size-4 place-items-center rounded-full transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover:bg-white/[0.12]"
                    >
                      <X size={10} strokeWidth={2.4} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => newThread(bot.id)}
            title="New thread"
            aria-label="New thread"
            className="grid size-7 shrink-0 place-items-center rounded-full text-ink-tertiary transition hover:bg-white/[0.08] hover:text-ink"
          >
            <Plus size={14} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      <div className="no-drag flex shrink-0 items-center gap-1.5">
        {bot.engine?.kind === "acp" ? (
          // a CLI agent picks its own model; the chip says what runs it and opens its settings
          <button
            type="button"
            onClick={() => openSheet("agent", { botId: bot.id })}
            title={bot.engine.command}
            className="flex h-8 items-center gap-1.5 rounded-full bg-white/[0.045] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.05] transition hover:bg-white/[0.08]"
          >
            <TerminalSquare size={14} className="text-ink-secondary" />
            <span className="hidden max-w-[170px] truncate md:inline">{ACP_PRESETS[bot.engine.preset]?.name ?? "Custom"} · CLI agent</span>
          </button>
        ) : (
        <div className="relative">
          <button
            type="button"
            aria-controls={pickerOpen ? "model-picker" : undefined}
            onClick={() => setUi({ pickerOpen: !pickerOpen })}
            aria-label={`Choose model: ${model.label}`}
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            className="flex h-8 items-center gap-1.5 rounded-full bg-white/[0.045] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.05] transition hover:bg-white/[0.08]"
          >
            <BrandMark connection={connection} size={14} />
            <span className="hidden max-w-[170px] truncate md:inline">{model.label}</span>
            <UsageBars />
            <ChevronDown size={13} strokeWidth={2.2} className={`text-ink-secondary transition-transform duration-200 ${pickerOpen ? "rotate-180" : ""}`} />
          </button>
          {pickerOpen && <ModelPicker bot={bot} onClose={() => setUi({ pickerOpen: false })} />}
        </div>
        )}

        <button
          type="button"
          onClick={() => setUi({ right: right === "computer" ? null : "computer" })}
          aria-label="Computer panel"
          aria-pressed={right === "computer"}
          title="Screen, browser, data and files"
          className={`grid size-8 place-items-center rounded-full transition ${
            right === "computer" ? "bg-accent/15 text-accent" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"
          }`}
        >
          <Monitor size={16} strokeWidth={1.9} />
        </button>
        <NoticeBell />
        <ThreadMenu bot={bot} thread={activeThread} />
      </div>
    </header>
  );
}

/** the little signal-strength glyph from the reference pill */
function UsageBars() {
  return (
    <span className="hidden items-end gap-[1.5px] sm:flex" aria-hidden>
      {[5, 7, 9, 11].map((h, i) => (
        <span key={h} style={{ height: h }} className={`w-[2px] rounded-full ${i < 3 ? "bg-ink-secondary" : "bg-ink-tertiary/50"}`} />
      ))}
    </span>
  );
}
