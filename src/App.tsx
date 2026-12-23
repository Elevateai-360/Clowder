import { FindBar } from "./components/ThreadMenu";
import { confirmDialog } from "./components/ConfirmDialog";
import { MeetingCaptureBanner, MeetingsPanel, recoverMeetingCapture } from "./components/MeetingsPanel";
import { ConfirmHost } from "./components/ConfirmDialog";
import { stopMeetingCapture } from "./lib/meetingCapture";
import { PinnedPageSheet } from "./components/PinnedPages";
import { resetLook } from "./components/ThemesSection";
import { applyTheme, findTheme } from "./lib/themes";
import { answerWorkspaceActions } from "./state/workspaceActions";
import { answerBotApi } from "./state/botApiBridge";
import { answerOutsideAgents } from "./state/outsideAgentsBridge";
import { answerSlack } from "./state/slackBridge";
import { answerMobile } from "./state/mobileBridge";
import { answerVoice } from "./state/voiceBridge";
import { startQuickBox } from "./state/quickBox";
import { answerRecall } from "./state/learning";
import { startCloudLoop } from "./state/cloud";
import { WorkerScreen } from "./components/CloudDesktop";
import { Welcome } from "./components/Welcome";
import { useAppCursor } from "./lib/cursor";
import { FirstTaskGuide } from "./components/FirstTaskGuide";
import { applyAppStatus } from "./state/appConnections";
import { answerWorkspaceQueries } from "./lib/workspaceData";
import { lazy, Suspense, useEffect, useState } from "react";
import { useMediaQuery, usePressFeedback } from "./hooks";
import { bootDone, isBooting, whenRevealed } from "./lib/boot";
import { AgentEditor } from "./components/AgentEditor";
import { CrewRemoveDialog } from "./components/CrewAgentBits";
import { AppsPanel } from "./components/AppsPanel";
import { AutomationsPanel } from "./components/AutomationsPanel";
import { TasksPage } from "./components/TasksPage";
import { ChatHeader } from "./components/ChatHeader";
import { Composer } from "./components/Composer";
import { ContextMenu, type MenuAnchor } from "./components/ContextMenu";
import { InboxPanel } from "./components/InboxPanel";
import { MessageList } from "./components/MessageList";
import { Announcements, Help, PublishedApps } from "./components/MiscPanels";
import { ProfileMenu } from "./components/ProfileMenu";
import { ProvidersWindow } from "./components/ProvidersWindow";
import { RightPanel } from "./components/RightPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { Sidebar } from "./components/Sidebar";
import { SkillsPanel } from "./components/SkillsPanel";
import { TeamMap } from "./components/TeamMap";
import { ShareAgent } from "./components/ShareAgent";
import { CrewLibrary } from "./components/CrewLibrary";
import { exportAgentToFolder, startShareWatch } from "./state/sharing";
import { UpdateModal } from "./components/UpdateModal";

// Excalidraw is large: load the canvas window only when one is opened
const CanvasWindow = lazy(() => import("./components/CanvasWindow"));
import { WindowFrameBar } from "./components/WindowFrameBar";
import {
  closeSheet,
  duplicateBot,
  newThread,
  openSheet,
  removeBot,
  selectBot,
  selectThread,
  setChief,
  reattachRuns,
  startScheduler,
  toast,
  updateBot,
  setPrefs,
} from "./state/actions";
import { useActiveBot, useActiveThread } from "./state/selectors";
import { applyRemote, DEFAULT_PREFS, getState, setUi, useApp } from "./state/store";
import { watchNaturalVoiceSwitch } from "./state/naturalVoiceSwitch";
import { refreshListPrices } from "./state/listPrices";

/** Fallback when the preload cannot report the platform it was launched with. */
function detectPlatform(): "win32" | "darwin" | "linux" {
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return "win32";
  if (/Mac OS X|Macintosh/i.test(ua)) return "darwin";
  return "linux";
}

