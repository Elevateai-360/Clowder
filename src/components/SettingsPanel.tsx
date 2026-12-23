import { useOrgo } from "./OrgoComputers";
import { confirmDialog, type ConfirmOptions } from "./ConfirmDialog";
import { CrewActivity } from "./CrewActivity";
import { BrowserProfilesGroup } from "./BrowserProfiles";
import { PrivateDesktopPanel } from "./PrivateDesktop";
import { PinnedPagesGroup } from "./PinnedPages";
import { ServiceKeysGroup } from "./ServiceKeys";
import { ThemesGroups } from "./ThemesSection";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  Cpu,
  CreditCard,
  Database,
  Download,
  LayoutGrid,
  Lock,
  MessageSquare,
  Mic,
  Network,
  Palette,
  RefreshCw,
  ScrollText,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  ToggleLeft,
  Trash2,
  Upload,
  User,
  Wallet,
  X,
} from "lucide-react";
import { CatAvatar } from "./CatAvatar";
import { HardDrive as HardDriveIcon, Monitor as MonitorIcon } from "lucide-react";
import { allConnections, modelRef } from "../lib/providers";
import { formatUsd, priceFor, priceSource, spendSince, startOfMonth } from "../lib/pricing";
import { forecastAll } from "../lib/costForecast";
import { useForecastState } from "../state/costForecast";
import { lookLine, planLook, PLAN_SHARE_CHOICES, shareSetting } from "../lib/planShare";
import { usePlanShare } from "../state/planShare";
import { updatesApi, useUpdates } from "../lib/updates";
import { formatTokens, totalsByConnection } from "../lib/usage";
import { removeKey, vaultStatus } from "../lib/vault";
import { closeSheet, openSheet, setPrefs, toast, updateConnection } from "../state/actions";
import { CREDIT_PACKS, CREW_BASE_PRICE, CREW_EXTRA_PRICE, CREW_MONTHLY_CREDITS, CREW_RULE_LABELS, creditsAvailable, crewPrice, effectiveRules, FREE_SHARES, type CrewInfo, type CrewMember, type CrewPlan, type CrewRules as CrewRulesT } from "../lib/crew";
import { createCrew, deleteCrew, inviteCrewmate, leaveCrew, refreshCrewPlan, removeCrewmate, renameCrew, revokeCrewInvite, setCrewRules, useCrewPlan } from "../state/crew";
import { beginPayment, isNoCredits, PaymentWaitingRow, useCredits } from "./PaymentWaiting";
import { exportSnapshot, importSnapshot, resetAll, setUi, useApp } from "../state/store";
import { groqReady } from "../lib/voiceListen";
import { judgeModelLabel, pickJudge } from "../lib/riskJudge";
import type { Features, Theme } from "../types";
import { BotApiSettings } from "./VoiceAndApi";
import { TailscaleSettings } from "./TailscaleSettings";
import { OutgoingEventsSettings } from "./OutgoingEventsSettings";
import { OutsideAgentsSettings } from "./OutsideAgentsSettings";
import { DevicesSection, useDevices } from "./CloudDesktop";
import { PairedPhonesSection } from "./PairedPhones";
import { SlackSection } from "./SlackSection";
import { BrandMark } from "./ModelPicker";
import { Switch } from "./Sheet";
import { AuditSection, DatabaseSection, PermissionsSection } from "./TrustPanels";
import { SpendDashboard } from "./SpendDashboard";

import { Select } from "./Select";
import { VoiceSection } from "./VoiceSection";
type Item = {
  id: string;
  label: string;
  icon: typeof Cpu;
  /** only shown in advanced mode */ advanced?: boolean;
  /** only shown in the Windows desktop app */ windowsOnly?: boolean;
};
type Group = { title: string; items: Item[] };

/**
 * The sidebar: plain section labels, every page an equal item. Basic mode shows
 * the everyday pages; advanced mode adds the controls most people never need.
 * Page ids are stable (deep links and the stored section use them).
 */
const GROUPS: Group[] = [
  {
    title: "General",
    items: [
      { id: "computer", label: "Overview", icon: LayoutGrid },
      { id: "account", label: "You & your agents", icon: User },
      { id: "billing", label: "Plan & billing", icon: CreditCard },
    ],
  },
  {
    title: "AI & agents",
    items: [
      { id: "ai", label: "AI providers", icon: Sparkles },
      { id: "features", label: "Features", icon: ToggleLeft },
      { id: "voice", label: "Voice", icon: Mic, windowsOnly: true },
      { id: "spending", label: "Spending", icon: Wallet },
      { id: "vault", label: "Vault", icon: Lock },
      { id: "permissions", label: "Permissions", icon: ShieldCheck, advanced: true },
    ],
  },
  {
    title: "Computers",
    items: [
      { id: "devices", label: "Devices", icon: Network },
      { id: "phones", label: "Paired phones", icon: Smartphone },
      { id: "slack", label: "Slack", icon: MessageSquare },
      { id: "desktops", label: "Desktops & browser", icon: MonitorIcon },
      { id: "phone", label: "Phone & devices", icon: Smartphone, advanced: true },
      { id: "storage", label: "Storage", icon: HardDriveIcon },
      { id: "import", label: "Import & export", icon: Upload },
      { id: "database", label: "Data", icon: Database, advanced: true },
      { id: "audit", label: "Audit log", icon: ScrollText, advanced: true },
    ],
  },
  {
    title: "App",
    items: [
      { id: "appearance", label: "Appearance", icon: Palette },
      { id: "updates", label: "Updates", icon: RefreshCw },
    ],
  },
];

const ADVANCED_ONLY = new Set(GROUPS.flatMap((g) => g.items).filter((i) => i.advanced).map((i) => i.id));
const isWindows = () => typeof window !== "undefined" && window.desktop?.platform === "win32";
const WINDOWS_ONLY = new Set(GROUPS.flatMap((g) => g.items).filter((i) => i.windowsOnly).map((i) => i.id));
const visible = (i: Item, advanced: boolean) => (advanced || !i.advanced) && (!i.windowsOnly || isWindows());

const SIDEBAR_COLORS = ["#3b82f6", "#14b8a6", "#eab308", "#ef4444", "#a855f7"];
const ACCENTS = ["#1084fe", "#7c5cff", "#10b981", "#f59e0b", "#ef4444", "#ec4899"];

