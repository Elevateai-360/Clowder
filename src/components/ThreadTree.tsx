import { useMemo, useRef, useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import {
  ArrowDownLeft,
  CheckCircle2,
  ChevronRight,
  CornerDownRight,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Split,
  Timer,
  Brain,
  Trash2,
} from "lucide-react";
import { useDismiss } from "../hooks";
import {
  deleteThread,
  newThread,
  renameThread,
  selectThread,
  setThreadStatus,
  toggleCollapsed,
} from "../state/actions";
import { useApp } from "../state/store";
import type { Thread } from "../types";

export function ago(at: number): string {
  const mins = Math.round((Date.now() - at) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** The selected agent's threads as a tree: threads, sub-threads, sub-sub-threads… */
export function ThreadTree({ botId, activeThreadId }: { botId: string; activeThreadId?: string }) {
  const threads = useApp((s) => s.threads);
  const running = useApp((s) => s.running);
  const bots = useApp((s) => s.bots);

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  const { roots, children } = useMemo(() => {
    const mine = Object.values(threads)
      .filter((t) => t.botId === botId)
      .sort((a, b) => b.at - a.at);
    const ids = new Set(mine.map((t) => t.id));
    const kids = new Map<string, Thread[]>();
    const top: Thread[] = [];
    for (const t of mine) {
      if (t.parentId && ids.has(t.parentId)) {
        const list = kids.get(t.parentId) ?? [];
        list.push(t);
        kids.set(t.parentId, list);
      } else top.push(t);
    }
    return { roots: top, children: kids };
  }, [threads, botId]);

  // automation runs (and memory upkeep) pile up one thread per run: keep them out of the chats, one group per automation
  const { chats, groups } = useMemo(() => {
    const chatList: Thread[] = [];
    const byTitle = new Map<string, Thread[]>();
    for (const t of roots) {
      if (isRun(t)) byTitle.set(t.title, [...(byTitle.get(t.title) ?? []), t]);
      else chatList.push(t);
    }
    return { chats: chatList, groups: [...byTitle.entries()].map(([title, runs]) => ({ title, runs })) };
  }, [roots]);

  if (!roots.length) {
    return <p className="px-3 py-3 text-[12.5px] text-ink-tertiary">No threads yet.</p>;
  }

  const render = (thread: Thread, depth: number, index: number, label?: string) => {
    const kids = children.get(thread.id) ?? [];
    const open = !thread.collapsed;
    return (
      <li key={thread.id} className="relative animate-rise-in has-[[role=menu]]:z-40" style={{ animationDelay: `${Math.min(index, 8) * 22}ms` }}>
        <Row
          thread={thread}
          depth={depth}
          hasChildren={kids.length > 0}
          open={open}
          active={thread.id === activeThreadId}
          running={!!running[thread.id]}
          label={label}
          originName={
            thread.origin
              ? thread.origin.botId === "user"
                ? "you"
                : bots.find((b) => b.id === thread.origin!.botId)?.name
              : undefined
          }
        />
        {kids.length > 0 && (
          <div className="collapsible" data-open={open}>
            <ul>{kids.map((k, i) => render(k, depth + 1, i))}</ul>
          </div>
        )}
      </li>
    );
  };

  return (
    <>
      <ul className="space-y-px">{chats.map((t, i) => render(t, 0, i))}</ul>
      {groups.length > 0 && (
        <>
          <p className={`px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary ${chats.length ? "pt-3" : "pt-0.5"}`}>Automation runs</p>
          <ul className="space-y-px">
            {groups.map(({ title, runs }, gi) => {
              const holdsActive = runs.some((r) => r.id === activeThreadId || (children.get(r.id) ?? []).some((k) => k.id === activeThreadId));
              const open = openGroups[title] ?? holdsActive;
              const latest = runs[0]!;
              const busy = runs.some((r) => running[r.id]);
              const memory = title.startsWith("🧠");
              const name = title.replace(/^(⏱|🧠)\uFE0F?\s*/u, "");
              return (
                <li key={title} className="relative animate-rise-in has-[[role=menu]]:z-40" style={{ animationDelay: `${Math.min(chats.length + gi, 8) * 22}ms` }}>
                  <div
                    className={`group relative flex h-8 items-center gap-1 rounded-[9px] pl-1.5 pr-2 text-[13px] transition-colors ${
                      holdsActive && !open ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.045] hover:text-ink"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setOpenGroups((g) => ({ ...g, [title]: !open }))}
                      aria-expanded={open}
                      aria-label={open ? `Hide ${name} runs` : `Show ${name} runs`}
                      className={`grid size-4 shrink-0 place-items-center rounded text-ink-tertiary hover:text-ink ${runs.length > 1 ? "" : "invisible"}`}
                    >
                      <ChevronRight size={12} strokeWidth={2.4} className={`transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
                    </button>
                    <span className="grid size-4 shrink-0 place-items-center">
                      {busy ? (
                        <span className="size-[7px] animate-pulse-dot rounded-full bg-accent" />
                      ) : memory ? (
                        <Brain size={12.5} strokeWidth={2} className="text-[#f0a3c0]" />
                      ) : (
                        <Timer size={12.5} strokeWidth={2} className="text-ink-tertiary" />
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => (runs.length > 1 ? setOpenGroups((g) => ({ ...g, [title]: !open })) : selectThread(latest.id))}
                      title={name}
                      className="min-w-0 flex-1 truncate text-left"
                    >
                      {name}
                    </button>
                    {runs.length > 1 && (
                      <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 text-[10.5px] tabular-nums text-ink-tertiary">{runs.length}</span>
                    )}
                    <span className="w-6 shrink-0 text-right text-[10.5px] tabular-nums text-ink-tertiary">{ago(latest.at)}</span>
                  </div>
                  {runs.length > 1 && (
                    <div className="collapsible" data-open={open}>
                      <ul className="space-y-px">{runs.map((r, i) => render(r, 1, i, runLabel(r.at)))}</ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

const isRun = (t: Thread) => t.title.startsWith("⏱") || t.title.startsWith("🧠");

/** "Today 9:00 AM" · "Yesterday 9:00 AM" · "Mon, Dec 8" */
function runLabel(at: number): string {
  const d = new Date(at);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (day === today) return `Today ${time}`;
  if (day === today - 86_400_000) return `Yesterday ${time}`;
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

function Row({
  thread,
  depth,
  hasChildren,
  open,
  active,
  running,
  label,
  originName,
}: {
  thread: Thread;
  depth: number;
  hasChildren: boolean;
  open: boolean;
  active: boolean;
  running: boolean;
  /** shown instead of the title (automation runs show their date) */
  label?: string;
  originName?: string;
}) {
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(thread.title);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(menuRef, () => setMenu(false), menu);

  const finished = thread.status === "finished";

  return (
    <div
      className={`group relative flex h-8 items-center gap-1 rounded-[9px] pr-1 text-[13px] transition-colors ${
        active ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.045] hover:text-ink"
      }`}
      style={{ paddingLeft: 6 + depth * 14 }}
    >
      {depth > 0 && (
        <span className="pointer-events-none absolute top-0 h-full w-px bg-white/[0.06]" style={{ left: depth * 14 - 2 }} />
      )}
      <button
        type="button"
        onClick={() => hasChildren && toggleCollapsed(thread.id)}
        aria-label={hasChildren ? (open ? "Collapse sub-threads" : "Expand sub-threads") : undefined}
        tabIndex={hasChildren ? 0 : -1}
        className={`grid size-4 shrink-0 place-items-center rounded text-ink-tertiary ${hasChildren ? "hover:text-ink" : "opacity-0"}`}
      >
        <ChevronRight size={12} strokeWidth={2.4} className={`transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
      </button>

      <span className="grid size-4 shrink-0 place-items-center">
        {running ? (
          <span className="size-[7px] animate-pulse-dot rounded-full bg-accent" />
        ) : finished ? (
          <CheckCircle2 size={12.5} strokeWidth={2} className="text-[#7ed693]/80" />
        ) : thread.origin ? (
          <ArrowDownLeft size={12.5} strokeWidth={2} className="text-[#c9a7ff]" />
        ) : depth > 0 ? (
          <CornerDownRight size={12} strokeWidth={2} className="text-ink-tertiary" />
        ) : (
          <span className="size-[5px] rounded-full bg-ink-tertiary/70" />
        )}
      </span>

      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            renameThread(thread.id, draft);
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setDraft(thread.title);
              setEditing(false);
            }
          }}
          className="h-6 min-w-0 flex-1 rounded-md bg-black/40 px-1.5 text-[12.5px] text-ink outline-none ring-1 ring-accent/60"
        />
      ) : (
        <button
          type="button"
          onClick={() => selectThread(thread.id)}
          onDoubleClick={() => {
            setDraft(thread.title);
            setEditing(true);
          }}
          title={originName ? `Opened by ${originName}` : thread.title}
          className={`min-w-0 flex-1 truncate text-left ${finished && !active ? "text-ink-tertiary" : ""}`}
        >
          {label ?? thread.title}
        </button>
      )}

      {!label && <span className={`shrink-0 text-[10.5px] tabular-nums text-ink-tertiary ${menu ? "hidden" : "group-hover:hidden"}`}>{ago(thread.at)}</span>}

      {/* stays shown while the menu is open, so moving the pointer off the row doesn't close it */}
      <div ref={menuRef} className={`relative shrink-0 items-center ${menu ? "flex" : "hidden group-hover:flex"}`}>
        <button
          type="button"
          title="New sub-thread"
          aria-label="New sub-thread"
          onClick={() => newThread(thread.botId, { parentId: thread.id, title: "New thread" })}
          className="grid size-6 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.08] hover:text-ink"
        >
          <Split size={12.5} strokeWidth={2} />
        </button>
        <button
          type="button"
          aria-label="Thread actions"
          onClick={() => setMenu((v) => !v)}
          className="grid size-6 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.08] hover:text-ink"
        >
          <MoreHorizontal size={13} strokeWidth={2} />
        </button>
        {menu && (
          <div
            role="menu"
            className="absolute right-0 top-7 z-30 w-[176px] animate-pop-in rounded-[10px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)]"
          >
            <MenuItem icon={<Pencil size={13} />} label="Rename" onClick={() => { setMenu(false); setDraft(thread.title); setEditing(true); }} />
            <MenuItem
              icon={finished ? <RotateCcw size={13} /> : <CheckCircle2 size={13} />}
              label={finished ? "Reopen" : "Mark finished"}
              onClick={() => { setMenu(false); setThreadStatus(thread.id, finished ? "active" : "finished"); }}
            />
            <MenuItem icon={<Trash2 size={13} />} danger label={hasChildren ? "Delete with sub-threads" : "Delete"} onClick={async () => {
              setMenu(false);
              if (await confirmDialog({ title: hasChildren ? `Delete "${thread.title}" and its sub-threads?` : `Delete "${thread.title}"?`, body: "This can't be undone.", confirmLabel: "Delete", danger: true })) deleteThread(thread.id);
            }} />
          </div>
        )}
      </div>
    </div>
  );
}

export function MenuItem({
  icon,
  label,
  onClick,
  danger,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left text-[12.5px] transition-colors ${
        danger ? "text-[#ff6b62] hover:bg-[#ff6b62]/12" : "text-ink hover:bg-white/[0.07]"
      }`}
    >
      <span className={danger ? "" : "text-ink-tertiary"}>{icon}</span>
      <span className="flex-1">{label}</span>
      {hint && <span className="font-mono text-[10.5px] text-ink-tertiary">{hint}</span>}
    </button>
  );
}
