import { useSyncExternalStore } from "react";
import { seedApps, seedAutomations, seedBots, seedSkills, seedThreads } from "../data";
import { DEMO_MODEL } from "../lib/providers";
import { nextRunAfter } from "../lib/schedule";
import { SYNCED_SETTINGS, usageId, type RemoteChange } from "../host/protocol";
import type {
  AppIntegration,
  Automation,
  Goal,
  Notice,
  ProfileChange,
  ProviderKind,
  RepeatSuggestion,
  Task,
  AvatarState,
  Bot,
  McpServer,
  Message,
  Prefs,
  ProviderConnection,
  Skill,
  Thread,
  TeachingWorkflow,
  UsageRecord,
} from "../types";

export type SheetId =
  | "providers"
  | "settings"
  | "apps"
  | "automations"
  | "meetings"
  | "skills"
  | "team"
  | "published"
  | "announcements"
  | "help"
  | "agent"
  | "share"
  | "tasks"
  | "page"
  | "library";

export type RightTab = "screen" | "browser" | "data" | "files";

export interface UiState {
  sheet: SheetId | null;
  settingsSection: string;
  /** which agent the editor (or the Share sheet) is open for; null = creating a new one */
  editingBotId: string | null;
  /** the pinned page shown in its sheet */
  pinnedPageId?: string | null;
  right: "computer" | "inbox" | null;
  rightTab: RightTab;
  pickerOpen: boolean;
  navOpen: boolean;
  profileOpen: boolean;
  toast: { id: number; text: string } | null;
  query: string;
  sidebarOpen: boolean;
  /** find in conversation: the text being searched, or null when the bar is closed */
  find: string | null;
  /** the welcome flow is open */
  welcome?: boolean;
  /** open the AI providers window straight at this provider's connect form */
  providerPreset?: ProviderKind | null;
  /** opens the automation editor prefilled (from a repeated request) */
  automationDraft?: { botId: string; name: string; prompt: string; /** plain words to read the schedule from */ text?: string } | null;
  /** the canvas window: an .excalidraw file in the agent's working folder, or a Mermaid diagram to turn into one */
  canvas?: CanvasTarget | null;
}

export interface CanvasTarget {
  botId: string;
  /** an existing canvas file, relative to the working folder */
  path?: string;
  /** Mermaid source to start a new canvas from */
  mermaid?: string;
  /** a fresh window each time one is opened */
  key: number;
}

export interface AppState {
  bots: Bot[];
  threads: Record<string, Thread>;
  activeBotId: string;
  activeThreadByBot: Record<string, string>;
  /** the thread tabs open in the header, per agent */
  openTabsByBot: Record<string, string[]>;
  connections: ProviderConnection[];
  usage: UsageRecord[];
  prefs: Prefs;
  automations: Automation[];
  tasks: Task[];
  goals: Goal[];
  /** the notifications feed (the bell), newest last, at most 500 */
  notices: Notice[];
  /** recent profile changes per agent, for undo */
  botHistory: Record<string, ProfileChange[]>;
  learnSuggestions: RepeatSuggestion[];
  apps: AppIntegration[];
  mcpServers: McpServer[];
  skills: Skill[];
  /** Local teaching draft; deliberately absent from synced settings and agent shares. */
  teaching?: TeachingWorkflow;
  answers: Record<string, string>;
  dismissed: string[];
  /** threads the user has looked at since their last reply landed */
  seen: Record<string, number>;
  /* transient — never persisted */
  appStatus?: import("../host/composio").AppsStatus;
  /** Reset live task-trigger baselines when restoring a workspace. Never persisted. */
  taskEventEpoch?: number;
  /** Bumped when new list prices arrive, so money shown on screen is redrawn. Never persisted. */
  listPricesEpoch?: number;
  avatar: Record<string, AvatarState>;
  running: Record<string, boolean>;
  ui: UiState;
}

