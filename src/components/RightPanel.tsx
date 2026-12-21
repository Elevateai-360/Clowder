import { useEffect, useMemo, useRef, useState } from "react";
import { useDismiss } from "../hooks";
import { browserKeyFor } from "../lib/browserProfiles";
import {
  ArrowLeft,
  ArrowRight,
  Bot as BotIcon,
  Cloud,
  Database,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Hand,
  History,
  Maximize2,
  Minimize2,
  Monitor,
  Play,
  Plus,
  Power,
  RotateCw,
  Sparkles,
  Table,
  TerminalSquare,
  Timer,
  Upload,
  X,
} from "lucide-react";
import { openSheet, setPrefs, toast, updateBot } from "../state/actions";
import { useActiveThread } from "../state/selectors";
import { setUi, useApp, type RightTab } from "../state/store";
import type { Bot, Workplace } from "../types";
import { Switch } from "./Sheet";
import { addLoadedTable, BUILT_IN_TABLES, runWorkspaceQuery, type Row } from "../lib/workspaceData";
import type { AgentBrowserState, TakeoverSettings } from "../desktop";
import { CloudComputerPicker, CloudScreen, useOrgo } from "./OrgoComputers";
import { PrivateDesktopHint, PrivateScreen } from "./PrivateDesktop";
import { RemoteComputerPicker, RemotePreview } from "./RemoteComputers";
import { MacPermissionCard } from "./MacPermissionCard";
import { Markdown } from "./Markdown";
import { MermaidBlock } from "./Mermaid";
import { isCanvasFile, openCanvas } from "../state/canvas";

const TABS: { id: RightTab; label: string; icon: typeof Monitor }[] = [
  { id: "screen", label: "Screen", icon: Monitor },
  { id: "browser", label: "Browser", icon: Globe },
  { id: "data", label: "Data", icon: Database },
  { id: "files", label: "Files", icon: Folder },
];