export default function App() {
  usePressFeedback();
  const bot = useActiveBot();
  const thread = useActiveThread();
  const ui = useApp((s) => s.ui);
  const accent = useApp((s) => s.prefs.accent);
  const chatPrefs = useApp((s) => s.prefs.chat);
  const themeId = useApp((s) => s.prefs.themeId);
  const customThemes = useApp((s) => s.prefs.themes);
  const reduceMotion = useApp((s) => s.prefs.reduceMotion);
  const theme = useApp((s) => s.prefs.theme);
  const bots = useApp((s) => s.bots);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [crewRemoving, setCrewRemoving] = useState<string | null>(null);
  const compactWorkspace = useMediaQuery("(max-width: 1199px)");
  const narrow = useMediaQuery("(max-width: 1023px)");
  const overlayPanel = narrow || (ui.sidebarOpen && compactWorkspace);

  const platform = window.desktop ? (window.desktop.platform ?? detectPlatform()) : "browser";
  const isDesktop = platform !== "browser";
  const drawsFrameBar = platform === "win32" || platform === "linux";

  // open the remembered agent with its tab strip populated
  useEffect(() => {
    selectBot(getState().activeBotId);
  }, []);

  // first render after a cold start: the boot mascot wakes, the splash fades and
  // the panes stagger in (src/lib/boot.ts); the classes come off once that has played
  const [booting, setBooting] = useState(isBooting);
  useEffect(() => {
    bootDone();
    let t: number | undefined;
    let live = true;
    void whenRevealed().then(() => {
      if (live) t = window.setTimeout(() => setBooting(false), 1000);
    });
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, []);

  useAppCursor();

  // prices for models Clowder has no price for (public list, at most once a day)
  useEffect(() => {
    void refreshListPrices();
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty("--color-accent", accent);
    document.documentElement.classList.toggle("reduce-motion", reduceMotion);
  }, [accent, reduceMotion]);

  // chat width and interface font (Settings → Appearance → Chat)
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--chat-width", { standard: "46rem", wide: "60rem", full: "100%" }[chatPrefs?.width ?? "standard"]);
    const fonts = {
      system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
      mono: '"Geist Mono Variable", ui-monospace, Consolas, monospace',
    } as const;
    const font = chatPrefs?.font && chatPrefs.font !== "default" ? fonts[chatPrefs.font] : null;
    if (font) root.setProperty("--font-sans", font);
    else root.removeProperty("--font-sans");
  }, [chatPrefs?.width, chatPrefs?.font]);

  // light / dark / follow the system
  useEffect(() => {
    const mql = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const light = theme === "light" || (theme === "system" && mql.matches);
      document.documentElement.classList.toggle("light", light);
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f6f6f4" : "#070707");
      applyTheme(findTheme(themeId, customThemes), light ? "light" : "dark", accent, accent !== DEFAULT_PREFS.accent);
    };
    apply();
    mql.addEventListener("change", apply);
    return () => mql.removeEventListener("change", apply);
  }, [theme, themeId, customThemes, accent]);

  // Ctrl+Alt+Shift+R puts the default look back, from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        resetLook();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // routines run on their schedule while the app is open
  // a brand-new workspace gets the welcome flow; anyone already using Clowder never sees it unasked
  useEffect(() => {
    const s = getState();
    if (s.prefs.onboarded !== undefined || window.desktop?.worker) return;
    const fresh = !s.connections.some((c) => c.kind !== "demo") && Object.keys(s.threads).length <= 1;
    if (fresh) setUi({ welcome: true });
    else setPrefs({ onboarded: true });
  }, []);
  useEffect(() => startScheduler(), []);
  useEffect(() => startExternalEvents(), []);
  // what ChatGPT's replies say about the plan, for keeping background work under its share
  useEffect(() => startPlanWatch(), []);
  useEffect(() => { void recoverMeetingCapture(); }, []);
  useEffect(() => window.desktop?.meetings?.onRequestStop(() => { void stopMeetingCapture().finally(() => window.desktop?.close()); }), []);
  // agents teammates shared with this account
  useEffect(() => startShareWatch(), []);
  // a cloud desktop also picks up tasks left waiting while no desktop is awake
  useEffect(() => startCloudLoop(), []);
  useEffect(() => answerWorkspaceQueries(), []);
  useEffect(() => answerWorkspaceActions(), []);
  useEffect(() => answerBotApi(), []);
  // Claude Code, Claude desktop or Codex reading, drafting and stopping through our MCP server
  useEffect(() => answerOutsideAgents(), []);
  useEffect(() => answerSlack(), []);
  // a paired phone follows this desktop and sends decisions back
  useEffect(() => answerMobile(), []);
  // "Hey Chief": what the user says goes to the Chief of Staff, and its replies are read aloud
  useEffect(() => answerVoice(), []);
  useEffect(() => startQuickBox(), []);
  // the natural voice: the Chief switches to it when it's downloaded, and back when it's removed
  useEffect(() => watchNaturalVoiceSwitch(), []);
  // the key watch: Esc pressed twice stopped the agents using this PC
  useEffect(() => window.desktop?.takeover?.onEscStop?.(() => toast("Stopped computer use (Esc pressed twice)")), []);
  useEffect(() => answerRecall(), []);
  // clicking a system notification opens its thread
  useEffect(
    () =>
      window.desktop?.notify?.onOpen((threadId) => {
        if (getState().threads[threadId]) selectThread(threadId);
      }),
    [],
  );
  // Ctrl/Cmd+F: find in this conversation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f" && !getState().ui.sheet) {
        e.preventDefault();
        setUi({ find: getState().ui.find ?? "" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // pick up replies still being written in the main process, then send anything queued
  useEffect(() => {
    void reattachRuns();
  }, []);
  // rows another device wrote, pulled from the database by the main process
  useEffect(() => window.desktop?.state?.onRemote(applyRemote), []);
  // which apps are really connected comes from Composio, via the main process
  useEffect(() => {
    const broker = window.desktop?.apps;
    if (!broker) return;
    void broker.status().then(applyAppStatus).catch(() => undefined);
    return broker.onStatus(applyAppStatus);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === ",") {
        e.preventDefault();
        openSheet("settings", { section: "computer" });
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        newThread(getState().activeBotId);
        toast("New thread");
      } else if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setUi({ navOpen: true });
        window.setTimeout(() => document.querySelector<HTMLButtonElement>('[aria-label="Search agents"][aria-pressed="false"]')?.click(), 30);
      } else if (e.key === "Escape" && !e.defaultPrevented) {
        // The active popup restores focus before dismissing itself.
        const { pickerOpen, profileOpen } = getState().ui;
        if (pickerOpen || profileOpen) return;
        setUi({ navOpen: false });
        setMenu(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // a cloud desktop runs everything above; its window is never looked at
  if (window.desktop?.worker) return <WorkerScreen />;
  if (!bot) return null;

  const onAction = (action: string, botId: string) => {
    const target = bots.find((b) => b.id === botId);
    if (!target) return;
    switch (action) {
      case "pin":
        updateBot(botId, { pinned: !target.pinned });
        toast(target.pinned ? `${target.name} unpinned` : `${target.name} pinned`);
        break;
      case "chief":
        setChief(botId);
        toast(`${target.name} is now Chief of Staff`);
        break;
      case "unread":
        updateBot(botId, { unread: true });
        toast(`${target.name} marked unread`);
        break;
      case "edit":
        openSheet("agent", { botId });
        break;
      case "newthread":
        selectBot(botId);
        newThread(botId);
        break;
      case "share":
        openSheet("share", { botId });
        break;
      case "export":
        void exportAgentToFolder(botId);
        break;
      case "duplicate":
        duplicateBot(botId);
        toast(`${target.name} duplicated`);
        break;
      case "copyid":
        void navigator.clipboard?.writeText(botId).catch(() => undefined);
        toast("Agent ID copied");
        break;
      case "hide":
        updateBot(botId, { hidden: true });
        if (getState().activeBotId === botId) {
          const next = getState().bots.find((b) => !b.hidden && b.id !== botId);
          if (next) selectBot(next.id);
        }
        toast(`${target.name} hidden`);
        break;
      case "delete":
        if (target.crewAgent) {
          setCrewRemoving(botId); // shared with the crew: remove just for me, or stop sharing
          break;
        }
        void confirmDialog({ title: `Delete ${target.name}?`, body: "Its threads and settings go too. This can't be undone.", confirmLabel: "Delete agent", danger: true }).then((ok) => {
          if (!ok) return;
          removeBot(botId);
          toast(`${target.name} deleted`);
        });
        break;
      default:
        break;
    }
  };

  const sidebar = (
    <Sidebar
      onContextMenu={(e, id) => {
        e.preventDefault();
        setMenu({ botId: id, x: e.clientX, y: e.clientY });
      }}
      showTrafficLights={!isDesktop}
      macInset={platform === "darwin"}
      className="h-full"
    />
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-canvas">
      {drawsFrameBar && (
        <WindowFrameBar sidebarOpen={ui.sidebarOpen} onToggleSidebar={() => setUi({ sidebarOpen: !ui.sidebarOpen })} />
      )}
      <MeetingCaptureBanner />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`hidden h-full overflow-hidden transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:flex ${ui.sidebarOpen ? "w-[300px]" : "w-0"} ${booting ? "boot-in" : ""}`}
        >
          {sidebar}
        </div>

        {narrow && ui.navOpen && (
          <div className="fixed inset-0 z-40 flex">
            <button type="button" aria-label="Close agents" onClick={() => setUi({ navOpen: false })} className="absolute inset-0 animate-fade-in bg-black/55 backdrop-blur-[2px]" />
            <div className="relative animate-panel-in bg-rail shadow-2xl">{sidebar}</div>
          </div>
        )}

        {ui.sheet === "automations" ? (
          <AutomationsPanel />
        ) : ui.sheet === "meetings" ? (
          <MeetingsPanel />
        ) : ui.sheet === "tasks" ? (
          <TasksPage />
        ) : (
          <>
            <main className={`flex min-w-0 flex-1 flex-col bg-canvas ${booting ? "boot-stagger" : ""}`}>
              <ChatHeader bot={bot} activeThread={thread} />
              <FirstTaskGuide />
              <div key={thread?.id ?? bot.id} className="flex min-h-0 flex-1 animate-fade-in flex-col">
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <FindBar threadId={thread?.id} />
                  <MessageList thread={thread} bot={bot} />
                </div>
                <Composer bot={bot} thread={thread} />
              </div>
            </main>

            {overlayPanel && ui.right && (
              <button type="button" aria-label="Dismiss side panel" onClick={() => setUi({ right: null })}
                className="absolute inset-0 z-40 animate-fade-in bg-black/55 backdrop-blur-[2px]" />
            )}
            {ui.right === "computer" && <RightPanel bot={bot} sheet={overlayPanel} />}
            {ui.right === "inbox" && <InboxPanel sheet={overlayPanel} />}
          </>
        )}
      </div>

      {ui.welcome && <Welcome />}
      {ui.sheet === "providers" && <ProvidersWindow onClose={closeSheet} />}
      {ui.sheet === "settings" && <SettingsPanel />}
      {ui.sheet === "apps" && <AppsPanel />}
      {ui.sheet === "skills" && <SkillsPanel />}
      {ui.sheet === "team" && <TeamMap />}
      {ui.sheet === "agent" && <AgentEditor />}
      {ui.sheet === "share" && <ShareAgent />}
      {crewRemoving && bots.some((b) => b.id === crewRemoving && b.crewAgent) && <CrewRemoveDialog bot={bots.find((b) => b.id === crewRemoving)!} onClose={() => setCrewRemoving(null)} />}
      {ui.sheet === "page" && <PinnedPageSheet />}
      {ui.sheet === "published" && <PublishedApps />}
      {ui.sheet === "library" && <CrewLibrary />}
      {ui.sheet === "announcements" && <Announcements />}
      {ui.sheet === "help" && <Help />}

      {ui.profileOpen && <ProfileMenu />}

      <UpdateModal />
      <ConfirmHost />

      {ui.canvas && (
        <Suspense fallback={null}>
          <CanvasWindow key={ui.canvas.key} botId={ui.canvas.botId} path={ui.canvas.path} mermaid={ui.canvas.mermaid} />
        </Suspense>
      )}

      {menu && bots.some((b) => b.id === menu.botId) && (
        <ContextMenu anchor={menu} bot={bots.find((b) => b.id === menu.botId)!} onClose={() => setMenu(null)} onAction={onAction} />
      )}

      {ui.toast && (
        <div
          key={ui.toast.id}
          role="status"
          className="pointer-events-none fixed bottom-6 left-1/2 z-[60] animate-toast-in rounded-full border border-white/10 bg-raised/95 px-4 py-2 text-[13px] text-ink shadow-xl backdrop-blur"
        >
          {ui.toast.text}
        </div>
      )}
    </div>
  );
}
import { startExternalEvents } from "./state/externalEvents";
import { startPlanWatch } from "./state/planShare";