export function SettingsPanel() {
  const section = useApp((s) => s.ui.settingsSection);
  const prefs = useApp((s) => s.prefs);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSheet();
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const updates = useUpdates();
  const q = query.trim().toLowerCase();
  const groups = GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((i) => visible(i, prefs.advanced) && (!q || `${i.label} ${g.title}`.toLowerCase().includes(q))),
  })).filter((g) => g.items.length);
  // a section hidden by switching advanced mode off falls back to the overview
  const shown = (!prefs.advanced && ADVANCED_ONLY.has(section)) || (WINDOWS_ONLY.has(section) && !isWindows()) ? "computer" : section;
  const ready = updates.phase === "available" || updates.phase === "ready";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close" onClick={closeSheet} className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]" />
      <div role="dialog" aria-modal="true" aria-label="Settings" className="relative flex h-[min(720px,88vh)] w-full max-w-[920px] animate-pop-in overflow-hidden rounded-[16px] border border-white/[0.08] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]">
        <nav className="hidden w-[234px] shrink-0 flex-col bg-rail border-r border-white/[0.06] p-2.5 sm:flex">
          <label className="mb-3 flex h-9 items-center gap-2 rounded-[9px] bg-white/[0.04] px-2.5 text-ink-tertiary ring-1 ring-white/[0.06] focus-within:ring-accent/50">
            <Search size={13} />
            <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search settings" className="w-full bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-tertiary" />
            <kbd className="rounded border border-white/10 px-1 font-mono text-[10px]">/</kbd>
          </label>
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
            {groups.map((g) => (
              <div key={g.title} className="mb-3">
                <p className="px-2 pb-1 pt-1.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-tertiary">{g.title}</p>
                {g.items.map(({ id, label, icon: Icon, advanced }) => {
                  const active = shown === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setUi({ settingsSection: id })}
                      aria-current={active ? "page" : undefined}
                      className={`relative flex h-8 w-full items-center gap-2.5 rounded-[8px] pl-3 pr-2 text-left text-[12.5px] transition ${
                        active ? "bg-accent/10 font-medium text-ink ring-1 ring-inset ring-accent/20" : "text-ink-secondary hover:bg-white/[0.04] hover:text-ink"
                      } ${advanced ? "animate-rise-in" : ""}`}
                    >
                      {active && <span aria-hidden className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-accent" />}
                      <Icon size={14} strokeWidth={1.9} className={active ? "text-accent" : ""} />
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      {id === "updates" && ready && <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold leading-4 text-accent-ink">New</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            {!groups.length && <p className="px-2 py-3 text-[12px] text-ink-tertiary">No settings match “{query}”.</p>}
          </div>
          <div className="flex items-center justify-between border-t border-white/[0.06] px-2 pt-2.5">
            <span className="text-[12.5px] text-ink-secondary">Advanced mode</span>
            <Switch label="Advanced mode" checked={prefs.advanced} onChange={(v) => setPrefs({ advanced: v })} />
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-white/[0.06] px-5 py-3 pr-14 sm:hidden">
            <Select value={shown} onChange={(e) => setUi({ settingsSection: e.target.value })} className="flex-1 rounded-md bg-field px-2 py-1.5 text-[13px] text-ink">
              {GROUPS.flatMap((g) => g.items.filter((i) => visible(i, prefs.advanced))).map((i) => (
                <option key={i.id} value={i.id}>{i.label}</option>
              ))}
            </Select>
          </div>
          <button type="button" onClick={closeSheet} aria-label="Close settings" className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.07] hover:text-ink">
            <X size={16} />
          </button>
          <div key={shown} className="min-h-0 flex-1 animate-rise-in overflow-y-auto px-4 py-6 sm:px-7">
            <Section id={shown} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ id }: { id: string }) {
  switch (id) {
    case "devices":
      return <Devices />;
    case "phones":
      return <PairedPhones />;
    case "slack":
      return <SlackSection Title={Title} Group={Group} />;
    case "phone":
      return <Phone />;
    case "ai":
      return <AI />;
    case "vault":
      return <Vault />;
    case "database":
      return <DatabaseSection />;
    case "permissions":
      return <PermissionsSection />;
    case "audit":
      return <AuditSection />;
    case "spending":
      return <Spending />;
    case "import":
      return <ImportExport />;
    case "features":
      return <FeaturesSection />;
    case "voice":
      return <VoiceSettings />;
    case "account":
      return <Account />;
    case "billing":
      return <Billing />;
    case "desktops":
      return <DesktopsSection />;
    case "storage":
      return <StorageSection />;
    case "appearance":
      return <Appearance />;
    case "updates":
      return <Updates />;
    default:
      return <Overview />;
  }
}

/* ---------------------------------------------------------------- sections */

/**
 * A sidebar picture from any image file: scaled down to what the 300 × 220 strip
 * can show (crisp on high-DPI screens) and saved as a small JPEG, so big photos
 * work and the setting stays light enough to sync.
 */
async function sidebarPicture(file: File): Promise<string> {
  if (!file.type.startsWith("image/") || file.size > 40_000_000) throw new Error("not a usable image");
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 900 / bitmap.width, 660 / bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

function Overview() {
  const prefs = useApp((s) => s.prefs);
  const connections = useApp((s) => s.connections);
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  // the built-in demo isn't a real account
  const ready = allConnections(connections).filter((c) => c.enabled && c.kind !== "demo").length;
  const appsConnected = useApp((s) => s.apps.filter((a) => a.connected && a.id !== "composio").length);
  const devices = useDevices();
  const updates = useUpdates();
  const synced = devices.db?.phase === "online" || devices.db?.phase === "connecting" || devices.db?.phase === "offline";
  const computers = devices.list?.length ?? 1;
  const devicesSummary = !synced ? "This computer only" : computers > 1 ? `${computers} computers` : "This computer";

  return (
    <>
      <Title title="Overview" />
      <div className="panel-feature mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-card p-5 ring-1 ring-white/[0.08]">
        <div>
          <p className="text-[16px] font-semibold tracking-tight">Clowder <span className="text-xs font-normal text-ink-secondary">v{__APP_VERSION__}</span></p>
          <p className="mt-1 text-[12.5px] text-ink-secondary">Agents {bots.length} &middot; Threads {Object.keys(threads).length} &middot; Connected apps {appsConnected}</p>
        </div>
        <div className="flex -space-x-2">
          {bots.filter((bot) => !bot.hidden).slice(0, 6).map((bot) => (
            <span key={bot.id} title={bot.name} className="grid size-9 place-items-center rounded-full bg-panel ring-2 ring-card">
              <CatAvatar bot={bot} size={26} />
            </span>
          ))}
        </div>
      </div>
      <Group title="At a glance">
        <LinkRow label="You & your agents" value={prefs.displayName && prefs.displayName !== "You" ? `Agents call you ${prefs.displayName}` : "Add your name"} to="account" />
        <LinkRow label="Devices" value={devicesSummary} to="devices" />
        <LinkRow label="AI providers" value={ready ? `${ready} ready` : "Demo only — connect one"} to="ai" />
        <LinkRow label="Updates" value={updates.phase === "available" || updates.phase === "ready" ? "Update ready" : `${__APP_VERSION__} · up to date`} to="updates" />
        <LinkRow label="Appearance" value={prefs.theme === "system" ? "Follows your computer" : `${prefs.theme[0].toUpperCase()}${prefs.theme.slice(1)} mode`} to="appearance" />
        {prefs.advanced && (
          <>
            <button type="button" onClick={() => openSheet("apps")} className="flex w-full items-center justify-between px-3.5 py-3 text-left text-[13px] text-ink transition hover:bg-white/[0.03]">
              Apps
              <span className="flex items-center gap-1 text-[12.5px] text-ink-secondary">
                {appsConnected ? `${appsConnected} connected` : "None yet"} <ArrowUpRight size={13} />
              </span>
            </button>
          </>
        )}
      </Group>
      {prefs.advanced && <Stats />}
    </>
  );
}

function Stats() {
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  const usage = useApp((s) => s.usage);
  const list = Object.values(threads);
  return (
    <Group title="Advanced">
      <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[11.5px] leading-5 text-ink-secondary">
{`agents        ${bots.length}
threads       ${list.length} (${list.filter((t) => t.parentId).length} sub-threads)
messages      ${list.reduce((n, t) => n + t.messages.length, 0)}
hand-offs     ${list.reduce((n, t) => n + t.messages.filter((m) => m.body.kind === "handoff").length, 0)}
api requests  ${usage.length}`}
      </pre>
    </Group>
  );
}

function Devices() {
  return <DevicesSection Title={Title} Group={Group} />;
}

function PairedPhones() {
  return <PairedPhonesSection Title={Title} Group={Group} />;
}

function Phone() {
  return (
    <>
      <Title title="Phone & devices" sub="Chat with your agents from your phone." />
      <div className="rounded-[14px] bg-card p-5 ring-1 ring-white/[0.05]">
        <div className="flex items-start gap-4">
          <div className="grid size-[92px] shrink-0 grid-cols-6 gap-[3px] rounded-[10px] bg-[#fff] p-2 opacity-25" aria-hidden>
            {Array.from({ length: 36 }, (_, i) => (
              <span key={i} className={(i * 7) % 3 === 0 || i % 5 === 0 ? "bg-black" : ""} />
            ))}
          </div>
          <div>
            <p className="text-[14px] font-medium text-ink">Not set up on this computer</p>
            <p className="mt-1 text-[12.5px] leading-5 text-ink-secondary">Pairing a phone needs a relay server so your phone can reach this computer. This build runs entirely locally, so pairing is switched off.</p>
          </div>
        </div>
      </div>
    </>
  );
}

function AI() {
  const connections = useApp((s) => s.connections);
  const defaultModel = useApp((s) => s.prefs.defaultModel);
  const all = allConnections(connections).filter((c) => c.enabled);
  return (
    <>
      <Title title="AI" sub="Providers, keys and the default model for new agents." />
      <Group title="Providers">
        {allConnections(connections).map((c) => (
          <div key={c.id} className="flex items-center gap-3 px-3.5 py-2.5">
            <BrandMark connection={c} size={16} />
            <span className="flex-1 text-[13px] text-ink">{c.name}</span>
            <span className="text-[12px] text-ink-tertiary">{c.kind === "demo" ? "built in" : c.lastTest?.ok ? `${c.models.length} models` : "not verified"}</span>
          </div>
        ))}
        <button type="button" onClick={() => openSheet("providers")} className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[13px] text-accent hover:bg-white/[0.03]">
          Add or manage providers <ChevronRight size={14} />
        </button>
      </Group>
      <Group title="New agents">
        <Row label="Default model" hint="Used when you create an agent.">
          <Select value={defaultModel} onChange={(e) => setPrefs({ defaultModel: e.target.value })} className="max-w-[240px] rounded-[8px] bg-field px-2 py-1.5 text-[12.5px] text-ink ring-1 ring-white/[0.07]">
            {all.flatMap((c) => c.models.map((m) => (
              <option key={`${c.id}-${m.id}`} value={modelRef(c.id, m.id)}>{c.name} · {m.label}</option>
            )))}
          </Select>
        </Row>
      </Group>
    </>
  );
}

function Vault() {
  const connections = useApp((s) => s.connections);
  const [status, setStatus] = useState<{ where: string; encrypted: boolean; path: string } | null>(null);
  useEffect(() => {
    void vaultStatus().then(setStatus);
  }, []);
  const keyed = connections.filter((c) => c.hasKey);
  return (
    <>
      <Title title="Vault" sub="API keys and secrets. They can be replaced or removed, never shown again." />
      <div className={`mb-5 flex items-start gap-2.5 rounded-[10px] px-3.5 py-3 text-[12.5px] ring-1 ${status?.encrypted ? "bg-[#4ade80]/[0.06] text-[#a7f3d0] ring-[#4ade80]/20" : "bg-[#f5a524]/[0.07] text-[#fcd38a] ring-[#f5a524]/20"}`}>
        <Lock size={14} className="mt-0.5 shrink-0" />
        <span className="break-all">
          {status
            ? status.where === "desktop"
              ? status.encrypted
                ? `Encrypted with your operating system's keychain · ${status.path}`
                : `OS encryption isn't available; keys are stored unencrypted · ${status.path}`
              : "Browser preview: keys are kept in this browser's local storage, unencrypted."
            : "Checking…"}
        </span>
      </div>
      <Group title={`Stored keys · ${keyed.length}`}>
        {keyed.length === 0 && <p className="px-3.5 py-3 text-[12.5px] text-ink-tertiary">No keys stored.</p>}
        {keyed.map((c) => (
          <div key={c.id} className="flex items-center gap-3 px-3.5 py-2.5">
            <BrandMark connection={c} size={16} />
            <span className="flex-1 text-[13px] text-ink">{c.name}</span>
            <code className="text-[11.5px] text-ink-tertiary">{c.keyPreview ?? "••••"}</code>
            <button
              type="button"
              onClick={async () => {
                await removeKey(c.id);
                updateConnection(c.id, { hasKey: false, keyPreview: undefined });
                toast(`Key for ${c.name} removed`);
              }}
              className="grid size-7 place-items-center rounded-md text-ink-tertiary transition hover:bg-[#ff6b62]/12 hover:text-[#ff6b62]"
              aria-label={`Remove key for ${c.name}`}
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </Group>
      <ServiceKeysGroup Group={Group} />
    </>
  );
}

function Spending() {
  const connections = useApp((s) => s.connections);
  useApp((s) => s.listPricesEpoch); // redraw when list prices arrive
  const forecastState = useForecastState();
  const ahead = useMemo(() => forecastAll(forecastState, Date.now()), [forecastState]);
  const usage = useApp((s) => s.usage);
  const bots = useApp((s) => s.bots);
  const prefs = useApp((s) => s.prefs);
  const { budgets, prices, spendLimits } = prefs;
  const day = useMemo(() => totalsByConnection(usage, Date.now() - 86_400_000), [usage]);
  const month = startOfMonth();
  const setBudget = (id: string, key: "fiveHour" | "weekly", value: string) => {
    const n = Number(value.replace(/[^\d]/g, ""));
    setPrefs({ budgets: { ...budgets, [id]: { ...(budgets[id] ?? {}), [key]: n > 0 ? n : undefined } } });
  };
  const setLimit = (id: string, value: string) => {
    const n = Number(value.replace(/[^\d.]/g, ""));
    const next = { ...spendLimits };
    if (n > 0) next[id] = n;
    else delete next[id];
    setPrefs({ spendLimits: next });
  };
  const usedModels = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of usage) if (!map.has(r.model)) map.set(r.model, r.connectionId);
    for (const c of connections) for (const m of c.models.slice(0, 6)) if (!map.has(m.id)) map.set(m.id, c.id);
    return [...map.entries()];
  }, [usage, connections]);
  const setPrice = (model: string, key: "input" | "output", value: string) => {
    const n = Number(value.replace(/[^\d.]/g, ""));
    const current = prices[model] ?? priceFor(model, connections.find((c) => c.id === usedModels.find(([m]) => m === model)?.[1]), {}) ?? { input: 0, output: 0 };
    setPrefs({ prices: { ...prices, [model]: { ...current, [key]: Number.isFinite(n) ? n : 0 } } });
  };

  const total = spendSince(usage, connections, prices, month);
  const byAgent = bots
    .map((b) => ({ bot: b, spend: spendSince(usage, connections, prices, month, (r) => r.botId === b.id).total }))
    .filter((x) => x.spend > 0)
    .sort((a, b) => b.spend - a.spend);

  return (
    <>
      <Title title="Spending" sub="Estimated from token counts in each response and the prices below. Your provider's bill is the source of truth." />
      <SpendDashboard />
      {connections.length === 0 && <p className="text-[12.5px] text-ink-tertiary">Connect a provider to start tracking spend.</p>}
      <PlanShareGroup />
      {connections.length > 0 && (
        <Group title="This month">
          <div className="grid grid-cols-3 gap-px bg-white/[0.04]">
            <Stat label="Total" value={formatUsd(total.total)} sub={total.unpricedTokens ? `+ ${formatTokens(total.unpricedTokens)} tokens without a price` : "all usage priced"} />
            <Stat label="Automations, next 30 days" value={`≈ ${formatUsd(ahead.perMonth)}`} sub={ahead.unpricedTokens ? `+ ${formatTokens(Math.round(ahead.unpricedTokens))} tokens without a price` : "switched-on automations"} />
            <Stat label="Top agent" value={byAgent[0] ? byAgent[0].bot.name : "—"} sub={byAgent[0] ? formatUsd(byAgent[0].spend) : "nothing yet"} />
          </div>
          {byAgent.length > 1 && (
            <div className="space-y-1 px-3.5 py-3">
              {byAgent.map(({ bot, spend }) => (
                <div key={bot.id} className="flex items-center gap-2 text-[12.5px]">
                  <span className="w-24 truncate text-ink">{bot.name}</span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                    <span className="block h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${(spend / byAgent[0]!.spend) * 100}%` }} />
                  </span>
                  <span className="w-16 text-right tabular-nums text-ink-secondary">{formatUsd(spend)}</span>
                </div>
              ))}
            </div>
          )}
        </Group>
      )}
      {connections.map((c) => {
        const d = day.get(c.id);
        const spent = spendSince(usage, connections, prices, month, (r) => r.connectionId === c.id).total;
        const limit = spendLimits[c.id];
        return (
          <Group key={c.id} title={c.name}>
            <div className="grid grid-cols-3 gap-px bg-white/[0.04]">
              <Stat label="Today" value={formatUsd(spendSince(usage, connections, prices, Date.now() - 86_400_000, (r) => r.connectionId === c.id).total)} sub={`${d?.requests ?? 0} request${d?.requests === 1 ? "" : "s"}`} />
              <Stat label="This month" value={formatUsd(spent)} sub={limit ? `of ${formatUsd(limit)} limit` : "no limit"} />
              <Stat label="Tokens today" value={formatTokens((d?.input ?? 0) + (d?.output ?? 0))} sub={`${formatTokens(d?.input ?? 0)} in · ${formatTokens(d?.output ?? 0)} out`} />
            </div>
            {limit ? (
              <div className="px-3.5 pt-3">
                <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                  <div className={`h-full rounded-full transition-[width] duration-700 ${spent >= limit ? "bg-[#ff6b62]" : spent > limit * 0.8 ? "bg-[#f5a524]" : "bg-accent"}`} style={{ width: `${Math.min(100, (spent / limit) * 100)}%` }} />
                </div>
              </div>
            ) : null}
            <Row label="Monthly spend limit (USD)" hint="Requests to this provider stop once the month's estimate reaches it.">
              <input defaultValue={limit ?? ""} onBlur={(e) => setLimit(c.id, e.target.value)} placeholder="none" className="h-8 w-[120px] rounded-[8px] bg-field px-2.5 text-right text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]" />
            </Row>
            <Row label="5-hour budget (tokens)" hint="Drives the meter in the model menu.">
              <input defaultValue={budgets[c.id]?.fiveHour ?? ""} onBlur={(e) => setBudget(c.id, "fiveHour", e.target.value)} placeholder="none" className="h-8 w-[120px] rounded-[8px] bg-field px-2.5 text-right text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]" />
            </Row>
            <Row label="Weekly budget (tokens)">
              <input defaultValue={budgets[c.id]?.weekly ?? ""} onBlur={(e) => setBudget(c.id, "weekly", e.target.value)} placeholder="none" className="h-8 w-[120px] rounded-[8px] bg-field px-2.5 text-right text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]" />
            </Row>
          </Group>
        );
      })}
      {usedModels.length > 0 && (
        <Group title="Prices · $ per million tokens">
          {usedModels.map(([model, connectionId]) => {
            const connection = connections.find((c) => c.id === connectionId);
            const price = priceFor(model, connection, prices);
            const custom = !!prices[model];
            return (
              <div key={model} className="flex items-center gap-3 px-3.5 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{model}</span>
                {!price && <span className="text-[11px] text-[#f5a524]">no price</span>}
                {price && !custom && priceSource(model, connection, prices) === "list" && (
                  <span className="text-[11px] text-ink-tertiary" title="From OpenRouter's public price list. Type your own to override.">
                    list price
                  </span>
                )}
                {custom && (
                  <button type="button" onClick={() => { const next = { ...prices }; delete next[model]; setPrefs({ prices: next }); }} className="text-[11px] text-ink-tertiary hover:text-ink">
                    reset
                  </button>
                )}
                <PriceInput label="in" value={price?.input} onCommit={(v) => setPrice(model, "input", v)} />
                <PriceInput label="out" value={price?.output} onCommit={(v) => setPrice(model, "output", v)} />
              </div>
            );
          })}
          <p className="px-3.5 py-2.5 text-[11px] leading-4 text-ink-tertiary">Claude prices are built in. Local servers and your ChatGPT plan are free. Other models use OpenRouter's public list prices until you enter your own.</p>
        </Group>
      )}
    </>
  );
}

/** Settings → Spending: how much of a ChatGPT plan background work may use, and how full each plan looks now. */
function PlanShareGroup() {
  const connections = useApp((s) => s.connections);
  const pref = useApp((s) => s.prefs.backgroundPlanShare);
  const plan = usePlanShare();
  // redrawn every 30 s while open: resets pass and runs leave the 5-hour count without anything else changing
  const [, redraw] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => redraw((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const plans = connections.filter((c) => c.kind === "chatgpt");
  if (!plans.length) return null;
  const share = shareSetting(pref);
  const now = Date.now();
  return (
    <Group title="Background work on your ChatGPT plan">
      <Row label="Background work may use up to" hint="Automations, the nightly memory review, and Bot API or Slack requests while nobody is at the PC. They wait (or use a backup model) once the plan is this full, so you can still chat. Your own chats are never held back.">
        <Select value={String(share)} onChange={(e) => setPrefs({ backgroundPlanShare: Number(e.target.value) })} aria-label="How much of the ChatGPT plan background work may use" className={selectCls}>
          {PLAN_SHARE_CHOICES.map((n) => (
            <option key={n} value={n}>{n ? `${n}% of my plan` : "No limit"}</option>
          ))}
        </Select>
      </Row>
      {plans.map((c) => {
        const look = planLook(plan, c.id, share, now);
        return (
          <div key={c.id} className="flex items-start gap-3 px-3.5 py-2.5">
            <span className="mt-0.5 shrink-0"><BrandMark connection={c} size={16} /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] text-ink">{c.name}</p>
              <p className={`mt-0.5 break-words text-[11.5px] leading-4 ${look.source === "limit" || (share && look.percent >= share) ? "text-[#f5a524]" : "text-ink-tertiary"}`}>{lookLine(look, now, share)}</p>
            </div>
          </div>
        );
      })}
    </Group>
  );
}

function ImportExport() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <Title title="Import & export" sub="Move your agents, threads and settings between computers. API keys are never exported." />
      <Group title="Backup">
        <Row label="Export everything" hint="A JSON file with agents, threads, skills and settings.">
          <button
            type="button"
            className={pillBtn}
            onClick={() => {
              const blob = new Blob([exportSnapshot()], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `clowder-backup-${new Date().toISOString().slice(0, 10)}.json`;
              a.click();
              URL.revokeObjectURL(url);
              toast("Backup downloaded");
            }}
          >
            <Download size={13} className="mr-1 inline" /> Export
          </button>
        </Row>
        <Row label="Import a backup" hint="Replaces agents, threads and settings. Keys need re-entering.">
          <button type="button" className={pillBtn} onClick={() => fileRef.current?.click()}>
            <Upload size={13} className="mr-1 inline" /> Import
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              try {
                importSnapshot(await file.text());
                toast("Backup imported");
              } catch (error) {
                toast(error instanceof Error ? error.message : "Import failed");
              }
            }}
          />
        </Row>
      </Group>
      <Group title="Danger zone">
        <Row label="Reset everything" hint="Back to the starting agents and threads. Stored keys stay in the vault until you remove them.">
          {confirm ? (
            <div className="flex gap-1.5">
              <button type="button" className={ghostBtn} onClick={() => setConfirm(false)}>Cancel</button>
              <button type="button" className="h-8 rounded-full bg-[#ff6b62]/15 px-3 text-[12.5px] text-[#ff8a83] hover:bg-[#ff6b62]/25" onClick={() => { resetAll(); toast("Reset complete"); }}>
                Reset
              </button>
            </div>
          ) : (
            <button type="button" className={ghostBtn} onClick={() => setConfirm(true)}>Reset…</button>
          )}
        </Row>
      </Group>
    </>
  );
}

const FEATURE_ROWS: { key: keyof Features; label: string; hint: string }[] = [
  { key: "sharedContext", label: "Shared team context", hint: "Every agent sees a short digest of what its teammates are working on." },
  { key: "delegation", label: "Agents can ask each other", hint: "Agents may hand a question to a teammate, and you can @mention one in any chat." },
  { key: "subThreadContext", label: "Sub-threads inherit context", hint: "A sub-thread starts with the conversation it branched from." },
  { key: "browser", label: "Built-in browser", hint: "Agents may open pages in the Browser tab." },
  { key: "webTools", label: "Web tools", hint: "Claude models search and read the web with Anthropic's web tools. Other providers can fetch pages in the desktop app." },
  { key: "fileTools", label: "File tools", hint: "Agents may list, read and write files inside the working folder (desktop app, folder chosen in the Files tab)." },
];

function FeaturesSection() {
  const features = useApp((s) => s.prefs.features);
  const whileBusy = useApp((s) => s.prefs.whileBusy ?? "queue");
  const suggest = useApp((s) => s.prefs.suggestReplies !== false);
  const quickBox = useApp((s) => s.prefs.quickBox !== false);
  const quickKeys = window.desktop?.platform === "darwin" ? "⌘⌥K" : "Ctrl+Alt+K";
  return (
    <>
      <Title title="Features" sub="Switch the multi-agent behaviours on or off." />
      <Group title="Agents">
        <LinkRow label="What agents may do without asking" value="Permissions" to="permissions" />
        {FEATURE_ROWS.map((f) => (
          <Row key={f.key} label={f.label} hint={f.hint}>
            <Switch label={f.label} checked={features[f.key]} onChange={(v) => setPrefs({ features: { ...features, [f.key]: v } })} />
          </Row>
        ))}
      </Group>
      <Group title="Chat">
        <Row label="Sending while an agent works" hint="Ctrl+Enter does the other one for a single message.">
          <Select value={whileBusy} onChange={(e) => setPrefs({ whileBusy: e.target.value as "queue" | "steer" })} aria-label="Sending while an agent works" className="h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]">
            <option value="queue">Queue it for after the reply</option>
            <option value="steer">Steer the running reply</option>
          </Select>
        </Row>
        <Row label="Suggested replies" hint="After a reply, suggest what you might say next. Uses the provider's smallest model — a little of your plan or credit.">
          <Switch label="Suggested replies" checked={suggest} onChange={(v) => setPrefs({ suggestReplies: v })} />
        </Row>
        {window.desktop?.quickBox && (
          <Row label="Quick box" hint={`Press ${quickKeys} in any app to type a request to your Chief of Staff without switching to Clowder.`}>
            <Switch label="Quick box" checked={quickBox} onChange={(v) => setPrefs({ quickBox: v })} />
          </Row>
        )}
      </Group>
      <Group title="Other apps">
        <BotApiSettings Row={Row} />
        <TailscaleSettings Row={Row} />
        <OutgoingEventsSettings Row={Row} />
      </Group>
      {window.desktop?.outside && (
        <Group title="Outside agents (MCP)">
          <OutsideAgentsSettings Row={Row} />
        </Group>
      )}
    </>
  );
}

function Account() {
  const name = useApp((s) => s.prefs.displayName);
  const about = useApp((s) => s.prefs.aboutMe ?? "");
  const rules = useApp((s) => s.prefs.rulesForAll ?? "");
  const notify = useApp((s) => s.prefs.notify ?? { desktop: true, sounds: true, routines: true });
  const area = "w-full resize-y rounded-[9px] bg-field px-3 py-2 text-[12.5px] leading-5 text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20";
  return (
    <>
      <Title title="You and your agents" sub="What every agent knows about you, and rules they all follow." />
      <Group title="Profile">
        <Row label="Display name" hint="Agents use it when they talk to you.">
          <input value={name} onChange={(e) => setPrefs({ displayName: e.target.value })} className="h-8 w-[200px] rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07] focus:ring-white/20" />
        </Row>
      </Group>
      <Group title="About you">
        <div className="space-y-1.5 px-3.5 py-3">
          <p className="text-[11.5px] text-ink-tertiary">Shared with every agent in every chat. Saved as you type.</p>
          <textarea value={about} onChange={(e) => setPrefs({ aboutMe: e.target.value })} rows={4} placeholder="e.g. I'm a web developer in Bengaluru (IST). I'm job hunting for React/Python roles and studying system design." aria-label="About me" className={area} />
        </div>
      </Group>
      <Group title="Rules for every agent">
        <div className="space-y-1.5 px-3.5 py-3">
          <p className="text-[11.5px] text-ink-tertiary">Every agent follows these. An agent's own instructions win where they differ.</p>
          <textarea value={rules} onChange={(e) => setPrefs({ rulesForAll: e.target.value })} rows={4} placeholder="e.g. Keep replies short. Ask before sending anything on my behalf. Use metric units." aria-label="Rules for every agent" className={area} />
        </div>
      </Group>
      <Group title="Notifications">
        <Row label="Notify me on this computer" hint="When an agent finishes, hits a problem or needs your OK — while you're looking elsewhere.">
          <Switch label="Desktop notifications" checked={notify.desktop} onChange={(v) => setPrefs({ notify: { ...notify, desktop: v } })} />
        </Row>
        <Row label="Sounds" hint="A short chime with each one.">
          <Switch label="Notification sounds" checked={notify.sounds} onChange={(v) => setPrefs({ notify: { ...notify, sounds: v } })} />
        </Row>
        <Row label="Routine reports" hint="When an automation finishes a scheduled run.">
          <Switch label="Routine notifications" checked={notify.routines} onChange={(v) => setPrefs({ notify: { ...notify, routines: v } })} />
        </Row>
      </Group>
    </>
  );
}

const crewField = "h-8 w-[200px] rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20 disabled:opacity-50";

/** A one-line text field with a button; clears itself after it works. */
function InlineForm({
  placeholder,
  label,
  action,
  onSubmit,
  onCancel,
  disabled,
  describedBy,
}: {
  placeholder: string;
  label: string;
  action: string;
  onSubmit: (v: string) => Promise<boolean>;
  onCancel?: () => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const v = value.trim();
    if (!v || busy) return;
    setBusy(true);
    if (await onSubmit(v)) setValue("");
    setBusy(false);
  };
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        aria-describedby={describedBy}
        disabled={disabled || busy}
        className={crewField}
      />
      <button type="submit" disabled={disabled || busy || !value.trim()} className={`${pillBtn} disabled:opacity-50`}>
        {action}
      </button>
      {onCancel && (
        <button type="button" disabled={busy} onClick={onCancel} className={`${ghostBtn} disabled:opacity-50`}>
          Cancel
        </button>
      )}
    </form>
  );
}

/** A small button that stays disabled while its call runs, so a double-click can't send twice. */
function BusyButton({ label, run, children }: { label: string; run: () => Promise<unknown> | void; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={`${ghostBtn} disabled:opacity-50`}
      aria-label={label}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await run();
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
    </button>
  );
}

const RULE_SELECT = "h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07] disabled:opacity-60";

/** What the captain lets crewmates do. The captain changes them (saved on change); crewmates read them. */
function CrewRulesGroup({ crew, captain }: { crew: CrewInfo; captain: boolean }) {
  const rules = effectiveRules(crew.rules);
  const pick = (key: "share_agents" | "edit_agents" | "publish_library") => {
    const { label } = CREW_RULE_LABELS[key];
    const options: [string, string][] = CREW_RULE_LABELS[key].options ?? [];
    return (
      <Row label={label}>
        {captain ? (
          <Select value={rules[key]} onChange={(e) => void setCrewRules({ [key]: e.target.value } as Partial<CrewRulesT>)} aria-label={label} className={RULE_SELECT}>
            {options.map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </Select>
        ) : (
          <span className="text-[12.5px] text-ink-secondary">{options.find(([v]) => v === rules[key])?.[1]}</span>
        )}
      </Row>
    );
  };
  return (
    <Group title="Crew rules">
      {!captain && <Row label="Set by the captain" hint="Only the captain can change these." />}
      {pick("share_agents")}
      {pick("edit_agents")}
      {pick("publish_library")}
      <Row label={CREW_RULE_LABELS.share_outside.label}>
        {captain ? (
          <Switch label={CREW_RULE_LABELS.share_outside.label} checked={rules.share_outside} onChange={(v) => void setCrewRules({ share_outside: v })} />
        ) : (
          <span className="text-[12.5px] text-ink-secondary">{rules.share_outside ? "On" : "Off"}</span>
        )}
      </Row>
    </Group>
  );
}

const cleanCreditsError = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't load the crew's credits.";
const dollars = (cents: number) => `$${(Math.max(0, Number.isFinite(cents) ? cents : 0) / 100).toFixed(2)}`;
const niceDate = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null;
};

/** Opens the browser for a payment step, then waits for it to land. A failure is toasted in plain words. */
async function handOff(open: () => Promise<void> | undefined): Promise<void> {
  try {
    if (!window.desktop?.billing) throw new Error("Payments work in the desktop app.");
    await open();
    beginPayment();
  } catch (e) {
    toast(cleanCreditsError(e));
  }
}

/** The "Finish paying" row; scrolls itself into view, since the buy buttons can be far down the page. */
function WaitingNotice({ cancel, kind }: { cancel: () => void; kind: "payment" | "seats" }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <section ref={ref} className="pay-wait mb-5" role="status">
      <div className="overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.05]">
        <Row
          label={kind === "seats" ? "Updating seats…" : "Finish paying in your browser…"}
          hint={kind === "seats" ? "This page updates by itself when the change goes through." : "This page updates by itself when the payment goes through."}
        >
          <button type="button" className={ghostBtn} onClick={cancel}>
            Cancel
          </button>
        </Row>
      </div>
    </section>
  );
}

/** The $10 / $25 buttons. */
function PackButtons({ item }: { item: "crew_credits" | "my_credits" }) {
  return (
    <div className="flex items-center gap-2">
      {CREDIT_PACKS.map((pack) => (
        <BusyButton key={pack} label={`Buy $${pack} of credits`} run={() => handOff(() => window.desktop?.billing?.checkout({ item, pack }))}>
          <span className="text-ink">Buy ${pack}</span>
        </BusyButton>
      ))}
    </div>
  );
}

/** A small seat counter; the minimum is the crew's current size (or 2). */
function SeatStepper({ value, min, onChange }: { value: number; min: number; onChange: (n: number) => void }) {
  const btn = "grid size-8 place-items-center rounded-full text-[15px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Seats">
      <button type="button" className={btn} aria-label="Fewer seats" disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        −
      </button>
      <span className="w-8 text-center text-[13px] tabular-nums text-ink" aria-live="polite">
        {value}
      </span>
      <button type="button" className={btn} aria-label="More seats" disabled={value >= MAX_SEATS} onClick={() => onChange(Math.min(MAX_SEATS, value + 1))}>
        +
      </button>
    </div>
  );
}
const MAX_SEATS = 50;

