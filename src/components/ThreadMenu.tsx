import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bell, Bug, ChevronDown, ChevronUp, Clipboard, Download, MoreHorizontal, RotateCcw, Search, Star, Timer, X } from "lucide-react";
import { clearNotices, markNoticesRead } from "../lib/notify";
import { formatAgo } from "../lib/schedule";
import { withoutWrappers } from "../lib/outsideData";
import { newThread, selectThread, toast, updateBot } from "../state/actions";
import { getState, setUi, useApp } from "../state/store";
import type { Bot, Message, Thread } from "../types";
import type { AuditEvent } from "../host/protocol";

/* ------------------------------------------------------------- export */

function messageMarkdown(m: Message, thread: Thread): string | null {
  const s = getState();
  const who =
    m.author === "user" ? s.prefs.displayName || "You" : m.author === "system" ? "System" : (s.bots.find((b) => b.id === (m.botId ?? thread.botId))?.name ?? "Agent");
  const b = m.body;
  const text =
    b.kind === "text"
      ? b.text
      : b.kind === "handoff"
        ? `Asked a teammate: ${b.question}${b.answer ? `\n\nAnswer: ${b.answer}` : ""}`
        : b.kind === "error"
          ? `⚠ ${b.text}`
          : b.kind === "question"
            ? `${b.title}\n${b.prompt}`
            : b.kind === "approval"
              ? `Approval (${b.status}): ${b.summary}`
              : null;
  if (!text?.trim()) return null;
  // copied and downloaded as the user sees it, without <outside-data> wrapper tags
  return `**${who}** · ${new Date(m.at).toLocaleString()}\n\n${withoutWrappers(text).trim()}`;
}

export function threadMarkdown(thread: Thread): string {
  const bot = getState().bots.find((b) => b.id === thread.botId);
  const body = thread.messages
    .map((m) => messageMarkdown(m, thread))
    .filter(Boolean)
    .join("\n\n---\n\n");
  return `# ${thread.title}\n\n_${bot?.name ?? "Agent"} · exported from Clowder ${new Date().toLocaleString()}_\n\n${body}\n`;
}

/* --------------------------------------------------------- thread menu */

export function ThreadMenu({ bot, thread }: { bot: Bot; thread?: Thread }) {
  const [open, setOpen] = useState(false);
  const [inspect, setInspect] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const isMain = !!thread && bot.mainThreadId === thread.id;
  const item = (icon: React.ReactNode, label: string, onClick: () => void, extra?: React.ReactNode, disabled?: boolean) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        setOpen(false);
        onClick();
      }}
      className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] text-ink transition hover:bg-white/[0.07] disabled:opacity-40"
    >
      <span className="text-ink-secondary">{icon}</span>
      <span className="flex-1">{label}</span>
      {extra}
    </button>
  );

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label="Thread menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`grid size-8 place-items-center rounded-full transition ${open ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"}`}
      >
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div role="menu" aria-label="Thread menu" className="absolute right-0 top-[calc(100%+6px)] z-40 w-[230px] animate-pop-in rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
          {item(<Search size={13} />, "Find in conversation", () => setUi({ find: "" }), <kbd className="font-mono text-[10px] text-ink-tertiary">Ctrl F</kbd>, !thread)}
          {item(<RotateCcw size={13} />, "Start fresh", () => newThread(bot.id))}
          {item(
            <Star size={13} className={isMain ? "fill-current text-[#f5c46b]" : ""} />,
            isMain ? "Main thread (unset)" : "Set as main thread",
            () => {
              updateBot(bot.id, { mainThreadId: isMain ? undefined : thread!.id });
              toast(isMain ? "Main thread cleared" : `Results from ${bot.name}'s automations will post here`);
            },
            undefined,
            !thread,
          )}
          <div className="my-1 h-px bg-white/[0.06]" />
          {item(
            <Clipboard size={13} />,
            "Copy as Markdown",
            () => {
              if (!thread) return;
              void navigator.clipboard
                .writeText(threadMarkdown(thread))
                .then(() => toast("Copied as Markdown"))
                .catch(() => toast("Couldn't copy"));
            },
            undefined,
            !thread,
          )}
          {item(
            <Download size={13} />,
            "Download as .md",
            () => {
              if (!thread) return;
              const blob = new Blob([threadMarkdown(thread)], { type: "text/markdown" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = `${thread.title.replace(/[^\w\s.-]/g, "").trim().slice(0, 60) || "thread"}.md`;
              a.click();
              window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
            },
            undefined,
            !thread,
          )}
          <div className="my-1 h-px bg-white/[0.06]" />
          {item(<Bug size={13} />, "Inspector", () => setInspect(true), undefined, !thread)}
        </div>
      )}
      {inspect && thread && <Inspector thread={thread} onClose={() => setInspect(false)} />}
    </div>
  );
}