export const DEFAULT_PREFS: Prefs = {
  accent: "#1084fe",
  reduceMotion: false,
  advanced: false,
  displayName: "You",
  sidebarColor: null,
  sidebarImage: null,
  showChief: true,
  features: {
    sharedContext: true,
    delegation: true,
    subThreadContext: true,
    browser: true,
    webTools: true,
    fileTools: true,
    confirmWrites: true,
  },
  budgets: {},
  workingFolder: null,
  defaultModel: DEMO_MODEL,
  theme: "dark",
  prices: {},
  spendLimits: {},
  notify: { desktop: true, sounds: true, routines: true },
};

/** Routines saved before schedules existed become a daily 9:00 run. */
function migrateAutomations(list: unknown[] | undefined, bots: { id: string; chief?: boolean }[]): Automation[] | undefined {
  if (!list) return undefined;
  const fallbackBot = bots.find((b) => b.chief)?.id ?? bots[0]?.id ?? "";
  return list.map((raw) => {
    const a = raw as Partial<Automation> & { detail?: string; when?: string };
    if (a.schedule && typeof a.nextRun === "number") return a as Automation;
    const schedule = { kind: "daily" as const, time: "09:00" };
    return {
      id: a.id ?? `auto-${Math.random().toString(36).slice(2)}`,
      name: a.name ?? "Routine",
      botId: a.botId ?? fallbackBot,
      prompt: a.prompt ?? a.detail ?? a.name ?? "",
      schedule,
      enabled: !!a.enabled,
      nextRun: nextRunAfter(schedule, Date.now()),
    };
  });
}

const KEY = "tombot:state:v2";

type Persisted = Omit<AppState, "avatar" | "running" | "ui" | "appStatus">;

function load(): Partial<Persisted> {
  // the desktop app keeps its state in the main process (userData/state.json);
  // a first run after the update finds nothing there and reads the old
  // browser-storage copy instead, which is then saved across
  try {
    const cached = window.desktop?.state?.load();
    if (cached && typeof cached === "object") return cached as Partial<Persisted>;
  } catch {
    /* no main-process cache: fall through */
  }
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Partial<Persisted>) : {};
  } catch {
    return {};
  }
}

/** a reply interrupted by a quit should not spin forever */
function settle(threads: Record<string, Thread>): Record<string, Thread> {
  const out: Record<string, Thread> = {};
  for (const [id, thread] of Object.entries(threads)) {
    out[id] = {
      ...thread,
      messages: thread.messages.map((message) => {
        // in the desktop app the teammate's run outlives the page and reports
        // back itself (reattachRuns); only the browser preview loses it
        if (message.body.kind === "handoff" && message.body.status === "asking" && !window.desktop?.host) {
          return { ...message, body: { ...message.body, status: "failed" as const } };
        }
        if (message.body.kind === "approval" && message.body.status === "pending") {
          return { ...message, body: { ...message.body, status: "denied" as const } };
        }
        if (message.tools?.some((t) => t.status === "running")) {
          message = { ...message, tools: message.tools.map((t) => (t.status === "running" ? { ...t, status: "error" as const } : t)) };
        }
        return message.streaming ? { ...message, streaming: false } : message;
      }),
    };
  }
  return out;
}