/** The crew's Clowder credits: what is left, who spent what this month (captain), and where the captain buys more. */
function CrewCreditsGroup({ captain }: { captain: boolean }) {
  const { status, error, loading, reload } = useCredits();
  return (
    <Group title="Credits">
      {error ? (
        <Row label={error}>
          <button type="button" className={ghostBtn} disabled={loading} onClick={reload}>
            Try again
          </button>
        </Row>
      ) : !status ? (
        <Row label="Loading…" />
      ) : (
        <>
          <Row label={`${dollars(status.remainingCents ?? 0)} left of your crew's credits`} hint={(status.remainingCents ?? 0) <= 0 ? "Your crew is out of Clowder credits." : undefined} />
          {captain &&
            status.members?.map((m) => (
              <Row key={m.userId} label={m.name} hint="Spent this month">
                <span className="text-[12.5px] text-ink-secondary">{dollars(m.spentCents)}</span>
              </Row>
            ))}
        </>
      )}
      {captain && (
        <Row label="Buy crew credits" hint="Added to the crew's balance for everyone to use.">
          <PackButtons item="crew_credits" />
        </Row>
      )}
    </Group>
  );
}

/** Credits the person bought for themselves: for anyone signed in, crew or not. */
function OwnCreditsGroup() {
  const { status, error, loading, reload } = useCredits();
  const own = status?.own;
  // a refusal that only says there are no credits (free or lapsed crew, nothing bought) is the empty state
  const empty = isNoCredits(error);
  return (
    <Group title="Your own credits">
      {error && !empty ? (
        <Row label={error}>
          <button type="button" className={ghostBtn} disabled={loading} onClick={reload}>
            Try again
          </button>
        </Row>
      ) : !status && !empty ? (
        <Row label="Loading…" />
      ) : own ? (
        <>
          <Row label={`${dollars(own.remainingCents)} left`} hint={own.remainingCents <= 0 ? "You're out of your own credits." : "Only you can use these."} />
          <Row label="Spent this month">
            <span className="text-[12.5px] text-ink-secondary">{dollars(own.spentCents)}</span>
          </Row>
        </>
      ) : (
        <Row label="No credits yet" hint="Buy Clowder credits to use them." />
      )}
      <Row label="Buy credits" hint="For you alone.">
        <PackButtons item="my_credits" />
      </Row>
    </Group>
  );
}

