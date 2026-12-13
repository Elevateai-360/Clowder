import { useRef, useState } from "react";
import {
  Bell,
  BookOpen,
  ChevronRight,
  CreditCard,
  Hamburger,
  HelpCircle,
  Library,
  LogOut,
  Keyboard,
  Laptop,
  Network,
  Repeat,
  Rocket,
  Settings,
  Smartphone,
  ListChecks,
  Zap,
  Sparkles,
} from "lucide-react";
import { useDismiss } from "../hooks";
import { openSheet, toast } from "../state/actions";
import { getState, setUi, useApp } from "../state/store";
import { useCrewPlan } from "../state/crew";
import { updatesAvailable } from "../lib/library";
import { useLibrary, useLibraryAvailable } from "../state/library";
import { initials } from "./Sidebar";
import { useAccount } from "./SignIn";

export function ProfileMenu() {
  const ref = useRef<HTMLDivElement>(null);
  const name = useApp((s) => s.prefs.displayName);
  const [sub, setSub] = useState<"place" | "help" | null>(null);
  const account = useAccount();
  const crew = useCrewPlan();
  const user = account?.user;
  const bots = useApp((s) => s.bots);
  const library = useLibrary();
  const libraryOpen = useLibraryAvailable();
  const updates = libraryOpen ? updatesAvailable(library, bots) : 0;
  useDismiss(ref, () => setUi({ profileOpen: false }));

  const item = (icon: React.ReactNode, label: string, onClick: () => void, extra?: React.ReactNode, sublabel?: string) => (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] text-ink transition hover:bg-white/[0.07]"
    >
      <span className="grid w-4 place-items-center text-ink-tertiary">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {sublabel && <span className="block text-[11px] text-ink-tertiary">{sublabel}</span>}
      </span>
      {extra}
    </button>
  );

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Your menu"
      className="fixed bottom-[58px] left-2 z-50 w-[250px] origin-bottom-left animate-pop-in rounded-[13px] border border-white/[0.08] bg-card p-1.5 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9)]"
    >
      <button type="button" onClick={() => openSheet("settings", { section: "account" })} className="flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left transition hover:bg-white/[0.06]">
        {user?.avatar ? (
          <img src={user.avatar} alt="" className="size-8 rounded-full object-cover" />
        ) : (
          <span className="grid size-8 place-items-center rounded-full bg-white/[0.08] text-[11px] font-semibold text-ink-secondary">{initials(name)}</span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-ink">{name || "You"}</span>
          <span className="block truncate text-[11px] text-ink-tertiary">{user ? user.email : account?.configured ? "Not signed in" : "Local only"}</span>
        </span>
        <ChevronRight size={14} className="text-ink-tertiary" />
      </button>
      <Divider />
      {item(<Smartphone size={14} />, "Phone & devices", () => openSheet("settings", { section: getState().prefs.advanced ? "phone" : "devices" }), undefined, "Not set up on this computer")}
      {item(<Settings size={14} />, "Settings", () => openSheet("settings", { section: "computer" }), <kbd className="font-mono text-[10.5px] text-ink-tertiary">Ctrl+,</kbd>)}
      <Divider />
      {item(<ListChecks size={14} />, "Tasks", () => openSheet("tasks"))}
      {item(<Zap size={14} />, "Automations", () => openSheet("automations"))}
      {item(<Network size={14} />, "Team map", () => openSheet("team"))}
      {item(<Rocket size={14} />, "Published apps", () => openSheet("published"))}
      {item(<Hamburger size={14} />, "Skill Burgers", () => openSheet("skills"))}
      {libraryOpen &&
        item(<Library size={14} />, "Crew library", () => openSheet("library"), undefined, updates ? `${updates} update${updates === 1 ? "" : "s"} available` : undefined)}
      <Divider />
      {item(<CreditCard size={14} />, "Plan & billing", () => openSheet("settings", { section: "billing" }), undefined, crew?.plan === "crew" && crew.crew ? `Crew · ${crew.crew.members.length} people` : crew ? "Free" : "Free · local")}
      <div className="relative">
        {item(<Repeat size={14} />, "Switch place", () => setSub(sub === "place" ? null : "place"), <ChevronRight size={13} className={`text-ink-tertiary transition-transform ${sub === "place" ? "rotate-90" : ""}`} />)}
        <div className="collapsible" data-open={sub === "place"}>
          <div>
            <div className="ml-6 border-l border-white/[0.08] pl-1.5">
              {item(<Laptop size={13} />, "This computer", () => toast("You're on this computer"), <span className="size-1.5 rounded-full bg-[#4ade80]" />)}
              {item(<span className="text-[13px]">+</span>, "Add a cloud", () => openSheet("settings", { section: "devices" }))}
            </div>
          </div>
        </div>
      </div>
      <Divider />
      {item(<Bell size={14} />, "Announcements", () => openSheet("announcements"), <span className="size-2 rounded-full bg-[#ff5f57]" />)}
      <div className="relative">
        {item(<HelpCircle size={14} />, "Help", () => setSub(sub === "help" ? null : "help"), <ChevronRight size={13} className={`text-ink-tertiary transition-transform ${sub === "help" ? "rotate-90" : ""}`} />)}
        <div className="collapsible" data-open={sub === "help"}>
          <div>
            <div className="ml-6 border-l border-white/[0.08] pl-1.5">
              {item(<Sparkles size={13} />, "Set me up (starter packs)", () => setUi({ welcome: true, profileOpen: false }))}
              {item(<Keyboard size={13} />, "Keyboard shortcuts", () => openSheet("help"))}
              {item(<BookOpen size={13} />, "How agents work together", () => openSheet("help"))}
            </div>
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

function Divider() {
  return <div className="my-1 h-px bg-white/[0.07]" />;
}