function initial(fresh = false): AppState {
  const saved = fresh ? {} : load();
  // a cloud desktop starts empty and fills from the database, so it never pushes the demo agents
  const worker = typeof window !== "undefined" && !!window.desktop?.worker;
  const threads = saved.threads ? settle(saved.threads) : worker ? {} : seedThreads();
  const bots = saved.bots?.length ? saved.bots : worker ? [] : seedBots;
  const activeBotId =
    saved.activeBotId && bots.some((b) => b.id === saved.activeBotId) ? saved.activeBotId : (bots[0]?.id ?? "");
  return {
    bots,
    threads,
    activeBotId,
    activeThreadByBot: saved.activeThreadByBot ?? {},
    openTabsByBot: saved.openTabsByBot ?? {},
    connections: saved.connections ?? [],
    usage: saved.usage ?? [],
    prefs: {
      ...DEFAULT_PREFS,
      ...(saved.prefs ?? {}),
      features: { ...DEFAULT_PREFS.features, ...(saved.prefs?.features ?? {}) },
    },
    automations: migrateAutomations(saved.automations as unknown[] | undefined, bots) ?? (worker ? [] : seedAutomations()),
    tasks: saved.tasks ?? [],
    notices: (saved.notices ?? []).slice(-500),
    botHistory: saved.botHistory ?? {},
    learnSuggestions: (saved.learnSuggestions ?? []).slice(-100),
    goals: saved.goals ?? [],
    apps: saved.apps ?? seedApps,
    mcpServers: saved.mcpServers ?? [],
    skills: saved.skills ?? seedSkills,
    teaching: saved.teaching,
    answers: saved.answers ?? {},
    dismissed: saved.dismissed ?? [],
    // seed replies start as read; only questions waiting on the user hit the inbox
    seen: saved.seen ?? Object.fromEntries(Object.keys(threads).map((id) => [id, Date.now()])),
    avatar: {},
    running: {},
    ui: {
      sheet: null,
      settingsSection: "computer",
      editingBotId: null,
      right: null,
      rightTab: "screen",
      pickerOpen: false,
      navOpen: false,
      profileOpen: false,
      toast: null,
      query: "",
      sidebarOpen: true,
      find: null,
      automationDraft: null,
    },
  };
}

let state: AppState = initial();
const listeners = new Set<() => void>();
let saveTimer: number | undefined;

function persisted(): Persisted {
  const { avatar: _a, running: _r, ui: _u, appStatus: _apps, taskEventEpoch: _te, listPricesEpoch: _lp, ...rest } = state;
  return rest;
}

function persist(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = undefined;
    const desktop = window.desktop?.state;
    if (desktop) {
      desktop.save(persisted() as unknown as Record<string, unknown>);
      return;
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(persisted()));
    } catch {
      /* storage full or blocked: the app still works, it just won't remember */
    }
  }, 400);
}

// a quit inside the debounce window must not lose the last change
window.addEventListener("beforeunload", () => {
  if (saveTimer === undefined) return;
  window.clearTimeout(saveTimer);
  saveTimer = undefined;
  window.desktop?.state?.flush(persisted() as unknown as Record<string, unknown>);
});

/* ----------------------------------------------------------- remote sync */

/** Fold rows another device wrote (pulled from Postgres) into the live state. */
const startedAt = Date.now();