/** Change the seat count of a paid crew: counter plus Save. */
function SeatsRow({ crew }: { crew: CrewInfo }) {
  const min = Math.max(2, crew.members.length);
  const [n, setN] = useState(Math.max(min, crew.seats));
  useEffect(() => setN((cur) => Math.max(min, cur)), [min]);
  const save = async () => {
    try {
      if (!window.desktop?.billing) throw new Error("Payments work in the desktop app.");
      await window.desktop.billing.seats(n);
      toast("Updating seats…");
      beginPayment("seats");
    } catch (e) {
      toast(cleanCreditsError(e));
    }
    await refreshCrewPlan();
  };
  return (
    <Row label="Change seats" hint={`${n === crew.seats ? "Current" : "New"} price: $${crewPrice(n)} a month`}>
      <div className="flex items-center gap-2">
        <SeatStepper value={n} min={min} onChange={setN} />
        {n !== crew.seats && (
          <BusyButton label="Save seats" run={save}>
            <span className="text-ink">Save</span>
          </BusyButton>
        )}
      </div>
    </Row>
  );
}

/** What the captain of a free crew sees: pick seats, see the price, go to the browser. */
function UpgradeRow({ crew }: { crew: CrewInfo }) {
  const min = Math.max(2, crew.members.length);
  const [n, setN] = useState(min);
  useEffect(() => setN((cur) => Math.max(min, cur)), [min]);
  const price = n === 2 ? `$${crewPrice(2)} a month for 2, with $${CREW_MONTHLY_CREDITS} of credits each month` : `$${crewPrice(n)} a month`;
  return (
    <Row label="Upgrade to the Crew plan" hint={price}>
      <div className="flex items-center gap-2">
        <SeatStepper value={n} min={min} onChange={setN} />
        <BusyButton label="Upgrade to the Crew plan" run={() => handOff(() => window.desktop?.billing?.checkout({ item: "crew_plan", seats: n }))}>
          <span className="text-ink">Upgrade</span>
        </BusyButton>
      </div>
    </Row>
  );
}