export function RightPanel({ bot, sheet }: { bot: Bot; sheet: boolean }) {
  const tab = useApp((s) => s.ui.rightTab);
  const [wide, setWide] = useState(false);
  return (
    <aside
      aria-label="Computer"
      data-drawer=""
      className={
        sheet
          ? "absolute inset-y-0 right-0 z-40 flex w-full max-w-[460px] animate-panel-in flex-col border-l border-white/[0.08] bg-rail shadow-2xl"
          : `flex h-full shrink-0 animate-panel-in flex-col border-l border-white/[0.055] bg-rail transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${wide ? "w-[640px]" : "w-[420px]"}`
      }
    >
      <header className="flex min-h-[60px] shrink-0 items-center gap-2 border-b border-white/[0.07] px-3">
        <div className="view-control flex min-w-0 flex-1 items-center gap-1 rounded-[11px] bg-card p-1 ring-1 ring-white/[0.07]">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setUi({ rightTab: id })}
              aria-label={label} title={label} aria-pressed={tab === id}
              className={`flex h-8 flex-1 items-center justify-center gap-1 rounded-lg px-1 text-xs transition-colors ${
                tab === id ? "bg-white/[0.1] text-ink" : "text-ink-tertiary hover:text-ink"
              }`}
            >
              <Icon size={13} strokeWidth={1.9} />
              <span className="drawer-label">{label}</span>
            </button>
          ))}
        </div>
        {!sheet && (
          <button type="button" onClick={() => setWide((v) => !v)} aria-label={wide ? "Narrow panel" : "Widen panel"} className="grid size-8 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.06] hover:text-ink">
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        <button type="button" onClick={() => setUi({ right: null })} aria-label="Close panel" className="grid size-8 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.06] hover:text-ink">
          <X size={16} />
        </button>
      </header>

      <div key={tab} className="min-h-0 flex-1 animate-fade-in overflow-y-auto">
        {tab === "screen" && <ScreenTab bot={bot} />}
        {tab === "browser" && <BrowserTab bot={bot} />}
        {tab === "data" && <DataTab />}
        {tab === "files" && <FilesTab bot={bot} />}
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------ screen */

const PLACES: { id: Workplace; label: string; sub?: string; icon: typeof Monitor; text: string; soon?: boolean }[] = [
  { id: "auto", label: "Auto", icon: Sparkles, text: "Uses the built-in browser (Browser tab) and your working folder (Files tab). It won't touch your other windows unless you pick This PC." },
  { id: "cloud", label: "Cloud computer", sub: "Orgo", icon: Cloud, text: "Works on a Linux desktop in the cloud, on your Orgo account. It sees the screen through screenshots, and clicks, types and runs commands there. Those actions ask first unless you allow them in Permissions. Your own computer isn't touched." },
  {
    id: "private",
    label: "Private desktop",
    sub: "This PC",
    icon: BotIcon,
    text: "Works on a Linux desktop of its own on this computer, kept apart from yours: it can't see your files or drives. It sees the screen through screenshots, and clicks, types and runs commands there. Those actions ask first unless you allow them in Permissions.",
  },
  {
    id: "remote",
    label: "My computer",
    sub: "Tailscale",
    icon: TerminalSquare,
    text: "Works on one of your own Linux or Mac computers over your private Tailscale network. It runs commands there in a shell, as the user you pick; no screen yet. Each command asks first unless you allow it in Permissions.",
  },
  { id: "pc", label: "This PC", icon: Monitor, text: "Can also see and use your other windows — reading their buttons and fields as text, clicking and typing. Every action asks first unless you allow it in Permissions. Clowder's own window is never touched." },
  { id: "browser", label: "Browser", icon: Globe, text: "Only the built-in browser — the safest option for web tasks. No files, no other windows." },
  { id: "off", label: "Off", icon: Power, text: "No browser, files or computer use. The agent can still chat, search the web and ask teammates." },
];

function ScreenTab({ bot }: { bot: Bot }) {
  const automations = useApp((s) => s.automations);
  const running = useApp((s) => Object.keys(s.running).length > 0);
  const place = PLACES.find((p) => p.id === bot.workplace) ?? PLACES[0]!;
  const off = bot.workplace === "off";
  return (
    <div className="space-y-3 px-4 pb-6">
      <div className="flex items-baseline justify-between">
        <p className="text-[12.5px] text-ink-secondary">{bot.computerLabel}</p>
        <p className="text-[11px] text-ink-tertiary">{bot.workplace === "cloud" ? "cloud" : bot.workplace === "remote" ? "your computer" : "this computer"}</p>
      </div>
      <div className="relative aspect-[16/10] overflow-hidden rounded-[10px] ring-1 ring-white/[0.07]">
        {bot.workplace === "remote" ? (
          <RemotePreview bot={bot} />
        ) : bot.workplace === "private" ? (
          <PrivateScreen every={running ? 4000 : 15000} className="absolute inset-0" />
        ) : bot.workplace === "cloud" && bot.cloudComputerId ? (
          <CloudPreview id={bot.cloudComputerId} busy={running} />
        ) : (
          <DesktopPreview asleep={off} busy={running} />
        )}
      </div>

      <section className="rounded-[14px] bg-surface p-3.5">
        <h3 className="text-[14px] font-medium text-ink">Where {bot.name} works</h3>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          {PLACES.map((p) => {
            const active = p.id === bot.workplace;
            const Icon = p.icon;
            return (
              <button
                key={p.id}
                type="button"
                disabled={p.soon || (p.id === "pc" ? !["win32", "darwin"].includes(window.desktop?.platform ?? "") : p.id === "private" && window.desktop?.platform !== "win32")}
                onClick={() => updateBot(bot.id, { workplace: p.id })}
                aria-pressed={active}
                className={`lift flex items-center justify-center gap-1 rounded-[10px] px-1 py-2 text-center ring-1 transition ${p.id === "off" ? "col-span-3 min-h-[36px] flex-row gap-1.5" : "min-h-[62px] flex-col"} ${
                  active ? "bg-accent/12 text-ink ring-accent/60" : p.soon ? "cursor-not-allowed bg-black/10 text-ink-tertiary opacity-50 ring-white/[0.03]" : "bg-black/20 text-ink-secondary ring-white/[0.05] hover:bg-white/[0.04] hover:text-ink"
                }`}
              >
                <Icon size={15} strokeWidth={1.8} className={active ? "text-accent" : ""} />
                <span className="text-[11.5px] font-medium leading-4">{p.id === "off" ? "Off · chat only" : p.label}</span>
                {p.sub && <span className="text-[9.5px] leading-3 text-ink-tertiary">{p.sub}</span>}
              </button>
            );
          })}
        </div>
        <p key={place.id} className="mt-2.5 animate-fade-in text-[12px] leading-5 text-ink-secondary">{place.text}</p>
        {place.id === "cloud" && (
          <div className="mt-2.5">
            <CloudComputerPicker value={bot.cloudComputerId} onChange={(id) => updateBot(bot.id, { cloudComputerId: id })} />
          </div>
        )}
        {place.id === "private" && (
          <div className="mt-2.5">
            <PrivateDesktopHint />
          </div>
        )}
        {place.id === "remote" && (
          <div className="mt-2.5">
            <RemoteComputerPicker bot={bot} />
          </div>
        )}
        {place.id === "pc" && !window.desktop?.browser && <p className="mt-1.5 text-[11.5px] text-ink-tertiary">Needs the Clowder desktop app on Windows.</p>}
        {place.id === "pc" && window.desktop?.platform === "darwin" && <MacPermission />}
        {place.id === "pc" && window.desktop?.takeover && <TakeoverSetting />}
      </section>

      <RecentActions bot={bot} />

      <section className="rounded-[14px] bg-surface p-3.5">
        <div className="flex items-center gap-2">
          <Timer size={15} strokeWidth={1.9} className="text-ink-secondary" />
          <h3 className="text-[14px] font-medium text-ink">Automations</h3>
          <span className="ml-auto text-[11.5px] text-ink-tertiary">{automations.filter((a) => a.enabled).length} on</span>
        </div>
        <p className="mt-1 text-[12px] leading-5 text-ink-secondary">Recurring tasks agents run on a schedule.</p>
        <button type="button" onClick={() => openSheet("automations")} className="mt-2.5 h-8 w-full rounded-[8px] bg-white/[0.05] text-[12.5px] text-ink transition hover:bg-white/[0.09]">
          Manage automations
        </button>
      </section>
    </div>
  );
}

/** Mac: polls the permissions every 2 s while a card is showing; stops once granted or when the panel goes away. */
function MacPermission() {
  const [trust, setTrust] = useState<{ accessibility: boolean; inputMonitoring: boolean; screenRecording: boolean; needInput: boolean } | null>(null);
  const missing = trust ? !trust.accessibility || !trust.screenRecording || (trust.needInput && !trust.inputMonitoring) : true;
  useEffect(() => {
    const api = window.desktop?.computerTrust;
    if (!api || !missing) return;
    let live = true;
    const read = () => void api.get().then((t) => live && setTrust(t)).catch(() => undefined);
    read();
    const id = setInterval(read, 2000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [missing]);
  return <MacPermissionCard trust={trust} needInput={trust?.needInput ?? false} onOpen={(w) => void window.desktop?.computerTrust?.open(w).catch(() => undefined)} />;
}

const RESUME_OPTIONS: { value: 0 | 3 | 5 | 10; label: string }[] = [
  { value: 3, label: "3 s" },
  { value: 5, label: "5 s" },
  { value: 10, label: "10 s" },
  { value: 0, label: "When I resume" },
];

const FOLLOW_OPTIONS: { value: TakeoverSettings["followAlong"]; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "normal", label: "Normal" },
  { value: "slow", label: "Slow" },
];

/**
 * This PC: how a waiting agent carries on after the user has used the computer, and the key watch.
 * Kept per computer, for every agent.
 */
function TakeoverSetting() {
  const [settings, setSettings] = useState<TakeoverSettings | null>(null);
  const value = settings?.resumeAfter ?? null;
  useEffect(() => {
    let live = true;
    void window.desktop?.takeover?.get().then((s) => live && setSettings(s)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const save = (patch: Partial<Pick<TakeoverSettings, "resumeAfter" | "watchKeys" | "followAlong">>) => {
    setSettings((s) => (s ? { ...s, ...patch } : s));
    void window.desktop?.takeover?.set(patch).then(setSettings).catch(() => toast("Couldn't save that setting."));
  };
  const pick = (v: 0 | 3 | 5 | 10) => save({ resumeAfter: v });
  return (
    <div className="mt-3 border-t border-white/[0.06] pt-3">
      <p className="text-[12.5px] font-medium text-ink">When you use the computer</p>
      <p className="mt-0.5 text-[11.5px] leading-[18px] text-ink-tertiary">
        Move the mouse or type in another app and the agent stops before its next click or key. It carries on after you've been still for:
      </p>
      <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-sunken p-0.5" role="radiogroup" aria-label="Carry on after">
        {RESUME_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => pick(o.value)}
            className={`h-6 rounded-full px-2.5 text-[11.5px] transition-colors duration-150 ${value === o.value ? "bg-white/[0.1] text-ink" : "text-ink-tertiary hover:text-ink"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      {settings && (
        <div className="mt-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-ink">Watch the keyboard while agents use this PC or Hey Chief is active</p>
            <p className="mt-0.5 text-[11.5px] leading-[18px] text-ink-tertiary">
              Clowder only notices that a key was pressed, never which one, so typing pauses the agent at once and Esc twice stops it, or stops Hey Chief.
            </p>
            {settings.watchKeys && !settings.keysAvailable && (
              <p className="mt-1 text-[11.5px] leading-[18px] text-ink-tertiary">
                Esc twice isn't available on this PC right now. Typing still pauses the agent, except while it's typing itself.
              </p>
            )}
          </div>
          <Switch checked={settings.watchKeys} onChange={(on) => save({ watchKeys: on })} label="Watch the keyboard while agents use this PC or Hey Chief is active" />
        </div>
      )}
      {settings && (
        <div className="mt-3">
          <p className="text-[12.5px] font-medium text-ink">Follow along</p>
          <p className="mt-0.5 text-[11.5px] leading-[18px] text-ink-tertiary">
            A blue ring marks each button just before the agent clicks it, and when it works from a picture the pointer glides there, so you can watch.
          </p>
          <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-sunken p-0.5" role="radiogroup" aria-label="Follow along">
            {FOLLOW_OPTIONS.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={settings.followAlong === o.value}
                onClick={() => save({ followAlong: o.value })}
                className={`h-6 rounded-full px-2.5 text-[11.5px] transition-colors duration-150 ${settings.followAlong === o.value ? "bg-white/[0.1] text-ink" : "text-ink-tertiary hover:text-ink"}`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A synthetic desktop standing in for the live screen preview. */
export function DesktopPreview({ asleep, busy }: { asleep: boolean; busy?: boolean }) {
  return (
    <div className={`dark-island absolute inset-0 transition-[filter,opacity] duration-500 ${asleep ? "opacity-40 blur-[1.5px] grayscale" : ""}`}>
      <div className="absolute inset-0 bg-[linear-gradient(160deg,#1c2533_0%,#28344a_45%,#141a24_100%)]" />
      <div className="flex h-[12px] items-center gap-1 bg-black/35 px-1.5">
        <span className="size-[4px] rounded-full bg-white/70" />
        <span className="h-[3px] w-3 rounded-full bg-white/40" />
        <span className="h-[3px] w-4 rounded-full bg-white/25" />
        <span className="ml-auto h-[3px] w-3 rounded-full bg-white/30" />
      </div>
      <div className="absolute left-[8%] top-[22%] w-[56%] overflow-hidden rounded-[6px] bg-sunken/95 shadow-[0_12px_30px_rgba(0,0,0,0.5)] ring-1 ring-white/10">
        <div className="flex items-center gap-1 border-b border-white/5 px-1.5 py-1">
          <span className="size-[4px] rounded-full bg-[#ff5f57]" />
          <span className="size-[4px] rounded-full bg-[#febc2e]" />
          <span className="size-[4px] rounded-full bg-[#28c840]" />
        </div>
        <div className="space-y-[5px] p-2">
          <div className="h-[4px] w-[52%] rounded-full bg-white/25" />
          <div className="h-[4px] w-[78%] rounded-full bg-white/12" />
          <div className="h-[4px] w-[64%] rounded-full bg-white/12" />
        </div>
      </div>
      <div className="absolute right-[7%] top-[34%] w-[34%] rounded-[6px] bg-white/[0.06] p-1.5 ring-1 ring-white/10">
        <div className="h-8 rounded-[3px] bg-[linear-gradient(120deg,#3b82f640,#8b5cf640)]" />
        <div className="mt-1 h-[3px] w-2/3 rounded-full bg-white/20" />
      </div>
      {busy && !asleep && (
        <span className="absolute left-[46%] top-[48%] transition-all duration-1000" aria-hidden>
          <svg width="14" height="14" viewBox="0 0 24 24" className="drop-shadow">
            <path d="M4 3l16 7-7 2-2 7z" fill="#fff" stroke="#000" strokeWidth="1.2" />
          </svg>
        </span>
      )}
      {asleep && (
        <div className="absolute inset-0 grid place-items-center text-[12px] font-medium text-white/80">Computer use is off</div>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- browser */

interface BrowserTabState {
  id: number;
  url: string;
  history: string[];
  index: number;
}

function normalize(input: string): string {
  const value = input.trim();
  if (!value) return "about:blank";
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(value)) return `https://${value}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`;
}

function BrowserTab({ bot }: { bot: Bot }) {
  return window.desktop?.browser ? <LiveBrowser bot={bot} /> : <PreviewBrowser bot={bot} />;
}

/** Browser preview only: a plain frame the user drives (agents' browser needs the desktop app). */
function PreviewBrowser({ bot }: { bot: Bot }) {
  const enabled = useApp((s) => s.prefs.features.browser);
  const features = useApp((s) => s.prefs.features);
  const [tabs, setTabs] = useState<BrowserTabState[]>([{ id: 1, url: "about:blank", history: ["about:blank"], index: 0 }]);
  const [current, setCurrent] = useState(1);
  const [address, setAddress] = useState("");
  const [control, setControl] = useState<"watching" | "you">("watching");
  const [reloadKey, setReloadKey] = useState(0);
  const tab = tabs.find((t) => t.id === current) ?? tabs[0]!;

  useEffect(() => setAddress(tab.url === "about:blank" ? "" : tab.url), [tab.url, current]);

  const go = (url: string) => {
    setTabs((list) =>
      list.map((t) => (t.id === tab.id ? { ...t, url, history: [...t.history.slice(0, t.index + 1), url], index: t.index + 1 } : t)),
    );
  };
  const step = (delta: number) =>
    setTabs((list) =>
      list.map((t) => {
        if (t.id !== tab.id) return t;
        const index = Math.max(0, Math.min(t.history.length - 1, t.index + delta));
        return { ...t, index, url: t.history[index]! };
      }),
    );

  return (
    <div className="flex h-full flex-col px-3 pb-3">
      <div className="mb-2 flex items-center gap-3 rounded-[12px] bg-surface px-3 py-2.5">
        <Globe size={15} className="text-ink-secondary" />
        <span className="flex-1 text-[13px] text-ink">Let {bot.name} use a browser</span>
        <Switch label="Let the agent use a browser" checked={enabled} onChange={(v) => setPrefs({ features: { ...features, browser: v } })} />
      </div>

      <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.06] transition-opacity ${enabled ? "" : "pointer-events-none opacity-40"}`}>
        <div className="flex items-center gap-1 border-b border-white/[0.05] px-2 pt-1.5">
          <div className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto no-scrollbar">
            {tabs.map((t) => (
              <div
                key={t.id}
                className={`group flex h-7 max-w-[150px] shrink-0 items-center gap-1.5 rounded-t-[8px] px-2.5 text-[11.5px] ${
                  t.id === tab.id ? "bg-raised text-ink" : "text-ink-tertiary hover:text-ink"
                }`}
              >
                <button type="button" onClick={() => setCurrent(t.id)} className="flex min-w-0 items-center gap-1.5">
                  <Globe size={11} />
                  <span className="truncate">{t.url === "about:blank" ? "New tab" : t.url.replace(/^https?:\/\//, "")}</span>
                </button>
                {tabs.length > 1 && (
                  <button
                    type="button"
                    aria-label="Close tab"
                    onClick={() => {
                      setTabs((list) => list.filter((x) => x.id !== t.id));
                      if (t.id === tab.id) setCurrent(tabs.find((x) => x.id !== t.id)!.id);
                    }}
                    className="opacity-60 hover:opacity-100"
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              aria-label="New tab"
              onClick={() => {
                const id = Date.now();
                setTabs((list) => [...list, { id, url: "about:blank", history: ["about:blank"], index: 0 }]);
                setCurrent(id);
              }}
              className="mb-0.5 grid size-6 place-items-center rounded text-ink-tertiary hover:text-ink"
            >
              <Plus size={12} />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setControl((c) => (c === "watching" ? "you" : "watching"))}
            className={`mb-1 flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] ring-1 transition ${
              control === "you" ? "bg-[#f5a524]/15 text-[#f5c46b] ring-[#f5a524]/40" : "text-ink-secondary ring-white/10 hover:text-ink"
            }`}
          >
            {control === "you" ? <Hand size={11} /> : <Eye size={11} />}
            {control === "you" ? "You're in control · Hand back" : "Watching · Take control"}
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            go(normalize(address));
          }}
          className="flex items-center gap-1 border-b border-white/[0.05] px-2 py-1.5"
        >
          <NavButton label="Back" onClick={() => step(-1)} disabled={tab.index === 0}><ArrowLeft size={13} /></NavButton>
          <NavButton label="Forward" onClick={() => step(1)} disabled={tab.index >= tab.history.length - 1}><ArrowRight size={13} /></NavButton>
          <NavButton label="Reload" onClick={() => setReloadKey((k) => k + 1)}><RotateCw size={12.5} /></NavButton>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Search or enter address"
            aria-label="Address"
            className="h-7 min-w-0 flex-1 rounded-full bg-black/30 px-3 text-center text-[12px] text-ink outline-none ring-1 ring-white/[0.05] placeholder:text-ink-tertiary focus:text-left focus:ring-white/15"
          />
          {tab.url !== "about:blank" && (
            <NavButton label="Open in your browser" onClick={() => window.open(tab.url, "_blank", "noopener")}><ExternalLink size={12.5} /></NavButton>
          )}
        </form>

        <div className="relative min-h-0 flex-1 bg-[#fff]">
          {tab.url === "about:blank" ? (
            <div className="absolute inset-0 grid place-items-center bg-sunken p-6 text-center">
              <div>
                <Globe size={22} className="mx-auto text-ink-tertiary" />
                <p className="mt-2 text-[12.5px] text-ink-secondary">Type an address or a search above.</p>
                <p className="mt-1 text-[11px] leading-4 text-ink-tertiary">Some sites refuse to load inside another app — use the open-in-browser button for those.</p>
              </div>
            </div>
          ) : (
            <iframe
              key={`${tab.id}-${tab.url}-${reloadKey}`}
              src={tab.url}
              title="Agent browser"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full border-0"
            />
          )}
        </div>
      </div>
    </div>
  );
}

function NavButton({ label, onClick, children, disabled }: { label: string; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="grid size-7 place-items-center rounded-full text-ink-secondary transition hover:bg-white/[0.07] hover:text-ink disabled:opacity-30">
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------- data */

interface Result {
  rows: Row[];
  columns: string[];
  ms: number;
  error?: string;
}

const STARTERS = [
  { label: "Agents", sql: "SELECT name, role, model FROM agents" },
  { label: "Busiest threads", sql: "SELECT agent, title, messages FROM threads ORDER BY messages DESC LIMIT 10" },
  { label: "Who asked whom", sql: "SELECT from_agent, to_agent, COUNT(*) AS asks FROM handoffs GROUP BY from_agent, to_agent" },
  { label: "Tokens by model", sql: "SELECT model, SUM(input) AS input, SUM(output) AS output FROM usage GROUP BY model" },
  { label: "Open tasks", sql: "SELECT key, title, owner, status, blocker FROM tasks WHERE status <> 'done' AND status <> 'cancelled'" },
];

function DataTab() {
  const [sql, setSql] = useState(STARTERS[0]!.sql);
  const [result, setResult] = useState<Result | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyPopup = useRef<HTMLDivElement>(null);
  useDismiss(historyPopup, () => setHistoryOpen(false), historyOpen);
  const [extra, setExtra] = useState<Record<string, Row[]>>({});
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (query = sql) => {
    if (!query.trim()) return;
    setBusy(true);
    const started = performance.now();
    try {
      const { rows, columns } = await runWorkspaceQuery(query);
      setResult({ rows: rows.slice(0, 500), columns, ms: performance.now() - started });
      setHistory((h) => [query, ...h.filter((x) => x !== query)].slice(0, 20));
    } catch (error) {
      setResult({ rows: [], columns: [], ms: performance.now() - started, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const load = async (file: File) => {
    const text = await file.text();
    const name = file.name.replace(/\.[^.]+$/, "").replace(/\W+/g, "_").toLowerCase() || "upload";
    let rows: Row[] = [];
    try {
      if (/\.json$/i.test(file.name)) {
        const parsed = JSON.parse(text) as unknown;
        rows = Array.isArray(parsed) ? (parsed as Row[]) : [parsed as Row];
      } else {
        const lines = text.split(/\r?\n/).filter(Boolean);
        const head = lines[0]!.split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
        rows = lines.slice(1).map((line) => {
          const cells = line.split(",");
          return Object.fromEntries(head.map((h, i) => {
            const raw = (cells[i] ?? "").trim().replace(/^"|"$/g, "");
            const num = Number(raw);
            return [h, raw !== "" && !Number.isNaN(num) ? num : raw];
          }));
        });
      }
      addLoadedTable(name, rows);
      setExtra((e) => ({ ...e, [name]: rows }));
      const q = `SELECT * FROM ${name} LIMIT 50`;
      setSql(q);
      toast(`Loaded ${rows.length} rows into “${name}”`);
      void run(q);
    } catch {
      toast("Couldn't read that file — use CSV or JSON");
    }
  };

  const tables = useMemo(() => [...BUILT_IN_TABLES, ...Object.keys(extra)], [extra]);

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-2">
        {!result ? (
          <div className="flex flex-col items-center px-4 pb-4 pt-8 text-center">
            <Database size={20} className="text-ink-tertiary" />
            <p className="mt-2 text-[12.5px] text-ink-secondary">Agents can query these tables too. Write a SELECT below, or load a file.</p>
            <p className="mt-1 text-[11px] text-ink-tertiary">Tables: {tables.join(", ")}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-1.5">
              {STARTERS.map((s) => (
                <button key={s.label} type="button" onClick={() => { setSql(s.sql); void run(s.sql); }} className="lift rounded-full bg-white/[0.05] px-2.5 py-1 text-[11.5px] text-ink-secondary ring-1 ring-white/[0.06] hover:text-ink">
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        ) : result.error ? (
          <p className="mt-3 animate-pop-in rounded-[10px] bg-[#ff6b62]/[0.08] p-3 font-mono text-[11.5px] text-[#ffb1ab] ring-1 ring-[#ff6b62]/20">{result.error}</p>
        ) : (
          <div className="animate-fade-in">
            <p className="flex items-center gap-1.5 py-2 text-[11px] text-ink-tertiary">
              <Table size={11} /> {result.rows.length} row{result.rows.length === 1 ? "" : "s"} · {result.ms.toFixed(1)} ms
            </p>
            <div className="overflow-auto rounded-[8px] ring-1 ring-white/[0.06]">
              <table className="w-full border-collapse text-left font-mono text-[11px]">
                <thead className="sticky top-0 bg-card">
                  <tr>
                    {result.columns.map((c) => (
                      <th key={c} className="whitespace-nowrap border-b border-white/[0.06] px-2 py-1.5 font-medium text-ink-secondary">{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, i) => (
                    <tr key={i} className="odd:bg-white/[0.015] hover:bg-white/[0.04]">
                      {result.columns.map((c) => (
                        <td key={c} className="max-w-[220px] truncate border-b border-white/[0.03] px-2 py-1 text-ink" title={String(row[c] ?? "")}>
                          {row[c] === null || row[c] === undefined ? <span className="text-ink-tertiary">null</span> : String(row[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-white/[0.06] p-2.5">
        <div className="relative mb-1.5 flex items-center justify-end gap-1">
          <button type="button" onClick={() => fileRef.current?.click()} className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
            <Upload size={11} /> Load CSV / JSON
          </button>
          <button type="button" aria-controls={historyOpen ? "query-history" : undefined} aria-expanded={historyOpen} onClick={() => setHistoryOpen((v) => !v)} disabled={!history.length} className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-ink-tertiary hover:bg-white/[0.06] hover:text-ink disabled:opacity-40">
            <History size={11} /> History
          </button>
          {historyOpen && history.length > 0 && (
            <div id="query-history" ref={historyPopup} className="absolute menu-up bottom-7 right-0 z-20 max-h-[min(50vh,320px)] w-[300px] overflow-y-auto animate-pop-in rounded-[10px] border border-white/[0.08] bg-surface p-1 shadow-xl">
              {history.map((h) => (
                <button key={h} type="button" onClick={() => { setSql(h); setHistoryOpen(false); }} className="block w-full truncate rounded-[6px] px-2 py-1.5 text-left font-mono text-[11px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
                  {h}
                </button>
              ))}
            </div>
          )}
          <input ref={fileRef} type="file" hidden accept=".csv,.json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = ""; }} />
        </div>
        <div className="flex items-end gap-2 rounded-[10px] bg-black/30 p-2 ring-1 ring-white/[0.06] focus-within:ring-white/15">
          <textarea
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void run();
              }
            }}
            rows={3}
            spellCheck={false}
            aria-label="SQL"
            className="min-h-[54px] flex-1 resize-none bg-transparent font-mono text-[12px] leading-5 text-ink outline-none"
          />
          <button type="button" onClick={() => void run()} disabled={busy} title="Run (Ctrl+Enter)" className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-accent text-accent-ink transition hover:brightness-110 disabled:opacity-50">
            <Play size={13} fill="currentColor" />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- files */

function FilesTab({ bot }: { bot: Bot }) {
  const shared = useApp((s) => s.prefs.workingFolder);
  const folder = bot.workingFolder ?? shared;
  const thread = useActiveThread();
  const desktop = !!window.desktop?.pickFolder;

  const files = useMemo(() => {
    const out: { name: string; note: string; at: number }[] = [];
    for (const m of thread?.messages ?? []) {
      for (const t of m.tools ?? []) {
        if ((t.name === "write_file" || t.name === "canvas_edit") && t.path && t.status === "done") out.push({ name: t.path, note: "written", at: m.at });
      }
      if (m.body.kind !== "text") continue;
      const re = /`([^`\n]+\.[\w]+)`:\n```[\w]*\n([\s\S]*?)\n```/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(m.body.text))) out.push({ name: match[1]!, note: `attached · ${(match[2]!.length / 1024).toFixed(1)} KB`, at: m.at });
    }
    return out;
  }, [thread]);

  // what's actually in the working folder (desktop app)
  const [listing, setListing] = useState<{ path: string; dir: boolean; size: number }[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const refresh = () => {
    const api = window.desktop?.files;
    if (!api || !folder) return;
    api
      .list(".", bot.id)
      .then((rows) => {
        setListing(rows);
        setListError(null);
      })
      .catch((e: unknown) => setListError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e)));
  };
  useEffect(refresh, [folder, files.length]);

  // the file opened below the lists (desktop app, working folder only)
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => setOpened(null), [folder, bot.id]);
  const canOpen = !!(folder && desktop && window.desktop?.files?.read);
  const open = (path: string) => {
    if (!canOpen) return;
    // canvases open in the canvas window, to edit by hand
    if (isCanvasFile(path)) openCanvas({ botId: bot.id, path });
    else setOpened(path);
  };

  return (
    <div className="space-y-3 px-4 pb-6">
      <section className="rounded-[14px] bg-surface p-3.5">
        <h3 className="text-[13.5px] font-medium text-ink">Working folder</h3>
        <div className="mt-2 flex items-center gap-2">
          <FolderOpen size={15} className="shrink-0 text-ink-tertiary" />
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-secondary" title={folder ?? undefined}>
            {folder ?? `${bot.name}'s private folder`}
          </span>
          {folder && desktop && (
            <button type="button" onClick={() => void window.desktop?.openPath?.(folder)} className="h-7 rounded-[7px] px-2 text-[12px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              Open
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              if (!desktop) {
                toast("Choosing a folder needs the desktop app");
                return;
              }
              const picked = await window.desktop!.pickFolder!();
              if (picked) {
                setPrefs({ workingFolder: picked });
                toast("Working folder updated");
              }
            }}
            className="h-7 rounded-[7px] bg-white/[0.07] px-2.5 text-[12px] text-ink transition hover:bg-white/[0.12]"
          >
            Change
          </button>
        </div>
      </section>

      <section className="rounded-[14px] bg-surface p-3.5">
        <h3 className="text-[13.5px] font-medium text-ink">Changed in this chat</h3>
        {files.length === 0 ? (
          <p className="mt-1 text-[12px] leading-5 text-ink-secondary">Files {bot.name} makes or changes in this chat — and files you attach — show up here.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {files.map((f, i) => {
              const row = (
                <>
                  <FileText size={13} className="text-ink-tertiary" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{f.name}</span>
                  <span className="text-[11px] text-ink-tertiary">{f.note}</span>
                </>
              );
              return (
                <li key={`${f.name}-${i}`} className="animate-rise-in" style={{ animationDelay: `${i * 30}ms` }}>
                  {canOpen && f.note === "written" ? (
                    <button type="button" onClick={() => open(f.name)} title={`Open ${f.name}`} className={`flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] hover:bg-white/[0.04] ${opened === f.name ? "bg-white/[0.06]" : ""}`}>
                      {row}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] hover:bg-white/[0.04]">{row}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {folder && desktop && (
        <section className="rounded-[14px] bg-surface p-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-[13.5px] font-medium text-ink">In the folder</h3>
            <button type="button" onClick={refresh} aria-label="Refresh folder" className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
              <RotateCw size={12.5} />
            </button>
          </div>
          {listError ? (
            <p className="mt-1 text-[12px] text-[#ff9a93]">{listError}</p>
          ) : !listing ? (
            <p className="mt-1 text-[12px] text-ink-tertiary">Loading…</p>
          ) : listing.length === 0 ? (
            <p className="mt-1 text-[12px] text-ink-tertiary">Empty.</p>
          ) : (
            <ul className="mt-1.5 max-h-[260px] space-y-0.5 overflow-y-auto">
              {listing.map((e) => {
                const row = (
                  <>
                    {e.dir ? <Folder size={12.5} className="text-ink-tertiary" /> : <FileText size={12.5} className="text-ink-tertiary" />}
                    <span className="min-w-0 flex-1 truncate font-mono text-ink">{e.path}{e.dir ? "/" : ""}</span>
                    {!e.dir && <span className="text-[10.5px] text-ink-tertiary">{(e.size / 1024).toFixed(1)} KB</span>}
                  </>
                );
                return (
                  <li key={e.path}>
                    {e.dir ? (
                      <div className="flex items-center gap-2 rounded-[7px] px-2 py-1 text-[12px] hover:bg-white/[0.04]">{row}</div>
                    ) : (
                      <button type="button" onClick={() => open(e.path)} title={`Open ${e.path}`} className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1 text-left text-[12px] hover:bg-white/[0.04] ${opened === e.path ? "bg-white/[0.06]" : ""}`}>
                        {row}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-[11px] leading-4 text-ink-tertiary">Agents can list, read and write files here — and only here. Writing a file asks for your OK first, unless you change "Write files" in Settings → Permissions.</p>
        </section>
      )}

      {opened && canOpen && <FileViewer key={`${opened}|${files.length}`} path={opened} botId={bot.id} onClose={() => setOpened(null)} />}
    </div>
  );
}

/** A file from the working folder: Markdown drawn (diagrams included), .mmd as a diagram, anything else as text. */
function FileViewer({ path, botId, onClose }: { path: string; botId: string; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    setError(null);
    window
      .desktop!.files!.read(path, botId)
      .then(setText)
      .catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e)));
  };
  useEffect(load, [path, botId]);
  const ext = path.toLowerCase().split(".").pop() ?? "";

  return (
    <section className="animate-rise-in rounded-[14px] bg-surface p-3.5" aria-label={`Viewing ${path}`}>
      <div className="flex items-center gap-1.5">
        <FileText size={13} className="shrink-0 text-ink-tertiary" />
        <h3 className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-ink" title={path}>
          {path}
        </h3>
        <button type="button" onClick={load} aria-label="Reload file" className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
          <RotateCw size={12.5} />
        </button>
        <button type="button" onClick={onClose} aria-label="Close file" className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
          <X size={13} />
        </button>
      </div>
      <div className="mt-2 max-h-[70vh] overflow-y-auto">
        {error ? (
          <p className="text-[12px] text-[#ff9a93]">{error}</p>
        ) : text === null ? (
          <p className="text-[12px] text-ink-tertiary">Loading…</p>
        ) : ext === "md" || ext === "markdown" ? (
          <Markdown text={text} className="md-compact text-[13px]" />
        ) : ext === "mmd" || ext === "mermaid" ? (
          <MermaidBlock text={text} />
        ) : (
          <pre className="overflow-x-auto whitespace-pre font-mono text-[11.5px] leading-[1.6] text-ink">{text}</pre>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------ the agents' browser */

/** The desktop app's real browser, drawn by main over this placeholder and shared with the agents. */
function LiveBrowser({ bot }: { bot: Bot }) {
  const api = window.desktop!.browser!;
  const profiles = useApp((st) => st.prefs.browserProfiles);
  const key = browserKeyFor(bot, profiles);
  const enabled = useApp((st) => st.prefs.features.browser);
  const features = useApp((st) => st.prefs.features);
  const sheet = useApp((st) => st.ui.sheet);
  const profileOpen = useApp((st) => st.ui.profileOpen);
  const [state, setState] = useState<AgentBrowserState | null>(null);
  const [address, setAddress] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const blank = !state?.url || state.url === "about:blank";

  useEffect(() => {
    void api.state(key).then(setState).catch(() => undefined);
    return api.onState((st) => {
      if (st.key === key) setState(st);
    });
  }, [api, key]);
  useEffect(() => setAddress(blank ? "" : (state?.url ?? "")), [state?.url, blank]);

  // keep the native page exactly over the placeholder; hide it under dialogs and menus
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let frame = 0;
    let covered = false;
    const send = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!enabled || sheet || profileOpen || covered || blank) return api.bounds(null, key);
        const r = el.getBoundingClientRect();
        api.bounds({ x: r.left, y: r.top, width: r.width, height: r.height }, key);
      });
    };
    const check = () => {
      const now = !!document.querySelector("[role=dialog],[role=menu]");
      if (now !== covered) {
        covered = now;
        send();
      }
    };
    covered = !!document.querySelector("[role=dialog],[role=menu]");
    const ro = new ResizeObserver(send);
    ro.observe(el);
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", send);
    // the panel slides in; place the page again once it has settled
    const late = window.setTimeout(send, 380);
    send();
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", send);
      window.clearTimeout(late);
      cancelAnimationFrame(frame);
      api.bounds(null, key);
    };
  }, [api, key, enabled, sheet, profileOpen, blank]);

  const control = !!state?.userControl;
  return (
    <div className="flex h-full flex-col px-3 pb-3">
      <div className="mb-2 flex items-center gap-3 rounded-[12px] bg-surface px-3 py-2.5">
        <Globe size={15} className="text-ink-secondary" />
        <span className="flex-1 text-[13px] text-ink">Let agents use this browser</span>
        <Switch label="Let agents use the browser" checked={enabled} onChange={(v) => setPrefs({ features: { ...features, browser: v } })} />
      </div>

      <div className={"flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.06] transition-opacity " + (enabled ? "" : "pointer-events-none opacity-40")}>
        <div className="flex items-center gap-1.5 border-b border-white/[0.05] px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate px-1 text-[11.5px] text-ink-secondary">{state?.loading ? "Loading…" : state?.title || (blank ? "New tab" : state?.url)}</span>
          <button
            type="button"
            onClick={() => void api.control(!control, key).then(setState)}
            title={control ? "Let agents use the browser again" : "Pause agents here while you click and sign in"}
            className={"flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] ring-1 transition " + (control ? "bg-[#f5a524]/15 text-[#f5c46b] ring-[#f5a524]/40" : "text-ink-secondary ring-white/10 hover:text-ink")}
          >
            {control ? <Hand size={11} /> : <Eye size={11} />}
            {control ? "You're in control · Hand back" : "Agents can act · Take control"}
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (address.trim()) void api.navigate(address, key).then(setState).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)));
          }}
          className="flex items-center gap-1 border-b border-white/[0.05] px-2 py-1.5"
        >
          <NavButton label="Back" onClick={() => void api.go("back", key)} disabled={!state?.canBack}>
            <ArrowLeft size={13} />
          </NavButton>
          <NavButton label="Forward" onClick={() => void api.go("forward", key)} disabled={!state?.canForward}>
            <ArrowRight size={13} />
          </NavButton>
          <NavButton label="Reload" onClick={() => void api.go("reload", key)} disabled={blank}>
            <RotateCw size={12.5} className={state?.loading ? "animate-spin" : ""} />
          </NavButton>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Search or enter address"
            aria-label="Address"
            className="h-7 min-w-0 flex-1 rounded-full bg-black/30 px-3 text-center text-[12px] text-ink outline-none ring-1 ring-white/[0.05] placeholder:text-ink-tertiary focus:text-left focus:ring-white/15"
          />
          {!blank && (
            <NavButton label="Open in your browser" onClick={() => window.open(state!.url, "_blank", "noopener")}>
              <ExternalLink size={12.5} />
            </NavButton>
          )}
        </form>
        <div ref={host} className="relative min-h-0 flex-1 bg-sunken">
          {(blank || !enabled) && (
            <div className="absolute inset-0 grid place-items-center p-6 text-center">
              <div>
                <Globe size={22} className="mx-auto text-ink-tertiary" />
                <p className="mt-2 text-[12.5px] text-ink-secondary">{bot.name} and the team browse here — you'll see every page they open.</p>
                <p className="mt-1 text-[11px] leading-4 text-ink-tertiary">Type an address to open a page yourself. Sign in to a site once and agents can use it; it stays signed in.</p>
              </div>
            </div>
          )}
          {(sheet || profileOpen) && !blank && enabled && <div className="absolute inset-0 grid place-items-center text-[11.5px] text-ink-tertiary">Hidden while a window is open</div>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------ what the agent did */

const ACTION_TOOLS = /^(browser_|computer_|screen_|query_workspace|write_file|read_file|list_files|canvas_)/;

function RecentActions({ bot }: { bot: Bot }) {
  const threads = useApp((st) => st.threads);
  const actions = useMemo(() => {
    const out: { id: string; name: string; detail?: string; status: string; at: number }[] = [];
    for (const t of Object.values(threads)) {
      if (t.botId !== bot.id) continue;
      for (const m of t.messages) for (const a of m.tools ?? []) if (ACTION_TOOLS.test(a.name)) out.push({ id: a.id, name: a.name, detail: a.detail, status: a.status, at: m.at });
    }
    return out.sort((a, b) => b.at - a.at).slice(0, 8);
  }, [threads, bot.id]);
  if (!actions.length) return null;
  const label = (name: string) =>
    name.startsWith("browser_")
      ? "Browser · " + name.slice(8)
      : name.startsWith("computer_")
        ? "This PC · " + name.slice(9)
        : name.startsWith("screen_")
          ? "This PC · " + name.replace("_", " ")
        : name === "query_workspace"
          ? "Data · query"
          : "Files · " + name.replace("_", " ");
  return (
    <section className="rounded-[14px] bg-surface p-3.5">
      <h3 className="text-[14px] font-medium text-ink">Recent actions</h3>
      <ol className="mt-2 space-y-1.5">
        {actions.map((a) => (
          <li key={a.id} className="flex items-start gap-2 text-[12px] leading-5">
            <span className={"mt-[7px] size-1.5 shrink-0 rounded-full " + (a.status === "done" ? "bg-[#3ecf8e]" : a.status === "running" ? "animate-pulse bg-accent" : "bg-[#f5a524]")} />
            <span className="min-w-0 flex-1">
              <span className="text-ink">{label(a.name)}</span>
              {a.detail && <span className="block truncate text-ink-tertiary">{a.detail}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The agent's cloud computer screen: refreshed every few seconds while agents are working. */
function CloudPreview({ id, busy }: { id: string; busy: boolean }) {
  const orgo = useOrgo();
  const computer = orgo?.computers.find((c) => c.id === id);
  if (!computer)
    return (
      <div className="absolute inset-0 grid place-items-center bg-black p-3 text-center text-[11.5px] text-ink-tertiary">
        {orgo ? "That cloud computer isn't in your Orgo account any more. Pick another below." : "Loading the cloud computer…"}
      </div>
    );
  return <CloudScreen computer={computer} every={busy ? 4000 : 15000} className="absolute inset-0" />;
}
