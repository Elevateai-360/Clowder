import { useEffect, useRef, useState } from "react";
import {
  Bell,
  ChevronRight,
  CreditCard,
  Layers3,
  HelpCircle,
  Library,
  LogOut,
  Keyboard,
  Laptop,
  Network,
  Rocket,
  Settings,
  ListChecks,
  Zap,
  Sparkles,
  Video,
} from "lucide-react";
import { useDismiss } from "../hooks";
import { openSheet, toast } from "../state/actions";
import { getState, setUi, useApp } from "../state/store";
import { useCrewPlan } from "../state/crew";
import { useAnnouncementsUnread } from "../lib/announcements";
import { updatesAvailable } from "../lib/library";
import { useLibrary, useLibraryAvailable } from "../state/library";
import { initials } from "./Sidebar";
import { useAccount } from "./SignIn";

const MOD = /Mac/i.test(navigator.userAgent) ? "⌘" : "Ctrl";

export function ProfileMenu() {
  const ref = useRef<HTMLDivElement>(null);
  const name = useApp((s) => s.prefs.displayName);
  const [helpOpen, setHelpOpen] = useState(false);
  const account = useAccount();
  const crew = useCrewPlan();
  const user = account?.user;
  const bots = useApp((s) => s.bots);
  const library = useLibrary();
  const libraryOpen = useLibraryAvailable();
  const updates = libraryOpen ? updatesAvailable(library, bots) : 0;
  const unread = useAnnouncementsUnread();
  useDismiss(ref, () => setUi({ profileOpen: false }));

  // keyboard: the menu takes focus on open (no highlight), arrows move through entries, Home/End jump
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[data-menu-item]") ?? [])].filter((el) => !el.closest('.collapsible[data-open="false"]'));
    if (!items.length) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (at + 1) % items.length : at <= 0 ? items.length - 1 : at - 1;
    items[next]?.focus();
  };

  const item = (icon: React.ReactNode, label: string, onClick: () => void, extra?: React.ReactNode, sublabel?: string) => (
    <button
      type="button"
      role="menuitem"
      data-menu-item
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-[7px] text-left text-[13px] text-ink outline-none transition-colors duration-150 hover:bg-white/[0.07] focus-visible:bg-white/[0.07]"
    >
      <span className="grid w-4 shrink-0 place-items-center text-ink-tertiary">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {sublabel && <span className="block truncate text-[11px] leading-4 text-ink-tertiary">{sublabel}</span>}
      </span>
      {extra}
    </button>
  );

  const plan = crew?.plan === "crew" && crew.crew ? `Crew · ${crew.crew.members.length} ${crew.crew.members.length === 1 ? "person" : "people"}` : "Free";

  return (
    <div
      ref={ref}
      id="profile-menu"
      role="menu"
      aria-label="Your menu"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="fixed outline-none bottom-[58px] left-2 z-50 max-h-[calc(100vh-72px)] w-[260px] origin-bottom-left animate-pop-in overflow-y-auto rounded-[14px] border border-white/[0.08] bg-card p-1.5 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9)]"
    >
      <button
        type="button"
        role="menuitem"
        data-menu-item
        onClick={() => openSheet("settings", { section: "account" })}
        className="flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left outline-none transition-colors duration-150 hover:bg-white/[0.06] focus-visible:bg-white/[0.06]"
      >
        {user?.avatar ? (
          <img src={user.avatar} alt="" className="size-9 rounded-full object-cover" />
        ) : (
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[12px] font-semibold text-ink-secondary">{initials(name)}</span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[13.5px] font-medium text-ink">{name || "You"}</span>
            <span className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium ${plan === "Free" ? "bg-white/[0.07] text-ink-tertiary" : "bg-accent/15 text-accent"}`}>{plan === "Free" ? "Free" : "Crew"}</span>
          </span>
          <span className="block truncate text-[11.5px] text-ink-tertiary">{user ? user.email : account?.configured ? "Not signed in" : "Local only"}</span>
        </span>
        <ChevronRight size={14} className="shrink-0 text-ink-tertiary" />
      </button>

      <Label>Workspace</Label>
      {item(<ListChecks size={14} />, "Tasks", () => openSheet("tasks"))}
      {item(<Zap size={14} />, "Automations", () => openSheet("automations"))}
      {item(<Video size={14} />, "Meetings", () => openSheet("meetings"))}
      {item(<Network size={14} />, "Team map", () => openSheet("team"))}
      {item(<Layers3 size={14} />, "Skills", () => openSheet("skills"))}
      {item(<Rocket size={14} />, "Published apps", () => openSheet("published"))}
      {libraryOpen &&
        item(
          <Library size={14} />,
          "Crew library",
          () => openSheet("library"),
          updates ? <span className="rounded-full bg-accent/15 px-1.5 text-[10.5px] font-medium tabular-nums text-accent">{updates}</span> : undefined,
        )}

      <Divider />
      {item(<Settings size={14} />, "Settings", () => openSheet("settings", { section: "computer" }), <Keys keys={[MOD, ","]} />)}
      {item(<Laptop size={14} />, "Devices", () => openSheet("settings", { section: getState().prefs.advanced ? "phone" : "devices" }), undefined, "This computer · add a cloud")}
      {item(<CreditCard size={14} />, "Plan & billing", () => openSheet("settings", { section: "billing" }), undefined, crew ? plan : "Free · local")}

      <Divider />
      {item(<Bell size={14} />, "What's new", () => openSheet("announcements"), unread ? <span className="size-2 rounded-full bg-[#ff5f57]" aria-label="New" /> : undefined)}
      {item(
        <HelpCircle size={14} />,
        "Help",
        () => setHelpOpen((v) => !v),
        <ChevronRight size={13} className={`text-ink-tertiary transition-transform duration-200 ${helpOpen ? "rotate-90" : ""}`} />,
      )}
      <div className="collapsible" data-open={helpOpen}>
        <div>
          <div className="ml-[18px] border-l border-white/[0.08] pl-1.5">
            {item(<Sparkles size={13} />, "Starter packs", () => setUi({ welcome: true, profileOpen: false }), undefined, "Set up agents for what you do")}
            {item(<Keyboard size={13} />, "Shortcuts & how it works", () => openSheet("help"))}
          </div>
        </div>
      </div>

      {user && (
        <>
          <Divider />
          {item(
            <LogOut size={14} />,
            "Sign out",
            () => {
              setUi({ profileOpen: false });
              void window.desktop?.account
                ?.signOut()
                .then(() => toast("Signed out. Your agents and chats stay on this computer."))
                .catch(() => toast("Couldn't sign out. Try again."));
            },
            undefined,
            "Agents and chats stay on this computer",
          )}
        </>
      )}
    </div>
  );
}

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 gap-0.5">
      {keys.map((k) => (
        <kbd key={k} className="grid h-[18px] min-w-[18px] place-items-center rounded-[4px] border border-white/10 bg-white/[0.04] px-1 font-sans text-[10px] text-ink-tertiary">{k}</kbd>
      ))}
    </span>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="px-2.5 pb-1 pt-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">{children}</p>;
}

function Divider() {
  return <div className="my-1 h-px bg-white/[0.07]" />;
}