function CrewSection({ plan }: { plan: CrewPlan }) {
  const crew = plan.crew;
  const [renaming, setRenaming] = useState(false);
  const [viewingActivity, setViewingActivity] = useState(false);
  // On Back from the activity panel, focus returns to the row that opened it.
  const activityRow = useRef<HTMLButtonElement>(null);
  const backFromActivity = useRef(false);
  useEffect(() => {
    if (viewingActivity || !backFromActivity.current) return;
    backFromActivity.current = false;
    activityRow.current?.focus();
  }, [viewingActivity]);
  if (!crew) {
    return (
      <Group title="Crew plan">
        <Row
          label="Share without limits"
          hint={`$${CREW_BASE_PRICE} a month for 2 people, plus $${CREW_EXTRA_PRICE} for each extra crewmate. Crewmates share agents with each other without limits.`}
        />
        <div className="px-3.5 py-3">
          <InlineForm placeholder="Crew name" label="Crew name" action="Create a crew" onSubmit={createCrew} />
        </div>
      </Group>
    );
  }
  const captain = crew.role === "owner";
  const paid = crew.seats >= 2;
  const captainMember = crew.members.find((m) => m.role === "owner");
  const who = (m: { name: string | null; email: string }) => (m.name ? `${m.name} (${m.email})` : m.email);
  const full = crew.members.length + crew.invites.length >= crew.seats;
  // a bought plan with a subscription still running; a comped crew has no billing to manage
  const live = !crew.comped && !!crew.billing && crew.billing.status !== "canceled";
  const periodEnd = niceDate(crew.billing?.currentPeriodEnd);
  const ending = !!crew.billing && (crew.billing.cancelAtPeriodEnd || crew.billing.status === "past_due");
  const renewal = {
    label: periodEnd ? `${ending ? "Ends" : "Renews"} on ${periodEnd}` : ending ? "Ending soon" : "Renews every month",
    hint: crew.billing?.status === "past_due" ? "The last payment didn't go through. Update your card in Manage billing." : crew.billing?.cancelAtPeriodEnd ? "The plan won't renew. Your crew keeps it until then." : undefined,
  };
  const sure = (ask: ConfirmOptions, run: () => Promise<boolean>) => async () => {
    if (await confirmDialog({ danger: true, ...ask })) void run();
  };
  const confirmed = (ask: ConfirmOptions, run: () => Promise<unknown>) => async () => {
    if (await confirmDialog({ danger: true, ...ask })) await run();
  };

  const removeButton = (m: CrewMember) => (
    <BusyButton label={`Remove ${m.email}`} run={confirmed({ title: `Remove ${m.name || m.email} from the crew?`, body: "They lose access to the crew's shared agents, library and credits.", confirmLabel: "Remove" }, () => removeCrewmate(m.userId))}>
      Remove
    </BusyButton>
  );

  if (captain && !paid) {
    return (
      <Group title={crew.name}>
        <UpgradeRow crew={crew} />
        <Row label="Delete crew" hint="Everyone in it goes back to the Free plan.">
          <button type="button" className={ghostBtn} onClick={sure({ title: `Delete the crew "${crew.name}"?`, body: "Everyone in it goes back to the Free plan.", confirmLabel: "Delete crew" }, deleteCrew)}>
            Delete crew
          </button>
        </Row>
        {crew.members.filter((m) => m.role !== "owner").map((m) => (
          <Row key={m.userId} label={who(m)} hint="Crewmate">
            {removeButton(m)}
          </Row>
        ))}
      </Group>
    );
  }

  if (captain && paid && viewingActivity) return (
      <CrewActivity
        members={crew.members}
        onBack={() => {
          backFromActivity.current = true;
          setViewingActivity(false);
        }}
      />
    );

  return (
    <>
      <Group title={crew.name}>
        {captain ? (
          <Row label={`Crew plan · ${crew.members.length} of ${crew.seats} seats · $${crewPrice(crew.seats)} a month`}>
            <div className="flex items-center gap-2">
              {renaming ? (
                <InlineForm
                  placeholder="New name"
                  label="New crew name"
                  action="Rename"
                  onSubmit={async (v) => {
                    const ok = await renameCrew(v);
                    if (ok) setRenaming(false);
                    return ok;
                  }}
                  onCancel={() => setRenaming(false)}
                />
              ) : (
                <button type="button" className={ghostBtn} onClick={() => setRenaming(true)}>
                  Rename
                </button>
              )}
            </div>
          </Row>
        ) : (
          <Row label="Captain" hint="Crewmates share agents with each other without limits.">
            <span className="text-[12.5px] text-ink-secondary">{captainMember ? who(captainMember) : ""}</span>
          </Row>
        )}
        {captain && live && (
          <>
            <Row label={renewal.label} hint={renewal.hint} />
            <SeatsRow crew={crew} />
            <Row label="Manage billing" hint="Update your card, see invoices or cancel, in your browser.">
              <BusyButton label="Manage billing" run={() => handOff(() => window.desktop?.billing?.portal())}>
                <span className="text-ink">Manage billing</span>
              </BusyButton>
            </Row>
          </>
        )}
        {crew.members.filter((m) => captain || m.role !== "owner").map((m) => (
          <Row key={m.userId} label={who(m)} hint={m.role === "owner" ? "Captain" : "Crewmate"}>
            {captain && m.role !== "owner" && removeButton(m)}
          </Row>
        ))}
      </Group>
      {captain && (
        <Group title="Invites">
          {crew.invites.map((i) => (
            <Row key={i.id} label={i.email} hint="Waiting for them to accept">
              <BusyButton label={`Revoke ${i.email}`} run={() => revokeCrewInvite(i.id)}>
                Revoke
              </BusyButton>
            </Row>
          ))}
          <div className="space-y-1.5 px-3.5 py-3">
            <InlineForm
              placeholder="crewmate@example.com"
              label="Crewmate's email"
              action="Invite"
              onSubmit={inviteCrewmate}
              disabled={full}
              describedBy={full ? "crew-seats-full" : undefined}
            />
            {full && (
              <p id="crew-seats-full" className="text-[11.5px] text-ink-tertiary">
                All {crew.seats} seats are taken. Remove a crewmate or revoke an invite to free one.
              </p>
            )}
          </div>
        </Group>
      )}
      {paid && creditsAvailable(plan) && <CrewCreditsGroup captain={captain} />}
      {paid && <CrewRulesGroup crew={crew} captain={captain} />}
      {paid && (
        <Group title="Crew activity">
          {captain ? (
            <LinkButtonRow ref={activityRow} label="Activity log" value="Who joined, shared, published or changed things" onClick={() => setViewingActivity(true)} />
          ) : (
            <Row label="Your captain can see crew activity: who joined, which agents were shared and with whom (including outside the crew), and changes to crew agents, the library and rules. Nothing on your computer is included." />
          )}
        </Group>
      )}
      <Group title="Crew">
        <Row label={captain ? "Delete crew" : "Leave crew"} hint={captain ? "Everyone in it goes back to the Free plan." : undefined}>
          <button
            type="button"
            className={ghostBtn}
            onClick={captain ? sure({ title: `Delete the crew "${crew.name}"?`, body: "Everyone in it goes back to the Free plan.", confirmLabel: "Delete crew" }, deleteCrew) : sure({ title: `Leave the crew "${crew.name}"?`, body: "You lose access to the crew's shared agents, library and credits.", confirmLabel: "Leave crew" }, leaveCrew)}
          >
            {captain ? "Delete crew" : "Leave crew"}
          </button>
        </Row>
      </Group>
    </>
  );
}

