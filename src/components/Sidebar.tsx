import { useMemo, useRef, useState } from "react";
import { PinnedSidebar } from "./PinnedPages";
import { ChevronDown, Crown, Layers3, Inbox, Library, ListChecks, Network, Plus, Rocket, Search, Sparkles, SquarePen, Video, X, Zap } from "lucide-react";
import { useAnnouncementsUnread } from "../lib/announcements";
import { useCrewPlan } from "../state/crew";
import { updatesAvailable } from "../lib/library";
import { newThread, openSheet, selectBot, toast } from "../state/actions";
import { useLibrary, useLibraryAvailable } from "../state/library";
import { useActiveThread, useInbox } from "../state/selectors";
import { setUi, useApp } from "../state/store";
import { CatAvatar } from "./CatAvatar";
import { ThreadTree } from "./ThreadTree";

interface SidebarProps {
  onContextMenu: (event: React.MouseEvent, id: string) => void;
  /** the browser preview draws the traffic lights; a desktop shell draws its own */
  showTrafficLights?: boolean;
  macInset?: boolean;
  className?: string;
}

export function Sidebar({ onContextMenu, showTrafficLights = true, macInset = false, className = "" }: SidebarProps) {
  const bots = useApp((s) => s.bots);
  const activeBotId = useApp((s) => s.activeBotId);
  const avatar = useApp((s) => s.avatar);
  const prefs = useApp((s) => s.prefs);
  const announcementsUnread = useAnnouncementsUnread();
  const crew = useCrewPlan();
  const onCrew = crew?.plan === "crew";
  const apps = useApp((s) => s.apps);
  const right = useApp((s) => s.ui.right);
  const profileOpen = useApp((s) => s.ui.profileOpen);
  const query = useApp((s) => s.ui.query);
  const activeThread = useActiveThread();
  const inbox = useInbox();
  const [searching, setSearching] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = bots.filter((b) => !b.hidden && (prefs.showChief || !b.chief));
    const ordered = [...list.filter((b) => b.chief), ...list.filter((b) => !b.chief && b.pinned), ...list.filter((b) => !b.chief && !b.pinned)];
    return q ? ordered.filter((b) => `${b.name} ${b.role} ${b.subtitle}`.toLowerCase().includes(q)) : ordered;
  }, [bots, prefs.showChief, query]);

  const activeBot = bots.find((b) => b.id === activeBotId);
  // the bundled tool router doesn't count as something the user connected
  const userApps = apps.filter((a) => a.connected && a.id !== "composio");
  const connectedApps = userApps.slice(0, 3);
  const tint = prefs.sidebarColor;

  return (
    <aside className={`relative flex h-full w-[300px] border-r border-white/[0.055] shrink-0 flex-col overflow-hidden bg-rail ${className}`} aria-label="Agents">
      {(tint || prefs.sidebarImage) && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[220px]" aria-hidden>
          {prefs.sidebarImage && (
            <img src={prefs.sidebarImage} alt="" className="h-full w-full object-cover opacity-40 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
          )}
          {tint && (
            <div className="absolute inset-0" style={{ background: `linear-gradient(to bottom, ${tint}38, transparent)` }} />
          )}
        </div>
      )}

      {/* window chrome */}
      <div className="drag-region relative flex h-[46px] shrink-0 items-center justify-between px-4">
        <div className={`flex items-center gap-[8px] ${macInset ? "pl-[68px]" : ""}`}>
          {showTrafficLights && (
            <>
              <span className="size-[12px] rounded-full bg-[#ff5f57]" />
              <span className="size-[12px] rounded-full bg-[#febc2e]" />
              <span className="size-[12px] rounded-full bg-[#28c840]" />
            </>
          )}
        </div>
        <div className="no-drag flex items-center gap-0.5">
          <IconButton
            label="Search agents"
            active={searching}
            onClick={() => {
              setSearching((v) => !v);
              if (searching) setUi({ query: "" });
              else window.setTimeout(() => searchRef.current?.focus(), 30);
            }}
          >
            <Search size={15.5} strokeWidth={2} />
          </IconButton>
          <IconButton label="New agent" onClick={() => openSheet("agent", { botId: null })}>
            <Plus size={18} strokeWidth={2} />
          </IconButton>
        </div>
      </div>

      <div className="collapsible relative px-3" data-open={searching}>
        <div>
          <label className="mb-2 flex h-8 items-center gap-2 rounded-[9px] bg-surface px-2.5 text-ink-tertiary focus-within:ring-1 focus-within:ring-white/15">
            <Search size={13.5} strokeWidth={2} />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setUi({ query: e.target.value })}
              placeholder="Search agents"
              aria-label="Search agents"
              className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-tertiary"
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setUi({ query: "" })}>
                <X size={13} />
              </button>
            )}
          </label>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-2">
        <button
          type="button"
          onClick={() => setUi({ right: right === "inbox" ? null : "inbox", navOpen: false })}
          aria-pressed={right === "inbox"}
          className={`lift mb-2 flex w-full items-center gap-2.5 rounded-[11px] px-2.5 py-2 text-left text-[13.5px] ${
            right === "inbox" ? "bg-white/[0.08] text-ink" : "text-ink hover:bg-white/[0.045]"
          }`}
        >
          <span className="grid size-7 place-items-center rounded-full bg-white/[0.07] text-ink-secondary">
            <Inbox size={14.5} strokeWidth={1.9} />
          </span>
          <span className="flex-1 font-medium">Inbox</span>
          {inbox.count > 0 && (
            <span className="min-w-[20px] animate-pop-in rounded-full bg-accent px-1.5 text-center text-[11px] font-semibold leading-5 text-accent-ink">
              {inbox.count}
            </span>
          )}
        </button>

        {!prefs.advanced && <QuickLinks />}
        <PinnedSidebar />

        {visible.length === 0 ? (
          <p className="px-3 py-6 text-center text-[12.5px] text-ink-tertiary">No agents match “{query}”.</p>
        ) : (
          <ul className="grid grid-cols-3 gap-1.5">
            {visible.map((bot, i) => {
              const active = bot.id === activeBotId;
              const state = avatar[bot.id] ?? "idle";
              const busy = state === "working" || state === "thinking";
              return (
                <li key={bot.id} className="animate-tile-in" style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}>
                  <button
                    type="button"
                    onClick={() => selectBot(bot.id)}
                    onContextMenu={(e) => onContextMenu(e, bot.id)}
                    aria-current={active ? "true" : undefined}
                    title={`${bot.name} — ${bot.role}`}
                    className={`lift group relative flex w-full flex-col items-center gap-1.5 rounded-[13px] px-1 pb-2 pt-2.5 ${
                      active ? "bg-accent/10 ring-1 ring-inset ring-accent/30" : "hover:bg-white/[0.045]"
                    }`}
                  >
                    <span
                      className={`relative rounded-[14px] ${busy ? "animate-halo" : ""}`}
                      style={{ ["--halo" as string]: bot.from }}
                    >
                      <CatAvatar bot={bot} state={state} size={48} />
                      {bot.chief && bot.id !== "tombot" && (
                        <span className="absolute bottom-0 right-0 grid size-4 place-items-center rounded-full bg-[#f5a524] text-[#2a1a00] ring-2 ring-rail" title="Chief of Staff">
                          <Crown size={10} />
                        </span>
                      )}
                      {bot.unread && !active && (
                        <span className="absolute -right-0.5 -top-0.5 size-[9px] animate-pop-in rounded-full bg-accent ring-2 ring-rail" />
                      )}
                    </span>
                    <span className={`max-w-full truncate px-1 text-[12px] leading-4 ${active ? "text-ink" : "text-ink-secondary group-hover:text-ink"}`}>
                      {bot.name}
                    </span>
                    {bot.crewAgent && (
                      <span
                        className={`max-w-full truncate rounded-full px-1.5 text-[9.5px] font-medium leading-[14px] ${
                          bot.crewAgent.paused ? "bg-[#f5a524]/15 text-[#f5a524]" : "bg-white/[0.07] text-ink-tertiary"
                        }`}
                      >
                        {bot.crewAgent.paused ? "Crew paused" : "Crew"}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {activeBot && prefs.sidebar?.threads !== false && (
          <section className="mt-4">
            <div className="flex items-center justify-between px-2.5 pb-1">
              <p className="truncate text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">
                Threads · {activeBot.name}
              </p>
              <button
                type="button"
                title="New thread"
                aria-label="New thread"
                onClick={() => {
                  newThread(activeBot.id);
                  toast("New thread");
                }}
                className="grid size-6 place-items-center rounded-md text-ink-tertiary transition hover:bg-white/[0.07] hover:text-ink"
              >
                <SquarePen size={13} strokeWidth={2} />
              </button>
            </div>
            <ThreadTree botId={activeBot.id} activeThreadId={activeThread?.id} />
          </section>
        )}
      </div>

      {prefs.advanced && <Tools />}

      {!onCrew && (
        <div className="shrink-0 px-2.5 pt-1.5">
          <button
            type="button"
            onClick={() => openSheet("settings", { section: "billing" })}
            className="upgrade-btn flex h-9 w-full items-center gap-2 rounded-full px-3.5 text-left text-[13px] font-medium text-white"
          >
            <Sparkles size={14} strokeWidth={2.1} className="shrink-0" />
            <span className="truncate">Upgrade to Crew</span>
            <span className="ml-auto shrink-0 truncate text-[11px] font-normal text-white/75">Work as a team</span>
          </button>
        </div>
      )}

      <div className="relative flex shrink-0 items-center gap-1.5 px-2.5 pb-3 pt-1.5">
        <button
          type="button"
          aria-expanded={profileOpen}
          aria-haspopup="menu"
          aria-controls={profileOpen ? "profile-menu" : undefined}
          onClick={() => setUi({ profileOpen: !profileOpen, navOpen: false })}
          aria-label="Your profile and menu"
          className="relative grid size-9 shrink-0 place-items-center rounded-full bg-white/[0.06] text-[11px] font-semibold text-ink-secondary transition hover:bg-white/[0.1] hover:text-ink"
        >
          {initials(prefs.displayName)}
          {announcementsUnread && <span className="absolute right-0.5 top-0.5 size-2 rounded-full bg-[#ff5f57] ring-2 ring-rail" />}
        </button>
        <button
          type="button"
          onClick={() => openSheet("apps")}
          className="lift flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full bg-white/[0.06] px-3.5 text-[13px] font-medium text-ink hover:bg-white/[0.1]"
        >
          <span className="truncate">{userApps.length ? `${userApps.length} app${userApps.length === 1 ? "" : "s"} connected` : "Connect apps"}</span>
          <span aria-hidden="true" className="ml-auto flex -space-x-1">
            {(connectedApps.length ? connectedApps : apps.slice(0, 3)).map((a) => (
              <span
                key={a.id}
                style={{ background: connectedApps.length ? a.tint : undefined }}
                className={`grid size-[18px] place-items-center rounded-[5px] text-[8.5px] font-bold ring-2 ring-rail ${
                  connectedApps.length ? "text-black/75" : "bg-white/[0.08] text-ink-tertiary"
                }`}
              >
                {a.glyph.slice(0, 2)}
              </span>
            ))}
          </span>
        </button>
      </div>
    </aside>
  );
}

/** Advanced mode: the tools from the profile menu, one click away at the foot of the sidebar. */
/** Simple mode: the two places people look for most, one click from anywhere (Advanced mode has the full Tools list). */
function QuickLinks() {
  const sheet = useApp((s) => s.ui.sheet);
  const autos = useApp((s) => s.automations.filter((a) => a.enabled).length);
  const tasks = useApp((s) => s.tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").length);
  const links = [
    { id: "automations", label: "Automations", icon: Zap, count: autos, title: autos ? `${autos} on` : "Things that run on a schedule" },
    { id: "tasks", label: "Tasks", icon: ListChecks, count: tasks, title: tasks ? `${tasks} open` : "Work your agents own until it's done" },
  ] as const;
  const compact = useApp((s) => s.prefs.sidebar?.tools === "icons");
  return (
    <div className={compact ? "mb-2 flex gap-1.5" : "mb-2 grid grid-cols-2 gap-1.5"}>
      {links.map(({ id, label, icon: Icon, count, title }) => (
        <button
          key={id}
          type="button"
          title={compact ? `${label} · ${title}` : title}
          aria-label={label}
          aria-current={sheet === id ? "page" : undefined}
          onClick={() => openSheet(id)}
          className={`flex h-9 items-center gap-2 rounded-[10px] px-2.5 text-left text-[12.5px] transition ${sheet === id ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.045] hover:text-ink"}`}
        >
          <Icon size={14} className={sheet === id ? "text-accent" : ""} />
          {!compact && <span className="flex-1 truncate">{label}</span>}
          {count > 0 && <span className="text-[11px] tabular-nums text-ink-tertiary">{count}</span>}
        </button>
      ))}
    </div>
  );
}

function Tools() {
  const sheet = useApp((s) => s.ui.sheet);
  const bots = useApp((s) => s.bots);
  const library = useLibrary();
  const paid = useLibraryAvailable();
  const [open, setOpen] = useState(true);
  const updates = paid ? updatesAvailable(library, bots) : 0;
  const tools = [
    { id: "tasks", label: "Tasks", icon: ListChecks, count: 0 },
    { id: "automations", label: "Automations", icon: Zap, count: 0 },
    { id: "meetings", label: "Meetings", icon: Video, count: 0 },
    { id: "team", label: "Team map", icon: Network, count: 0 },
    { id: "published", label: "Published apps", icon: Rocket, count: 0 },
    { id: "skills", label: "Skills", icon: Layers3, count: 0 },
    // paid crews only; the count is copies with a newer version on the shelf
    ...(paid ? [{ id: "library", label: "Crew library", icon: Library, count: updates } as const] : []),
  ] as const;
  return (
    <section className="shrink-0 border-t border-white/[0.05] px-2.5 pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1 px-1.5 pb-1 text-[11.5px] text-ink-tertiary transition hover:text-ink"
      >
        Tools <ChevronDown size={12} className={`transition-transform ${open ? "" : "-rotate-90"}`} />
      </button>
      <div className="collapsible" data-open={open}>
        <div>
          {tools.map(({ id, label, icon: Icon, count }) => {
            const active = sheet === id;
            return (
              <button
                key={id}
                type="button"
                aria-label={count ? `${label}, ${count} update${count === 1 ? "" : "s"} available` : undefined}
                aria-current={active ? "page" : undefined}
                onClick={() => openSheet(id)}
                className={`flex h-8 w-full items-center gap-2.5 rounded-[9px] px-2 text-left text-[13px] transition ${
                  active ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.05] hover:text-ink"
                }`}
              >
                <Icon size={14} className={active ? "text-accent" : ""} />
                <span className="flex-1 truncate">{label}</span>
                {count > 0 && <span className="text-[11px] tabular-nums text-ink-tertiary">{count}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function initials(name: string): string {
  return (name || "You")
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function IconButton({
  label,
  onClick,
  children,
  active,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`grid size-8 place-items-center rounded-lg transition ${
        active ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}