export function applyRemote(changes: RemoteChange[]): void {
  if (!changes.length) return;
  const cloudReplies = new Map<string, Message>();
  setState((s) => {
    let bots = s.bots;
    let threads = s.threads;
    let automations = s.automations;
    let usage = s.usage;
    const extra: Partial<AppState> = {};
    for (const c of changes) {
      const id = c.key.at(-1)!;
      switch (c.table) {
        case "bots": {
          const rest = bots.filter((b) => b.id !== id);
          bots = c.doc ? [...rest, c.doc as Bot] : rest;
          break;
        }
        case "threads": {
          threads = { ...threads };
          if (c.doc) threads[id] = { ...(c.doc as Thread), messages: threads[id]?.messages ?? [] };
          else delete threads[id];
          break;
        }
        case "messages": {
          const thread = threads[c.key[0]!];
          if (!thread) break;
          // never clobber a reply that is still streaming here
          if (thread.messages.some((m) => m.id === id && m.streaming)) break;
          const rest = thread.messages.filter((m) => m.id !== id);
          const messages = c.doc ? [...rest, c.doc as Message].sort((a, b) => a.at - b.at) : rest;
          threads = { ...threads, [thread.id]: { ...thread, messages } };
          break;
        }
        case "automations": {
          const rest = automations.filter((a) => a.id !== id);
          automations = c.doc ? [...rest, c.doc as Automation] : rest;
          break;
        }
        case "usage": {
          const rest = usage.filter((u) => usageId(u) !== id);
          usage = c.doc ? [...rest, c.doc as UsageRecord].sort((a, b) => a.at - b.at) : rest;
          break;
        }
        case "settings": {
          if (!c.doc) break;
          const value = (c.doc as { value: unknown }).value;
          if (id === "prefs") {
            const prefs = value as Prefs;
            extra.prefs = {
              ...DEFAULT_PREFS,
              ...prefs,
              features: { ...DEFAULT_PREFS.features, ...(prefs.features ?? {}) },
              workingFolder: s.prefs.workingFolder,
            };
          } else if ((SYNCED_SETTINGS as readonly string[]).includes(id)) {
            // this device's Clowder credits connection never syncs; a pull must not drop one the host hasn't seen yet
            const mine = id === "connections" && Array.isArray(value) ? s.connections.filter((x) => x.kind === "credits" && !(value as { id: string }[]).some((v) => v.id === x.id)) : [];
            (extra as Record<string, unknown>)[id] = mine.length ? [...(value as unknown[]), ...mine] : value;
          }
          break;
        }
      }
    }
    const activeBotId = bots.some((b) => b.id === s.activeBotId) ? s.activeBotId : (bots[0]?.id ?? "");
    // replies the cloud desktop wrote while this computer was away
    if (!window.desktop?.worker) {
      for (const c of changes) {
        const m = c.doc as Message | null;
        if (c.table !== "messages" || !m || m.author !== "bot" || m.body?.kind !== "text" || m.streaming) continue;
        if (!threads[c.key[0]!]?.cloud || s.threads[c.key[0]!]?.messages.some((x) => x.id === m.id)) continue;
        if (m.at > startedAt - 12 * 3_600_000) cloudReplies.set(c.key[0]!, m);
      }
    }
    return { bots, threads, automations, usage, activeBotId, ...extra };
  });
  if (cloudReplies.size) {
    void import("../lib/notify").then(({ notify, summary }) => {
      for (const [threadId, m] of cloudReplies) {
        const title = getState().threads[threadId]?.title ?? "Cloud desktop";
        notify("routine", "☁ " + title, m.body.kind === "text" ? summary(m.body.text) || "Done." : "Done.", threadId);
      }
    });
  }
}

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  listeners.forEach((l) => l());
  persist();
}

export function setUi(patch: Partial<UiState>): void {
  setState((s) => ({ ui: { ...s.ui, ...patch } }));
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Select a slice. The selector must return a stable reference (no new objects). */
export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

/** Wipe everything back to the seed (Settings → Import & export). */
export function resetAll(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  state = { ...initial(true), taskEventEpoch: (state.taskEventEpoch ?? 0) + 1 };
  listeners.forEach((l) => l());
  // the desktop cache is replaced too; synced deletions are held for a confirm
  persist();
}

export function exportSnapshot(): string {
  const { avatar: _a, running: _r, ui: _u, appStatus: _apps, taskEventEpoch: _te, listPricesEpoch: _lp, ...rest } = state;
  return JSON.stringify({ app: "tombot", version: 2, exportedAt: new Date().toISOString(), data: rest }, null, 2);
}

export function importSnapshot(json: string): void {
  const parsed = JSON.parse(json) as { app?: string; data?: Partial<Persisted> };
  if (parsed.app !== "tombot" || !parsed.data) throw new Error("This isn't a Clowder backup file.");
  const data = parsed.data;
  setState((s) => ({
    ...data,
    taskEventEpoch: (s.taskEventEpoch ?? 0) + 1,
    threads: data.threads ? settle(data.threads) : s.threads,
    prefs: { ...s.prefs, ...(data.prefs ?? {}) },
    // imported connections never carry keys; they need re-entering
    connections: (data.connections ?? s.connections).map((c) => ({ ...c, hasKey: false })),
  }));
}