function Billing() {
  const plan = useCrewPlan();
  const crewPlan = plan?.plan === "crew";
  return (
    <>
      <Title title="Plan & billing" sub={crewPlan ? "Crew plan" : plan ? "Free" : "Free · local"} />
      <PaymentWaitingRow>
        {(cancel, kind) => (
          <WaitingNotice cancel={cancel} kind={kind} />
        )}
      </PaymentWaitingRow>
      <Group title="Plan">
        <Row label={crewPlan ? "Crew plan" : "Free"} hint="Unlimited agents and threads. You pay providers directly through your own API keys.">
          <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[11.5px] text-ink-secondary">Current</span>
        </Row>
        {plan && (
          <Row
            label={crewPlan ? "Free shares left this month (to people outside your crew)" : "Free shares left this month"}
            hint={
              crewPlan
                ? "Sharing with crewmates never uses one. Receiving is always free."
                : "Sending an agent to someone outside your crew uses one. Receiving is always free."
            }
          >
            <span className="text-[12.5px] text-ink-secondary">
              {plan.sharesLeft} of {plan.sharesPerMonth || FREE_SHARES}
            </span>
          </Row>
        )}
      </Group>
      {plan && <CrewSection plan={plan} />}
      {plan && <OwnCreditsGroup />}
      <Group title="Extras">
        <LinkRow label="Cloud desktop" value="Free · runs on your own server" to="devices" />
        <Row label="Phone pairing" hint="Chatting with your agents from your phone isn't part of this build yet.">
          <span className="text-[12px] text-ink-tertiary">Not available</span>
        </Row>
      </Group>
    </>
  );
}