/* ---------------------------------------------------------------- bell */

export function NoticeBell() {
  const notices = useApp((s) => s.notices);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const unread = notices.filter((n) => !n.read).length;
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const list = useMemo(() => [...notices].reverse().slice(0, 100), [notices]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) window.setTimeout(markNoticesRead, 1200);
        }}
        className={`relative grid size-8 place-items-center rounded-full transition ${open ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"}`}
      >
        <Bell size={15} />
        {unread > 0 && <span className="absolute right-1 top-1 grid min-w-[14px] place-items-center rounded-full bg-accent px-1 text-[9px] font-semibold leading-[14px] text-accent-ink">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications" className="absolute right-0 top-[calc(100%+6px)] z-40 flex max-h-[420px] w-[320px] animate-pop-in flex-col rounded-[12px] border border-white/[0.08] bg-surface shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2">
            <p className="text-[12.5px] font-medium text-ink">Notifications</p>
            {notices.length > 0 && (
              <button type="button" onClick={clearNotices} className="text-[11.5px] text-ink-tertiary hover:text-ink">
                Clear all
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {list.length === 0 && <p className="px-3 py-8 text-center text-[12px] text-ink-tertiary">Nothing yet. You'll see replies, approvals and routine reports here.</p>}
            {list.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  if (n.threadId && getState().threads[n.threadId]) selectThread(n.threadId);
                  setOpen(false);
                }}
                className={`flex w-full items-start gap-2 rounded-[9px] px-2.5 py-2 text-left transition hover:bg-white/[0.05] ${n.read ? "" : "bg-accent/[0.06]"}`}
              >
                <span className={`mt-0.5 ${n.kind === "needs-you" ? "text-[#c084fc]" : n.kind === "error" ? "text-[#f5a524]" : n.kind === "routine" ? "text-accent" : "text-[#3ecf8e]"}`}>
                  {n.kind === "error" ? <AlertTriangle size={13} /> : n.kind === "routine" ? <Timer size={13} /> : <Bell size={13} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[12.5px] text-ink">{n.title}</span>
                    <span className="ml-auto shrink-0 text-[10.5px] text-ink-tertiary">{formatAgo(n.at)}</span>
                  </span>
                  <span className="line-clamp-2 block text-[11.5px] leading-4 text-ink-tertiary">{n.body}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------- find in conversation */

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const highlights = () => (globalThis as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
const HighlightCtor = () => (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

export function FindBar({ threadId }: { threadId?: string }) {
  const query = useApp((s) => s.ui.find);
  const messages = useApp((s) => (threadId ? s.threads[threadId]?.messages.length : 0));
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const ranges = useRef<Range[]>([]);

  useEffect(() => input.current?.focus(), []);

  // find every match in the conversation's text and highlight them
  useEffect(() => {
    const reg = highlights();
    const H = HighlightCtor();
    const q = (query ?? "").trim().toLowerCase();
    ranges.current = [];
    if (q.length >= 1) {
      const root = document.querySelector('[role="log"]');
      if (root) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent?.toLowerCase() ?? "";
          for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
            const r = document.createRange();
            r.setStart(node, at);
            r.setEnd(node, at + q.length);
            ranges.current.push(r);
          }
        }
      }
    }
    setCount(ranges.current.length);
    setIndex((i) => Math.min(i, Math.max(0, ranges.current.length - 1)));
    if (reg && H) {
      if (ranges.current.length) reg.set("clowder-find", new H(...ranges.current));
      else reg.delete("clowder-find");
    }
  }, [query, messages, threadId]);

  // the current match: highlighted brighter and scrolled into view
  useEffect(() => {
    const reg = highlights();
    const H = HighlightCtor();
    const r = ranges.current[index];
    if (!r) {
      reg?.delete("clowder-find-now");
      return;
    }
    if (reg && H) reg.set("clowder-find-now", new H(r));
    (r.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [index, count]);

  useEffect(
    () => () => {
      highlights()?.delete("clowder-find");
      highlights()?.delete("clowder-find-now");
    },
    [],
  );

  if (query === null) return null;
  const step = (d: number) => count && setIndex((i) => (i + d + count) % count);

  return (
    <div className="absolute right-4 top-2 z-20 flex animate-pop-in items-center gap-1 rounded-[10px] border border-white/[0.08] bg-surface p-1 pl-2.5 shadow-[0_12px_30px_-10px_rgba(0,0,0,0.8)]">
      <Search size={13} className="text-ink-tertiary" />
      <input
        ref={input}
        value={query}
        onChange={(e) => {
          setUi({ find: e.target.value });
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
          if (e.key === "Escape") setUi({ find: null });
        }}
        placeholder="Find in conversation"
        aria-label="Find in conversation"
        className="h-7 w-[180px] bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-tertiary"
      />
      <span className="w-[52px] text-right text-[11px] text-ink-tertiary">{query ? (count ? `${index + 1} of ${count}` : "No match") : ""}</span>
      <button type="button" aria-label="Previous match" onClick={() => step(-1)} className="grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-white/[0.07] hover:text-ink">
        <ChevronUp size={14} />
      </button>
      <button type="button" aria-label="Next match" onClick={() => step(1)} className="grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-white/[0.07] hover:text-ink">
        <ChevronDown size={14} />
      </button>
      <button type="button" aria-label="Close find" onClick={() => setUi({ find: null })} className="grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-white/[0.07] hover:text-ink">
        <X size={13} />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------ inspector */

type InspectTab = "log" | "tools" | "raw";

/** Run log (from the audit trail), every tool call, and the raw messages of one thread. */
export function Inspector({ thread, onClose }: { thread: Thread; onClose: () => void }) {
  const [tab, setTab] = useState<InspectTab>("log");
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const live = useApp((s) => s.threads[thread.id]) ?? thread;
  useEffect(() => {
    const api = window.desktop?.audit;
    if (!api) return setEvents([]);
    void api
      .list(500)
      .then((all) => setEvents(all.filter((e) => e.threadId === thread.id).sort((a, b) => a.at - b.at)))
      .catch(() => setEvents([]));
  }, [thread.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const tools = live.messages.flatMap((m) => (m.tools ?? []).map((t) => ({ ...t, at: m.at })));
  const raw = JSON.stringify(live.messages.map((m) => ({ ...m, body: m.body })), null, 2);
  const time = (at: number) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[520px] animate-panel-in flex-col border-l border-white/[0.08] bg-panel shadow-[0_0_60px_rgba(0,0,0,0.6)]" role="dialog" aria-label="Inspector">
      <header className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3">
        <p className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">Inspector · {live.title}</p>
        <button type="button" aria-label="Close inspector" onClick={onClose} className="grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-white/[0.08] hover:text-ink">
          <X size={14} />
        </button>
      </header>
      <div className="flex gap-1 px-4 pt-3">
        {(["log", "tools", "raw"] as const).map((t) => (
          <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)} className={`h-7 rounded-[8px] px-3 text-[12px] transition ${tab === t ? "bg-white/[0.1] text-ink" : "text-ink-secondary hover:text-ink"}`}>
            {t === "log" ? "Run log" : t === "tools" ? `Tool calls (${tools.length})` : "Raw"}
          </button>
        ))}
        {tab === "raw" && (
          <button type="button" onClick={() => void navigator.clipboard.writeText(raw).then(() => toast("Copied"))} className="ml-auto h-7 rounded-[8px] px-2.5 text-[12px] text-ink-secondary hover:text-ink">
            Copy
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "log" &&
          (events === null ? (
            <p className="text-[12px] text-ink-tertiary">Loading…</p>
          ) : events.length === 0 ? (
            <p className="text-[12px] text-ink-tertiary">{window.desktop?.audit ? "Nothing recorded for this thread yet." : "The run log needs the desktop app."}</p>
          ) : (
            <ol className="space-y-1.5">
              {events.map((e) => (
                <li key={e.seq} className="rounded-[8px] bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] leading-5">
                  <span className="text-ink-tertiary">{time(e.at)}</span>{" "}
                  <span className={e.outcome === "error" || e.outcome === "denied" ? "text-[#f5a524]" : "text-ink-secondary"}>{e.kind}{e.tool ? ` · ${e.tool}` : ""}{e.decision ? ` · ${e.decision}` : ""}</span>
                  <span className="block text-ink">{e.summary}</span>
                  {e.durationMs !== undefined && <span className="text-ink-tertiary">{(e.durationMs / 1000).toFixed(1)} s</span>}
                </li>
              ))}
            </ol>
          ))}
        {tab === "tools" &&
          (tools.length === 0 ? (
            <p className="text-[12px] text-ink-tertiary">No tools were used in this thread.</p>
          ) : (
            <ol className="space-y-1.5">
              {tools.map((t, i) => (
                <li key={`${t.id}-${i}`} className="rounded-[8px] bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] leading-5">
                  <span className="text-ink-tertiary">{time(t.at)}</span> <span className="font-mono text-ink">{t.name}</span>{" "}
                  <span className={t.status === "done" ? "text-[#7ee2b8]" : t.status === "running" ? "text-accent" : "text-[#f5a524]"}>{t.status}</span>
                  {t.detail && <span className="block truncate text-ink-secondary">{t.detail}</span>}
                </li>
              ))}
            </ol>
          ))}
        {tab === "raw" && <pre className="whitespace-pre-wrap break-all font-mono text-[10.5px] leading-4 text-ink-secondary">{raw}</pre>}
      </div>
    </div>
  );
}