function Updates() {
  const state = useUpdates();
  const [busy, setBusy] = useState(false);
  const api = updatesApi();
  const status =
    !state.enabled
      ? state.reason ?? "Updates are available in the installed desktop app."
      : state.phase === "checking"
        ? "Checking for updates…"
        : state.phase === "available"
          ? `Clowder ${state.version} is available.`
          : state.phase === "downloading"
            ? `Downloading ${state.version} · ${Math.round(state.percent ?? 0)}%`
            : state.phase === "ready"
              ? `Clowder ${state.version} is downloaded and ready to install.`
              : state.phase === "error"
                ? `Couldn't check for updates: ${state.error}`
                : "You're on the latest version.";

  return (
    <>
      <Title title="Updates" sub="Clowder checks for new versions when it starts and every few hours, and asks before installing." />
      <Group title="This copy">
        <Row label={`Clowder ${state.current}`} hint={status}>
          {state.phase === "ready" ? (
            <button type="button" className={pillBtn} onClick={() => void api?.install()}>
              Restart to update
            </button>
          ) : state.phase === "available" ? (
            <button type="button" className={pillBtn} onClick={() => void api?.download()}>
              Update now
            </button>
          ) : (
            <button
              type="button"
              className={`${pillBtn} disabled:opacity-40`}
              disabled={!state.enabled || busy || state.phase === "checking" || state.phase === "downloading"}
              onClick={async () => {
                setBusy(true);
                const next = await api?.check();
                setBusy(false);
                if (next?.phase === "none") toast("You're on the latest version");
              }}
            >
              {busy || state.phase === "checking" ? "Checking…" : "Check for updates"}
            </button>
          )}
        </Row>
        {state.checkedAt && (
          <Row label="Last checked" hint="Updates download in the app and install when you restart it.">
            <span className="text-[12px] text-ink-tertiary">{new Date(state.checkedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
          </Row>
        )}
      </Group>
    </>
  );
}

/** Sidebar tint, picture and the Chief of Staff toggle (Appearance → Sidebar). */
function SidebarLookRows() {
  const prefs = useApp((s) => s.prefs);
  const chief = useApp((s) => s.bots.find((b) => b.chief));
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <>
        <Row label="Sidebar color" hint="Tints the top of the sidebar.">
          <div className="flex items-center gap-1.5">
            <button type="button" aria-label="No tint" onClick={() => setPrefs({ sidebarColor: null })} className={`grid size-6 place-items-center rounded-full border border-white/25 text-ink-tertiary ${!prefs.sidebarColor ? "ring-2 ring-white/70 ring-offset-2 ring-offset-panel" : ""}`}>
              <span className="block h-px w-3 rotate-45 bg-current" />
            </button>
            {SIDEBAR_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Tint ${c}`} onClick={() => setPrefs({ sidebarColor: c })} style={{ background: c }} className={`size-6 rounded-full transition ${prefs.sidebarColor === c ? "ring-2 ring-white/80 ring-offset-2 ring-offset-panel" : "hover:scale-110"}`} />
            ))}
          </div>
        </Row>
        <Row label="Sidebar picture" hint="An image faded into the top of the sidebar.">
          <div className="flex gap-1.5">
            {prefs.sidebarImage && <button type="button" onClick={() => setPrefs({ sidebarImage: null })} className={ghostBtn}>Remove</button>}
            <button type="button" onClick={() => fileRef.current?.click()} className={pillBtn}>Use an image</button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                // let the same file be picked again later (the input only reports a change)
                e.target.value = "";
                if (!file) return;
                void sidebarPicture(file)
                  .then((url) => {
                    setPrefs({ sidebarImage: url });
                    toast("Sidebar picture set");
                  })
                  .catch(() => toast("That file couldn't be used as a picture. Try a PNG or JPG."));
              }}
            />
          </div>
        </Row>
        <Row label={`Show ${chief?.name ?? "the Chief of Staff"} in the sidebar`} hint="Your helper. Hidden, it keeps working and search still finds it.">
          <Switch label="Show Chief of Staff" checked={prefs.showChief} onChange={(v) => setPrefs({ showChief: v })} />
        </Row>
    </>
  );
}

function Appearance() {
  const prefs = useApp((s) => s.prefs);
  const chat = { toolCalls: true, width: "standard" as const, font: "default" as const, ...prefs.chat };
  const sidebar = { threads: true, tools: "rows" as const, ...prefs.sidebar };
  return (
    <>
      <Title title="Appearance" sub="How Clowder looks on this computer." />
      <ThemesGroups Group={Group} Row={Row} />
      <Group title="Theme">
        <Row label="Mode" hint="System follows your computer's light or dark setting.">
          <div className="flex gap-1 rounded-[9px] bg-sunken p-1">
            {(["dark", "light", "system"] as Theme[]).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={prefs.theme === t}
                onClick={() => setPrefs({ theme: t })}
                className={`h-7 rounded-[6px] px-3 text-[12px] capitalize transition ${prefs.theme === t ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink"}`}
              >
                {t}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Accent color" hint="Buttons, rings and active states.">
          <div className="flex gap-1.5">
            {ACCENTS.map((c) => (
              <button key={c} type="button" aria-label={`Accent ${c}`} onClick={() => setPrefs({ accent: c })} style={{ background: c }} className={`size-6 rounded-full transition ${prefs.accent === c ? "ring-2 ring-white/80 ring-offset-2 ring-offset-panel" : "hover:scale-110"}`} />
            ))}
          </div>
        </Row>
        <Row label="Reduce motion" hint="Turns off animations and transitions.">
          <Switch label="Reduce motion" checked={prefs.reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} />
        </Row>
        <Row label="Clowder cursor" hint="Our own pointer inside the app. Turn off to keep your system's, for example a large one.">
          <Switch label="Clowder cursor" checked={prefs.cursor !== false} onChange={(v) => setPrefs({ cursor: v })} />
        </Row>
      </Group>
      <Group title="Chat">
        <Row label="Show tool steps" hint="The searches, files and clicks behind each reply. Failures always show.">
          <Switch label="Show tool steps" checked={chat.toolCalls} onChange={(v) => setPrefs({ chat: { ...chat, toolCalls: v } })} />
        </Row>
        <Row label="Chat width" hint="How wide messages can grow on this computer.">
          <Select value={chat.width} onChange={(e) => setPrefs({ chat: { ...chat, width: e.target.value as typeof chat.width } })} aria-label="Chat width" className={selectCls}>
            <option value="standard">Standard</option>
            <option value="wide">Wide</option>
            <option value="full">Full width</option>
          </Select>
        </Row>
        <Row label="Interface font" hint="The font for the whole app on this computer.">
          <Select value={chat.font} onChange={(e) => setPrefs({ chat: { ...chat, font: e.target.value as typeof chat.font } })} aria-label="Interface font" className={selectCls}>
            <option value="default">Default</option>
            <option value="system">System</option>
            <option value="serif">Serif</option>
            <option value="mono">Monospace</option>
          </Select>
        </Row>
      </Group>
      <Group title="Sidebar">
        <SidebarLookRows />
        <Row label="Thread lists" hint="The selected agent's threads under the agents. Hiding them keeps every thread.">
          <Switch label="Thread lists" checked={sidebar.threads} onChange={(v) => setPrefs({ sidebar: { ...sidebar, threads: v } })} />
        </Row>
        <Row label="Shortcuts" hint="Automations and Tasks as labelled rows, or as icons only.">
          <Select value={sidebar.tools} onChange={(e) => setPrefs({ sidebar: { ...sidebar, tools: e.target.value as typeof sidebar.tools } })} aria-label="Shortcuts" className={selectCls}>
            <option value="rows">Rows</option>
            <option value="icons">Icons</option>
          </Select>
        </Row>
      </Group>
      <PinnedPagesGroup Group={Group} Row={Row} />
    </>
  );
}

/* ---------------------------------------------------------------- helpers */

const pillBtn = "h-8 rounded-full bg-white/[0.08] px-3.5 text-[12.5px] font-medium text-ink transition hover:bg-white/[0.12]";
const ghostBtn = "h-8 rounded-full px-3 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink";

function Title({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-5 pr-8">
      <h2 className="text-[22px] font-semibold tracking-[-0.035em] text-ink">{title}</h2>
      {sub && <p className="mt-0.5 text-[12.5px] text-ink-tertiary">{sub}</p>}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h3 className="mb-2 text-[13px] font-medium text-ink">{title}</h3>
      <div className="divide-y divide-white/[0.06] overflow-hidden rounded-[15px] bg-card ring-1 ring-white/[0.08]">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-3">
      <div className="min-w-0">
        <p className="text-[13px] text-ink">{label}</p>
        {hint && <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">{hint}</p>}
      </div>
      {children != null && children !== false && <div className="shrink-0">{children}</div>}
    </div>
  );
}

function LinkRow({ label, value, to }: { label: string; value: string; to?: string }) {
  return (
    <button type="button" disabled={!to} onClick={() => to && setUi({ settingsSection: to })} className="flex w-full items-center justify-between px-3.5 py-3 text-left transition enabled:hover:bg-white/[0.03]">
      <span className="text-[13px] text-ink">{label}</span>
      <span className="flex items-center gap-1 text-[12.5px] text-ink-tertiary">
        {value} {to && <ChevronRight size={13} />}
      </span>
    </button>
  );
}

function LinkButtonRow({ label, value, onClick, ref }: { label: string; value: string; onClick: () => void; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" onClick={onClick} className="flex w-full items-center justify-between gap-4 px-3.5 py-3 text-left transition hover:bg-white/[0.03]">
      <span className="text-[13px] text-ink">{label}</span>
      <span className="flex items-center gap-1 text-[12.5px] text-ink-tertiary">
        {value} <ChevronRight size={13} />
      </span>
    </button>
  );
}

/** Keeps its own draft so saving one field never remounts or resets the other. */
function PriceInput({ label, value, onCommit }: { label: string; value?: number; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(value === undefined ? "" : String(value));
  }, [value, focused]);
  return (
    <label className="flex items-center gap-1 text-[11px] text-ink-tertiary">
      {label}
      <input
        value={draft}
        inputMode="decimal"
        onFocus={() => setFocused(true)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setFocused(false);
          if (draft.trim() !== (value === undefined ? "" : String(value))) onCommit(draft);
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        placeholder="?"
        className="h-7 w-[64px] rounded-[7px] bg-field px-2 text-right text-[12px] text-ink outline-none ring-1 ring-white/[0.07]"
      />
    </label>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="bg-card px-3.5 py-3">
      <p className="text-[11px] text-ink-tertiary">{label}</p>
      <p className="text-[18px] font-semibold tabular-nums text-ink">{value}</p>
      <p className="text-[11px] text-ink-tertiary">{sub}</p>
    </div>
  );
}

const selectCls = "h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25";
const smallBtn = "h-8 shrink-0 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

const PLACE_LABEL: Record<string, string> = { auto: "Auto", cloud: "Cloud computer", private: "Private desktop", remote: "My computer", pc: "This PC", browser: "Browser only", off: "Off" };

/** Settings → Desktops & browser: the agents' browser, the desktops they can use, and who works where. */
function DesktopsSection() {
  const features = useApp((s) => s.prefs.features);
  const bots = useApp((s) => s.bots);
  const orgo = useOrgo();
  const api = window.desktop?.browser;
  const [proxy, setProxy] = useState("");
  const [savedProxy, setSavedProxy] = useState("");
  const [proxyError, setProxyError] = useState<string | null>(null);
  useEffect(() => {
    void api
      ?.getProxy?.()
      .then((p) => {
        setProxy(p);
        setSavedProxy(p);
      })
      .catch(() => undefined);
  }, [api]);
  const computers = orgo?.computers ?? [];
  return (
    <>
      <Title title="Desktops & browser" sub="Where your agents open websites and work on computers." />
      <Group title="Browser">
        <Row label="Built-in browser" hint="Agents may open pages in the Browser tab.">
          <Switch label="Built-in browser" checked={features.browser} onChange={(v) => setPrefs({ features: { ...features, browser: v } })} />
        </Row>
        <Row label="SOCKS5 proxy" hint="Sends the agents' browser through a proxy, like socks5://127.0.0.1:1080. Local and private addresses never use it. Empty means off.">
          {api?.setProxy ? (
            <div className="flex gap-1.5">
              <input
                value={proxy}
                onChange={(e) => setProxy(e.target.value)}
                placeholder="socks5://127.0.0.1:1080"
                aria-label="SOCKS5 proxy"
                className="h-8 w-[220px] min-w-0 rounded-[8px] bg-field px-2.5 font-mono text-[12px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25"
              />
              <button
                type="button"
                className={smallBtn}
                disabled={proxy.trim() === savedProxy}
                onClick={() => {
                  setProxyError(null);
                  void api
                    .setProxy!(proxy.trim())
                    .then((p) => {
                      setProxy(p);
                      setSavedProxy(p);
                      toast(p ? "Proxy on for the agents' browser" : "Proxy off");
                    })
                    .catch((e: unknown) => setProxyError(errText(e)));
                }}
              >
                Save
              </button>
            </div>
          ) : (
            <span className="text-[11.5px] text-ink-tertiary">Desktop app only</span>
          )}
        </Row>
        {proxyError && (
          <p role="alert" className="px-3.5 pb-3 text-[11.5px] text-danger">
            {proxyError}
          </p>
        )}
      </Group>
      <BrowserProfilesGroup Group={Group} Row={Row} />
      <Group title="Desktops">
        <Row
          label="Cloud computers"
          hint={orgo?.connected ? `Orgo · ${computers.length} computer${computers.length === 1 ? "" : "s"}` : "Linux desktops in the cloud on your own Orgo account, so nothing runs on this computer."}
        >
          <button type="button" className={smallBtn} onClick={() => openSheet("settings", { section: "devices" })}>
            {orgo?.connected ? "Manage" : "Set up"}
          </button>
        </Row>
        <div>
          <p className="px-3.5 pt-3 text-[12.5px] text-ink">Private desktop on this computer</p>
          <PrivateDesktopPanel />
        </div>
        <Row label="Your own servers" hint="A cloud desktop you run yourself, sharing this workspace through your database.">
          <button type="button" className={smallBtn} onClick={() => openSheet("settings", { section: "devices" })}>
            Manage
          </button>
        </Row>
      </Group>
      <Group title="Where each agent works">
        <div className="divide-y divide-white/[0.05]">
          {bots
            .filter((b) => !b.hidden)
            .map((b) => (
              <div key={b.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12.5px]">
                <span className="truncate text-ink">{b.name}</span>
                <span className="shrink-0 text-ink-tertiary">
                  {PLACE_LABEL[b.workplace] ?? b.workplace}
                  {b.workplace === "cloud" ? ` · ${computers.find((c) => c.id === b.cloudComputerId)?.name ?? "no computer picked"}` : ""}
                  {b.workplace === "remote" ? ` · ${b.remoteComputer ? `${b.remoteComputer.name} as ${b.remoteComputer.user}` : "no computer picked"}` : ""}
                </span>
              </div>
            ))}
        </div>
      </Group>
    </>
  );
}

/** Settings → Storage: what Clowder keeps on this computer, and what can be cleared. */
function StorageSection() {
  const api = window.desktop?.storage;
  const [items, setItems] = useState<{ id: string; label: string; bytes: number }[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => {
    void api
      ?.info()
      .then(setItems)
      .catch(() => setItems([]));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [api]);
  const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(0, Math.round(b / 1024))} KB` : b < 1024 ** 3 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${(b / 1024 ** 3).toFixed(2)} GB`);
  const clear = async (kind: "runs" | "browser-cache" | "browser-signout", ask?: ConfirmOptions) => {
    if (!api || (ask && !(await confirmDialog(ask)))) return;
    setBusy(kind);
    void api
      .clear(kind)
      .then((msg) => {
        toast(msg);
        load();
      })
      .catch((e: unknown) => toast(errText(e)))
      .finally(() => setBusy(null));
  };
  return (
    <>
      <Title title="Storage" sub="What Clowder keeps on this computer, and what you can clear." />
      {!api ? (
        <p className="text-[12px] text-ink-tertiary">Storage details are in the desktop app.</p>
      ) : (
        <>
          <Group title="On this computer">
            <div className="divide-y divide-white/[0.05]">
              {(items ?? []).map((i) => (
                <div key={i.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12.5px]">
                  <span className="text-ink-secondary">{i.label}</span>
                  <span className="shrink-0 tabular-nums text-ink-tertiary">{size(i.bytes)}</span>
                </div>
              ))}
              {!items && <p className="px-3.5 py-2.5 text-[12px] text-ink-tertiary">Measuring…</p>}
            </div>
          </Group>
          <Group title="Clean up">
            <Row label="Run history" hint="Finished agent runs kept so a reload can show them. Threads and messages stay.">
              <button type="button" className={smallBtn} disabled={!!busy} onClick={() => clear("runs")}>
                Clear
              </button>
            </Row>
            <Row label="Browser cache" hint="Pages the agents' browser saved to load faster. Logins stay.">
              <button type="button" className={smallBtn} disabled={!!busy} onClick={() => clear("browser-cache")}>
                Clear
              </button>
            </Row>
            <Row label="Sign agents out of websites" hint="Removes cookies and site data from the agents' browser. They'll need to log in again.">
              <button
                type="button"
                className={smallBtn}
                disabled={!!busy}
                onClick={() => void clear("browser-signout", { title: "Sign your agents out of every website?", body: "They'll need to log in again.", confirmLabel: "Sign out", danger: true })}
              >
                Sign out
              </button>
            </Row>
          </Group>
          <p className="text-[11.5px] leading-4 text-ink-tertiary">Your threads, agent memory and the audit log are never cleared from here.</p>
        </>
      )}
    </>
  );
}

/** Voice settings, with whether cloud recognition can be chosen (a Groq account connected and on). */
function VoiceSettings() {
  const cloudReady = useApp((s) => !!groqReady(s.connections));
  const judgeLabel = useApp((s) => judgeModelLabel(pickJudge(s.connections)));
  return <VoiceSection cloudReady={cloudReady} judgeLabel={judgeLabel} />;
}
