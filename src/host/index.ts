/// <reference types="node" />
/**
 * Entry point of the main-process host bundle (built to electron/host.cjs).
 * main.cjs calls registerHost() once; everything the page may ask of the
 * agent host, the permission engine, the audit log and the database goes
 * through the IPC channels registered here.
 */
import { clearBrowserData } from "./browser";
import { ExternalEvents } from "./externalEvents";
import { MeetingStore } from "./meetings";
import { LocalSpeech } from "./localSpeech";
import { LOCAL_SPEECH_ID } from "../lib/localSpeech";
import { meetingUrl } from "../lib/meetings";
import { readWatchApi } from "./composio";
import { testWatchRead } from "./externalReaders";
import { parseExternalWatch, watchApp } from "../lib/externalEvents";
import { applyProxy, forgetBrowser } from "./browser";
import { clearFinishedRuns } from "./engine";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow as BW, IpcMain } from "electron";
import { initAudit, record, recentEvents, verifyChain, auditPath } from "./audit";
import {
  COMPOSIO_ORIGIN,
  COMPOSIO_VAULT_ID,
  CONNECT_ORIGIN,
  CONNECT_VAULT_ID,
  testConsumerKey,
  cancelConnect,
  openSignIn,
  signInLink,
  connect as connectApp,
  disconnect as disconnectApp,
  initComposio,
  refresh as refreshApps,
  resetForNewKey,
  status as appsStatus,
  testKey,
} from "./composio";
import { stopAllAcp } from "./acp";
import { accountClient, accountStatus, accountUrl, accountUser, cancelSignIn, initAccount, signIn, signOut, stopAccount } from "./account";
import { createRelay, type MobileRelay, type RelayClient } from "./mobileRelay";
import type { CommandResult, MobileEvent, MobileSnapshot } from "../lib/mobileTypes";
import { cancelChatGPT, chatgptStatus, ensureFresh as ensureChatGPTFresh, initChatGPT, signInChatGPT, signOutChatGPT, stopChatGPT } from "./chatgpt";
import { listModels, setPlanObserver } from "../lib/llm";
import { CHATGPT_BASE_URL, CHATGPT_VAULT_ID, CREDITS_VAULT_ID, OPENROUTER_BASE_URL } from "../lib/providers";
import * as crew from "./crew";
import * as billing from "./billing";
import * as credits from "./credits";
import * as serviceKeys from "./serviceKeys";
import * as share from "./share";
import * as library from "./library";
import * as agentFile from "./agentFile";
import * as crewAgents from "./crewAgents";
import * as orgo from "./orgo";
import * as slack from "./slackChannel";
import * as privateDesktop from "./privateDesktop";
import * as tailscale from "./tailscale";
import * as remoteComputer from "./remoteComputer";
import { memoryDir } from "./memory";
import { load as loadLearned } from "./learning";
import {
  approve as approveLocal,
  forget as forgetLocal,
  initLocalMcp,
  listToolsLocal,
  scanImports,
  searchRegistry,
  stopAllLocal,
} from "./mcpLocal";
import { clearMcpCache, setRecall, setWorkspaceAction, setWorkspaceQuery, toolSizes } from "./tools";
import { browserKey, browserState, go as browserGo, initBrowser, navigate as browserNavigate, setBounds as browserBounds, setUserControl } from "./browser";
import { accessTrust, initComputer, setBeforeAct, startAppNames, stopComputer } from "./computer";
import { MAC_NEEDS_INPUT_MONITORING } from "./macHelper";
import { muteValues, voiceControls, type VoiceAction } from "../lib/voiceControls";
import { groqReady } from "../lib/voiceListen";
import { cancelNaturalSpeech, cancelNaturalVoice, downloadNaturalVoice, dropNatural, initNaturalVoice, naturalVoiceStatus, removeNaturalVoice, sayNatural, warmNaturalVoice } from "./naturalVoice";
import { chiefUsesNatural } from "../lib/naturalVoice";
import { supertonicDir } from "./voice/naturalModels";
import { initTakeover, setTakeoverSettings, stopTakeover, takeoverCommand, takeoverSettings, watchForVoice } from "./takeover";
import {
  cancelVoiceDownload,
  initVoiceListen,
  isVoiceCaptureWindow,
  muteVoiceListen,
  openVoiceFollowUp,
  resumeVoiceListen,
  retryVoiceDownload,
  setVoiceListenSettings,
  setVoiceSpeaking,
  stopVoiceListen,
  recordVoiceTiming,
  refreshVoiceStatus,
  stopVoice,
  voiceListenSettings,
  voiceListenStatus,
  enrollVoice,
  finishEnroll,
  cancelEnroll,
  deleteVoiceprint,
} from "./voiceListen";
import { isOverlayWindow } from "./overlayWindows";
import { destroySpotlight } from "./spotlightOverlay";
import { destroyQuickBox, initQuickBox, setQuickBox } from "./quickBox";
import { followControl } from "./visionDefault";
import { destroyTakeoverOverlay, initTakeoverOverlay, isTakeoverWindow, showTakeover, takeoverBarVisible } from "./takeoverOverlay";
import { destroyVoicePill, initVoicePill, isVoicePillWindow, pillActive, pillPage, placeVoicePill, validPillView } from "./voicePill";
import * as memory from "./memory";
import * as learning from "./learning";
import { parseReviewPlan } from "../lib/nightlyReview";
import { applyReview, lastReview, recordReviewFailure, undoReview } from "./nightlyReview";
import { initVoice, transcribe } from "./voice";
import { OutgoingEvents } from "./outgoingEvents";
import { OutsideAgents } from "./outsideAgents";
import { INSTALL_TARGETS, applyInstall, findClaudeOnPath, planInstall, type InstallDeps, type InstallTarget } from "./outsideInstall";
import { apiStatus, applyShared, BotApiWait, initBotApi, newHook, newKey, removeHooksFor, revokeKey, setEnabled as setApiEnabled, stopBotApi } from "./botapi";
import * as devices from "./devices";
import { BrowserWindow, dialog, Notification } from "electron";
import type { McpServer } from "../types";
import { ackRun, activeRuns, attach as attachRuns, cancelAll, cancelRun, complete, forgetRun, initEngine, releaseHold, resolveAccess, resolveApproval, screenRunIds, setUnattended, startRun } from "./engine";
import { escStop } from "./escStop";
import { validTiming } from "../lib/voiceTiming";
import { initPermissions, listRules, setHostAllows, setRule, setThreadAccess, threadAccess } from "./permissions";
import { initOutboundMine, outboundMineLines, setAccountMine, setOutboundMine } from "./outboundMine";
import type { Decision, HostEvent, RunRequest } from "./protocol";
import {
  confirmDeletes,
  disconnect,
  flushSnapshot,
  getStatus,
  initSync,
  loadSnapshot,
  saveSnapshot,
  stopSync,
  syncNow,
  testUrl,
} from "./sync";
import type { FileApi } from "./tools";
import { proxyFetch, setGuard, setSubstitute } from "./transport";
import { redactConsole, redactingIpc } from "./redactOutput";

export interface HostDeps {
  ipcMain: IpcMain;
  app: { getPath(name: "userData"): string; getVersion(): string; isPackaged?: boolean; getAppPath?: () => string; on(event: string, fn: (...args: unknown[]) => void): void };
  BrowserWindow: { getAllWindows(): BW[] };
  /** a vault secret, only if `url` is on the origin it is bound to; never sent to the page */
  secretFor: (id: string, url: string) => string;
  hasSecret: (id: string) => boolean;
  /** store a secret bound to `forUrl`'s origin (used for the Composio key) */
  setSecret: (id: string, value: string, forUrl: string) => void;
  removeSecret: (id: string) => void;
  openExternal: (url: string) => void | Promise<void>;
  copyText?: (text: string) => void;
  /** open a folder this app made in the system file manager */
  openPath: (target: string) => void;
  encrypt: (text: string) => { enc: boolean; data: string };
  decrypt: (entry: { enc: boolean; data: string }) => string;
  files: FileApi;
  log: (line: string) => void;
  /** a cloud desktop: headless, keys and database from the environment, nobody to approve things */
  worker?: boolean;
  /** another computer asked every computer to update (Devices → Update all) */
  requestUpdate?: () => void;
  setVoiceTray?: (controls: ReturnType<typeof voiceControls>) => void;
}

const DECISIONS = new Set(["allow", "ask", "deny"]);

export interface HostApi {
  /** the address a pre-0.4 key was saved for, from the saved connection or MCP server */
  legacyAddress: (id: string) => string | null;
  /** cloud desktop: the key for a vault id from the environment, with the origin it may go to */
  workerKey: (id: string) => { key: string; origin: string } | null;
  audit: (summary: string) => void;
  voiceAction: (action: VoiceAction) => Promise<void>;
  /** the app window closed or came back: the hidden microphone window must not outlive it */
  stopVoiceListen: () => void;
  resumeVoiceListen: () => void;
}

/** The only System Settings panes the page can open. */
const SETTINGS_URLS = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  input: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
} as const;

export function registerHost(deps: HostDeps): HostApi {
  // keys out of logs and out of error text sent to the page
  redactConsole();
  const ipcMain = redactingIpc(deps.ipcMain);
  const { app } = deps;
  const dir = app.getPath("userData");
  const worker = deps.worker === true;
  const local = loadDevice(dir);
  const envId = process.env.CLOWDER_DEVICE_ID ?? "";
  const device = worker
    ? { id: /^[\w-]{4,64}$/.test(envId) ? envId : local.id, name: (process.env.CLOWDER_DEVICE_NAME ?? "").trim().slice(0, 60) || "Cloud desktop" }
    : local;

  initAudit(dir, device.id);
  initPermissions(dir);
  initOutboundMine(dir);
  // `vault:credits` is never in the vault: the key is fetched into memory and only goes to openrouter.ai
  setSubstitute((value, url) =>
    value.replace(/vault:([A-Za-z0-9_-]+)/g, (_m, id: string) => (id === CREDITS_VAULT_ID ? credits.secretFor(url) : deps.secretFor(id, url))),
  );
  const creditsDeps: credits.CreditsDeps = {
    client: () => accountClient() as unknown as credits.CreditsClient | null,
    userId: () => accountUser()?.id ?? null,
    // the page prices credits usage at list price times this
    onMarkup: (m) => broadcast("credits:markup", m),
  };
  setGuard((url, carries, send, signal) => credits.guarded(creditsDeps, url, carries, send, signal));
  ipcMain.handle("credits:status", () => credits.status(creditsDeps));
  // keys for any API: values go to the vault, the page only ever sees names and addresses
  serviceKeys.initServiceKeys({ dir, enabled: !worker, setSecret: deps.setSecret, removeSecret: deps.removeSecret, secretFor: deps.secretFor });
  ipcMain.handle("serviceKeys:list", () => serviceKeys.list());
  ipcMain.handle("serviceKeys:add", (_e, input: unknown) => {
    const added = serviceKeys.add(input);
    record({ kind: "policy", decidedBy: "user", tool: "api.call", summary: `Saved service key "${added.name}" for ${added.origin}` });
    return added;
  });
  ipcMain.handle("serviceKeys:remove", (_e, id: unknown) => {
    const gone = serviceKeys.list().find((k) => k.id === String(id));
    serviceKeys.remove(String(id));
    if (gone) record({ kind: "policy", decidedBy: "user", tool: "api.call", summary: `Removed service key "${gone.name}"` });
  });
  ipcMain.handle("credits:markup", () => credits.markup());
  const billingDeps: billing.BillingDeps = {
    client: () => accountClient() as unknown as billing.BillingClient | null,
    openExternal: deps.openExternal,
  };
  ipcMain.handle("billing:checkout", (_e, item: billing.CheckoutItem) => billing.checkout(billingDeps, billing.cleanCheckout(item)));
  ipcMain.handle("billing:seats", (_e, seats: unknown) => billing.changeSeats(billingDeps, billing.cleanSeats(seats)));
  ipcMain.handle("billing:portal", () => billing.portal(billingDeps));
  ipcMain.handle("billing:recover", async () => {
    const applied = await billing.recover(billingDeps);
    // credits just landed: drop a cached personal pick so crew credits come first again
    credits.recovered(applied);
    return applied;
  });
  // page-side tests can't carry the key (the page path knows nothing of credits), so the host lists the models
  ipcMain.handle("credits:test", async () => {
    if (worker) throw new Error("Clowder credits work in the desktop app.");
    return listModels({ id: CREDITS_VAULT_ID, kind: "credits", name: "Clowder credits", baseUrl: OPENROUTER_BASE_URL, models: [], enabled: true, hasKey: true, createdAt: 0 });
  });

  /* -------------------------------------------- database connection secret */

  // Kept apart from the API-key vault on purpose: vault entries can be
  // substituted into request headers, and this one must never leave the
  // process except to open the database connection itself.
  const dbFile = path.join(dir, "database.json");
  const readUrl = (): string => {
    // a cloud desktop's database comes from the host's secret settings, never a file
    if (worker) return (process.env.CLOWDER_DATABASE_URL ?? "").trim();
    try {
      return deps.decrypt(JSON.parse(fs.readFileSync(dbFile, "utf8")) as { enc: boolean; data: string });
    } catch {
      return "";
    }
  };
  const writeUrl = (url: string | null) => {
    if (url === null) {
      fs.rmSync(dbFile, { force: true });
      return;
    }
    fs.writeFileSync(dbFile, JSON.stringify(deps.encrypt(url)), { encoding: "utf8", mode: 0o600 });
  };

  const broadcast = (channel: string, ...args: unknown[]) => {
    for (const win of deps.BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !isTakeoverWindow(win) && !isVoicePillWindow(win) && !isVoiceCaptureWindow(win) && !isOverlayWindow(win)) win.webContents.send(channel, ...args);
    }
  };

  /* ------------------------------------------------------------- account */

  // One Google sign-in per user. A cloud desktop runs headless and has no one
  // to sign in, so it reports "not required".
  // the phone relay follows the account (created below, once this computer's id is known)
  let mobile: MobileRelay | null = null;
  if (!worker) {
    initAccount({
      dir,
      encrypt: deps.encrypt,
      decrypt: deps.decrypt,
      openExternal: deps.openExternal,
      log: deps.log,
      onChange: (s) => {
        setAccountMine([s.user?.email]);
        broadcast("account:changed", s);
      },
      onUserChange: () => {
        credits.clear();
        mobile?.refresh();
      },
    });
    // the saved session's address counts as yours from the start (the outbound check)
    setAccountMine([accountUser()?.email]);
  }
  ipcMain.handle("account:status", () => (worker ? { configured: false, user: null, signingIn: false } : accountStatus()));
  ipcMain.handle("account:sign-in", () => signIn());
  ipcMain.handle("account:cancel", () => cancelSignIn());
  ipcMain.handle("account:sign-out", () => signOut());

  // Devices → Update all: every other desktop checks for the new version
  ipcMain.handle("device:update-all", () => {
    devices.putKv("update-all", { at: Date.now(), from: device.name });
    return true;
  });

  /* ------------------------------------------- Sign in with ChatGPT (plan) */

  // the user's own ChatGPT plan, no API key. Tokens stay on this computer, so a
  // cloud desktop (headless, keys from the environment) can't use one.
  if (!worker) {
    initChatGPT({
      dir,
      encrypt: deps.encrypt,
      decrypt: deps.decrypt,
      setSecret: deps.setSecret,
      removeSecret: deps.removeSecret,
      openExternal: deps.openExternal,
      log: deps.log,
      onChange: (s) => broadcast("chatgpt:changed", s),
    });
    // what the plan's replies say about its usage goes to the page, which keeps background work under its share
    setPlanObserver((connectionId, signal) => broadcast("chatgpt:plan", connectionId, signal));
  }
  const noPlanHere = "A ChatGPT plan can only be used in the desktop app on your own computer.";
  ipcMain.handle("chatgpt:status", () => (worker ? { connected: false, signingIn: false, error: noPlanHere } : chatgptStatus()));
  ipcMain.handle("chatgpt:sign-in", () => {
    if (worker) throw new Error(noPlanHere);
    return signInChatGPT();
  });
  ipcMain.handle("chatgpt:cancel", () => cancelChatGPT());
  ipcMain.handle("chatgpt:sign-out", () => signOutChatGPT());
  // the plan's models, with a fresh token (the page can't renew it itself)
  ipcMain.handle("chatgpt:models", async () => {
    if (worker) throw new Error(noPlanHere);
    await ensureChatGPTFresh();
    return listModels({ id: CHATGPT_VAULT_ID, kind: "chatgpt", name: "ChatGPT plan", baseUrl: CHATGPT_BASE_URL, models: [], enabled: true, hasKey: true, createdAt: 0 });
  });

  /* ------------------------------------------------- cloud computers (Orgo) */

  // each user's own Orgo account; the key stays in the vault, bound to orgo.ai
  orgo.initOrgo({ dir, secretFor: deps.secretFor, hasSecret: deps.hasSecret, setSecret: deps.setSecret, removeSecret: deps.removeSecret, log: deps.log });
  ipcMain.handle("orgo:status", () => orgo.orgoStatus());

  /* ------------------------------------------------------- Slack channel */

  // DM the agent in Slack (or @mention it): Socket Mode from this PC, tokens in the vault bound to slack.com
  if (!worker) {
    slack.initSlack({
      dir,
      setSecret: deps.setSecret,
      removeSecret: deps.removeSecret,
      hasSecret: deps.hasSecret,
      fetch: (url, init) => proxyFetch(url, init),
      socket: (url) => new WebSocket(url) as never,
      onRequest: (r) => broadcast("slack:request", r),
      onStatus: (s) => broadcast("slack:status", s),
      defaultBot: () => {
        const bots = (loadSnapshot() as { bots?: { id?: string; chief?: boolean; hidden?: boolean }[] } | null)?.bots ?? [];
        return (bots.find((b) => b.chief && !b.hidden) ?? bots.find((b) => !b.hidden))?.id ?? "";
      },
    });
  }
  ipcMain.handle("slack:status", () => slack.slackStatus());
  ipcMain.handle("slack:set-tokens", (_event, bot: unknown, app: unknown, botId: unknown) => slack.setSlackTokens(bot, app, botId));
  ipcMain.handle("slack:set-agent", (_event, botId: unknown) => slack.setSlackAgent(botId));
  ipcMain.handle("slack:repair", () => slack.repairSlack());
  ipcMain.handle("slack:remove", () => slack.removeSlack());
  ipcMain.handle("slack:reply", (_event, channel: unknown, text: unknown, threadTs: unknown) => slack.slackReply(channel, text, threadTs));
  ipcMain.handle("orgo:set-key", (_event, key: unknown) => orgo.setOrgoKey(key));
  ipcMain.handle("orgo:remove-key", () => orgo.removeOrgoKey());
  ipcMain.handle("orgo:workspace", (_event, id: unknown) => orgo.setOrgoWorkspace(id));
  ipcMain.handle("orgo:create", (_event, input: unknown) => orgo.createComputer(input && typeof input === "object" ? (input as { name?: unknown; size?: unknown }) : {}));
  ipcMain.handle("orgo:action", (_event, id: unknown, action: unknown) => orgo.computerAction(id, action));
  /* ----------------------------------- private desktop (WSL, this PC) */

  privateDesktop.initPrivateDesktop({ dir, log: deps.log });
  ipcMain.handle("private:status", () => privateDesktop.privateStatus());
  ipcMain.handle("private:install-wsl", () => privateDesktop.installWsl());
  ipcMain.handle("private:setup", () => privateDesktop.setupPrivateDesktop());
  ipcMain.handle("private:start", () => privateDesktop.startPrivateDesktop());
  ipcMain.handle("private:stop", () => privateDesktop.stopPrivateDesktop());
  ipcMain.handle("private:remove", () => privateDesktop.removePrivateDesktop());
  ipcMain.handle("private:screenshot", async () => {
    const shot = await privateDesktop.screenshot({ quality: 60, scale: 0.5 });
    return { url: `data:${shot.mediaType};base64,${shot.data}`, width: shot.width, height: shot.height };
  });

  ipcMain.handle("orgo:screenshot", async (_event, id: unknown) => {
    // a small preview for the page (the full-size one is for agents)
    const shot = await orgo.screenshot(id, { quality: 60, scale: 0.5 });
    return { url: `data:${shot.mediaType};base64,${shot.data}`, width: shot.width, height: shot.height };
  });

  /* --------------------------------------------------------- share agent */

  const shareDeps: share.ShareDeps = {
    client: accountClient,
    me: accountUser,
    memoryDir,
    loadLearned,
    readFile: (rel, botId) => deps.files.read(rel, botId),
    writeFile: (rel, content, botId) => {
      deps.files.write(rel, content, botId);
    },
    rootFor: (botId) => deps.files.root(botId),
    appVersion: app.getVersion(),
    leftoversFile: path.join(dir, "share-leftovers.json"),
  };
  ipcMain.handle("share:preview", (_event, payload: share.SharePayload, parts: unknown) => share.preview(shareDeps, payload, parts));
  ipcMain.handle("share:send", (_event, payload: share.SharePayload, parts: unknown, email: unknown) => share.send(shareDeps, payload, parts, email));
  ipcMain.handle("share:list-sent", () => share.listSent(shareDeps));
  ipcMain.handle("share:revoke", (_event, id: unknown) => share.revoke(shareDeps, id));
  ipcMain.handle("share:list-received", () => share.listReceived(shareDeps));
  ipcMain.handle("share:open", (_event, id: unknown) => share.open(shareDeps, id));
  ipcMain.handle("share:respond", (_event, id: unknown, answer: unknown) => share.respond(shareDeps, id, answer));
  const crewDeps = { client: accountClient };
  // the plan counts this month's sends, so first give back any from failed uploads cleaned up late
  ipcMain.handle("crew:plan", async () => {
    await share.retryLeftovers(shareDeps);
    return crew.plan(crewDeps);
  });
  ipcMain.handle("crew:create", (_event, name: unknown) => crew.createCrew(crewDeps, name));
  ipcMain.handle("crew:rename", (_event, name: unknown) => crew.renameCrew(crewDeps, name));
  ipcMain.handle("crew:invite", (_event, email: unknown) => crew.invite(crewDeps, email));
  ipcMain.handle("crew:revoke-invite", (_event, id: unknown) => crew.revokeInvite(crewDeps, id));
  ipcMain.handle("crew:respond", (_event, id: unknown, accept: unknown) => crew.respondInvite(crewDeps, id, accept));
  ipcMain.handle("crew:remove", (_event, userId: unknown) => crew.removeMember(crewDeps, userId));
  ipcMain.handle("crew:activity", (_event, opts: unknown) => crew.activity(crewDeps, opts as never));
  ipcMain.handle("crew:set-rules", (_event, rules: unknown) => crew.setRules(crewDeps, rules));
  ipcMain.handle("crew:leave", () => crew.leave(crewDeps));
  ipcMain.handle("crew:delete", () => crew.deleteCrew(crewDeps));
  ipcMain.handle("share:write-local", (_event, id: unknown, botId: unknown) => share.writeLocal(shareDeps, id, botId));
  // Export an agent to a readable folder / import one back: the same packing as shares, on disk
  ipcMain.handle("agent-file:export", async (event, payload: share.SharePayload, parts: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { title: "Export the agent into which folder?", properties: ["openDirectory", "createDirectory"] as ("openDirectory" | "createDirectory")[] };
    const pick = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (pick.canceled || !pick.filePaths[0]) return null;
    return agentFile.exportAgent(shareDeps, payload, parts, pick.filePaths[0]);
  });
  ipcMain.handle("agent-file:open", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { title: "Import an agent", properties: ["openFile"] as "openFile"[], filters: [{ name: "Clowder agent", extensions: ["json"] }] };
    const pick = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (pick.canceled || !pick.filePaths[0]) return null;
    return agentFile.openExport(pick.filePaths[0]);
  });
  ipcMain.handle("agent-file:write-local", (_event, id: unknown, botId: unknown) => agentFile.writeLocal(shareDeps, id, botId));
  ipcMain.handle("agent-file:reveal", (_event, folder: unknown) => {
    const ok = agentFile.exportedFolder(folder);
    if (ok) void import("electron").then(({ shell }) => shell.openPath(ok));
  });
  // Crew library: the same packing as shares, on the crew's shelf
  ipcMain.handle("library:list", () => library.list(shareDeps));
  ipcMain.handle("library:publish", (_event, payload: share.SharePayload, parts: unknown, entryId: unknown) =>
    library.publish(shareDeps, payload, parts, typeof entryId === "string" ? entryId : null),
  );
  ipcMain.handle("library:open", (_event, id: unknown) => library.open(shareDeps, id));
  ipcMain.handle("library:write-local", (_event, id: unknown, botId: unknown) => library.writeLocal(shareDeps, id, botId));
  ipcMain.handle("library:merge-learned", (_event, id: unknown, botId: unknown) => library.mergeLearned(shareDeps, id, botId));
  ipcMain.handle("library:remove", (_event, id: unknown) => library.remove(shareDeps, id));
  // Crew agents: shared setup, lessons and playbooks kept in sync
  const crewAgentDeps: crewAgents.CrewAgentDeps = { client: accountClient, me: accountUser, userData: dir };
  ipcMain.handle("crewAgents:create", (_event, setup: unknown) => crewAgents.create(crewAgentDeps, setup));
  ipcMain.handle("crewAgents:edit", (_event, id: unknown, patch: unknown, base: unknown) => crewAgents.edit(crewAgentDeps, id, patch, base));
  ipcMain.handle("crewAgents:stop", (_event, id: unknown) => crewAgents.stop(crewAgentDeps, id));
  ipcMain.handle("crewAgents:poll", (_event, links: unknown, opts: unknown) => crewAgents.poll(crewAgentDeps, links, opts));

  initSync({
    dir,
    device: { ...device, kind: worker ? "cloud" : "desktop" },
    appVersion: app.getVersion(),
    getUrl: readUrl,
    // a cloud desktop's first sync runs before it has a local copy: match keys from the pulled entry
    hasSecret: (id, hint) => (worker ? !!workerKey(id, hint) : deps.hasSecret(id)),
    emitStatus: (s) => broadcast("db:status", s),
    emitRemote: (changes) => broadcast("state:remote", changes),
    log: deps.log,
  });

  /* ----------------------------------------------------------- devices */

  const snapshotLists = () =>
    (loadSnapshot() as {
      connections?: { id: string; kind?: string; baseUrl?: string; name?: string }[];
      mcpServers?: { id: string; url?: string }[];
    } | null) ?? {};
  const envKey = (name: string) => (process.env["CLOWDER_KEY_" + name.toUpperCase().replace(/[^A-Z0-9]/g, "_")] ?? "").trim();
  // same rule as the desktop vault: https, or plain http only to this machine
  const httpsOrigin = (raw?: string) => {
    try {
      const u = new URL(String(raw));
      const local = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
      return u.protocol === "https:" || local ? u.origin : null;
    } catch {
      return null;
    }
  };
  const workerKey = (id: string, hint?: { kind?: string; baseUrl?: string; url?: string }): { key: string; origin: string } | null => {
    if (!worker) return null;
    const { connections = [], mcpServers = [] } = snapshotLists();
    const conn = connections.find((c) => c.id === id) ?? (hint?.baseUrl ? { id, kind: hint.kind, baseUrl: hint.baseUrl } : undefined);
    if (conn) {
      const key = envKey(id) || envKey(conn.kind ?? "");
      const origin = httpsOrigin(conn.baseUrl);
      return key && origin ? { key, origin } : null;
    }
    const mcp = mcpServers.find((m) => m.id === id) ?? (hint?.url ? { id, url: hint.url } : undefined);
    if (mcp) {
      const key = envKey(id);
      const origin = httpsOrigin(mcp.url);
      return key && origin ? { key, origin } : null;
    }
    if (id === COMPOSIO_VAULT_ID) {
      const key = envKey("composio");
      const origin = httpsOrigin(COMPOSIO_ORIGIN);
      return key && origin ? { key, origin } : null;
    }
    return null;
  };

  setUnattended(worker);
  // what a cloud desktop may do without asking comes from its host, like its keys
  if (worker) setHostAllows((process.env.CLOWDER_ALLOW ?? "").split(","));
  devices.initDevices({
    dir,
    self: { id: device.id, name: device.name, kind: worker ? "cloud" : "desktop" },
    appVersion: app.getVersion(),
    info: () =>
      worker
        ? {
            accounts: snapshotLists()
              .connections?.filter((c) => c.kind !== "demo" && workerKey(c.id))
              .map((c) => c.name ?? c.kind ?? c.id),
            publicUrl: (process.env.CLOWDER_PUBLIC_URL ?? "").trim().replace(/\/+$/, "") || undefined,
            running: activeRuns().length,
          }
        : { platform: process.platform, running: activeRuns().length },
    onKv: (id, doc) => {
      if (id === "botapi") applyShared(doc);
      // Update all, pressed on another computer (ignored when older than a day)
      else if (id === "update-all" && !worker && Date.now() - Number((doc as { at?: number } | null)?.at ?? 0) < 86_400_000) deps.requestUpdate?.();
    },
    log: deps.log,
  });
  ipcMain.handle("device:self", () => devices.self());
  ipcMain.handle("device:list", () => devices.listDevices());
  ipcMain.handle("device:claim", (_event, job: string, ttl: number) => devices.claim(String(job ?? ""), Number(ttl) || 600));
  ipcMain.handle("device:release", (_event, job: string) => devices.release(String(job ?? "")));
  ipcMain.handle("device:desktop-online", () => devices.desktopOnline());
  ipcMain.handle("device:set", (_event, id: string, patch: { paused?: boolean; revoked?: boolean }) =>
    devices.setDevice(String(id ?? ""), { paused: typeof patch?.paused === "boolean" ? patch.paused : undefined, revoked: typeof patch?.revoked === "boolean" ? patch.revoked : undefined }),
  );
  ipcMain.handle("device:remove", (_event, id: string) => devices.removeDevice(String(id ?? "")));

  /* -------------------------------------------------------------- apps */

  initComposio({
    dir,
    getKey: () => (deps.hasSecret(COMPOSIO_VAULT_ID) ? deps.secretFor(COMPOSIO_VAULT_ID, COMPOSIO_ORIGIN) : ""),
    getConsumerKey: () => (deps.hasSecret(CONNECT_VAULT_ID) ? deps.secretFor(CONNECT_VAULT_ID, CONNECT_ORIGIN) : ""),
    openExternal: deps.openExternal,
    emit: (s) => broadcast("apps:status", s),
    audit: (summary) => record({ kind: "policy", decidedBy: "user", tool: "mcp.composio", summary }),
    log: deps.log,
  });

  /* --------------------------------------------------------- mcp plugins */

  initLocalMcp({ dir, encrypt: deps.encrypt, decrypt: deps.decrypt, log: deps.log });
  ipcMain.handle(
    "mcp:add",
    (_event, payload: { servers: McpServer[]; env?: Record<string, Record<string, string>>; importKeys?: Record<string, string> }) =>
      approveLocal(Array.isArray(payload?.servers) ? payload.servers.slice(0, 50) : [], payload?.env ?? {}, payload?.importKeys ?? {}),
  );
  ipcMain.handle("mcp:test", async (_event, server: McpServer) => {
    clearMcpCache();
    const tools = await listToolsLocal(server);
    return tools.map((t) => t.name);
  });
  ipcMain.handle("mcp:remove", (_event, serverId: string) => {
    clearMcpCache();
    forgetLocal(String(serverId));
  });
  ipcMain.handle("mcp:registry", (_event, query: string) => searchRegistry(String(query ?? "")));
  ipcMain.handle("mcp:import-scan", () => scanImports());

  ipcMain.handle("apps:status", () => appsStatus());
  let externalEvents: ExternalEvents | undefined;
  let eventsError: unknown;
  try { externalEvents = new ExternalEvents({ dir, deviceId: device.id, snapshot: loadSnapshot, files: deps.files, read: readWatchApi }); }
  catch (e) { eventsError = e; deps.log("External event journal could not be opened"); }
  const events = () => { if (!externalEvents) throw Error(`External event storage needs repair: ${eventsError instanceof Error ? eventsError.message : "unavailable"}`); return externalEvents; };
  ipcMain.handle("events:check", (_e, id: string, sig: string) => events().check(id, sig));
  ipcMain.handle("events:test", async (_e, value: unknown) => {
    try {
      const w = parseExternalWatch(value);
      if (w.kind === "file") throw Error("Choose an app to check its connection.");
      const status = await refreshApps();
      const accounts = status.accounts.filter((a) => a.appId === watchApp(w) && a.status === "ACTIVE");
      if (accounts.length !== 1) throw Error(accounts.length ? "Use one active account for this app, then retry." : "No connected account found. Connect this app, then retry.");
      w.accountId = accounts[0].accountId;
      await testWatchRead(w, readWatchApi, AbortSignal.timeout(45_000));
      return { ok: true, message: "Passed · connected with read access." };
    } catch (e) { return { ok: false, message: e instanceof Error ? e.message : "Connection check failed. Retry." }; }
  });
  ipcMain.handle("events:begin", (_e, id: string, sig: string, batch: string, ids: string[]) => events().begin(id, sig, batch, ids));
  ipcMain.handle("events:link", (_e, id: string, sig: string, batch: string, thread: string) => events().link(id, sig, batch, thread));
  ipcMain.handle("events:complete", (_e, id: string, sig: string, batch: string, error?: string) => events().complete(id, sig, batch, error));
  ipcMain.handle("events:resume", (_e, id: string, sig: string) => events().resume(id, sig));
  ipcMain.handle("events:reset", (_e, id: string) => events().reset(id));
  ipcMain.handle("apps:refresh", () => refreshApps());
  ipcMain.handle("apps:set-key", async (_event, key: string) => {
    if (typeof key !== "string" || !key.trim() || key.length > 500) throw new Error("That isn't a Composio API key.");
    const clean = key.trim();
    // ck_… keys belong to Composio Connect (hosted MCP); others are project keys
    const consumer = clean.startsWith("ck_");
    if (consumer) await testConsumerKey(clean);
    else await testKey(clean);
    resetForNewKey();
    deps.removeSecret(consumer ? COMPOSIO_VAULT_ID : CONNECT_VAULT_ID);
    deps.setSecret(consumer ? CONNECT_VAULT_ID : COMPOSIO_VAULT_ID, clean, consumer ? CONNECT_ORIGIN : COMPOSIO_ORIGIN);
    record({ kind: "policy", decidedBy: "user", tool: "mcp.composio", summary: consumer ? "Composio Connect key saved" : "Composio API key saved" });
    return refreshApps();
  });
  ipcMain.handle("apps:remove-key", async () => {
    deps.removeSecret(COMPOSIO_VAULT_ID);
    deps.removeSecret(CONNECT_VAULT_ID);
    resetForNewKey();
    record({ kind: "policy", decidedBy: "user", tool: "mcp.composio", summary: "Composio API key removed" });
    return refreshApps();
  });
  ipcMain.handle("apps:connect", (_event, appId: string) => connectApp(String(appId)));
  ipcMain.handle("apps:cancel", (_event, appId: string) => cancelConnect(String(appId)));
  ipcMain.handle("apps:open-sign-in", (_event, appId: string) => openSignIn(String(appId)));
  ipcMain.handle("apps:copy-sign-in", (_event, appId: string) => {
    if (!deps.copyText) throw new Error("Clipboard isn't available here.");
    deps.copyText(signInLink(String(appId)));
  });
  ipcMain.handle("apps:disconnect", (_event, appId: string) => disconnectApp(String(appId)));

  /* ------------------------------------------------- browser and data */

  const mainWindow = () => deps.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !isTakeoverWindow(w) && !isVoicePillWindow(w) && !isVoiceCaptureWindow(w) && !isOverlayWindow(w));
  initBrowser({ window: mainWindow, emit: (s) => broadcast("browser:state", s), log: deps.log });

  // SOCKS5 proxy for the agents' browser, kept per computer (not synced)
  const proxyFile = path.join(dir, "browser-proxy.json");
  const readProxy = (): string => {
    try {
      return String((JSON.parse(fs.readFileSync(proxyFile, "utf8")) as { rule?: string }).rule ?? "");
    } catch {
      return "";
    }
  };
  void applyProxy(readProxy());
  ipcMain.handle("browser:get-proxy", () => readProxy());
  ipcMain.handle("browser:forget", (_event, key: unknown) => forgetBrowser(key));
  ipcMain.handle("browser:set-proxy", async (_event, raw: unknown) => {
    const rule = typeof raw === "string" ? raw.trim() : "";
    const m = /^socks5h?:\/\/([A-Za-z0-9.-]{1,253}):(\d{1,5})$/i.exec(rule);
    if (rule && (!m || Number(m[2]) < 1 || Number(m[2]) > 65535)) throw new Error("Use the form socks5://host:port, for example socks5://127.0.0.1:1080.");
    const normal = m ? `socks5://${m[1]}:${m[2]}` : "";
    fs.writeFileSync(proxyFile, JSON.stringify({ rule: normal }), { encoding: "utf8", mode: 0o600 });
    await applyProxy(normal);
    deps.log(`browser: proxy ${normal ? "on" : "off"}`);
    return normal;
  });

  // Settings → Storage: what Clowder keeps here, and what can be cleared
  const sizeOf = (p: string, depth = 0): number => {
    try {
      const st = fs.statSync(p);
      if (!st.isDirectory()) return st.size;
      if (depth > 8) return 0;
      return fs.readdirSync(p).reduce((n, f) => n + sizeOf(path.join(p, f), depth + 1), 0);
    } catch {
      return 0;
    }
  };
  const browserDirs = (): string[] => {
    try {
      return fs.readdirSync(path.join(dir, "Partitions")).filter((f) => f.startsWith("clowder-browser")).map((f) => path.join(dir, "Partitions", f));
    } catch {
      return [];
    }
  };
  ipcMain.handle("storage:info", () => [
    { id: "workspace", label: "Your workspace: agents, threads and settings", bytes: sizeOf(path.join(dir, "state.json")) },
    { id: "memory", label: "Agent memory, lessons and playbooks", bytes: sizeOf(path.join(dir, "memory")) },
    { id: "runs", label: "Run history", bytes: sizeOf(path.join(dir, "runs.json")) },
    { id: "audit", label: "Audit log", bytes: sizeOf(path.join(dir, "audit.jsonl")) },
    { id: "browser", label: "Agents' browser data", bytes: browserDirs().reduce((n, d) => n + sizeOf(d), 0) },
    { id: "cache", label: "App cache", bytes: ["Cache", "Code Cache", "GPUCache"].reduce((n, d) => n + sizeOf(path.join(dir, d)), 0) },
  ]);
  ipcMain.handle("storage:clear", async (_event, kind: unknown) => {
    if (kind === "runs") {
      const n = clearFinishedRuns();
      return `Cleared ${n} finished run${n === 1 ? "" : "s"}`;
    }
    if (kind === "browser-cache") {
      await clearBrowserData(dir, "cache");
      return "Browser cache cleared";
    }
    if (kind === "browser-signout") {
      await clearBrowserData(dir, "signout");
      return "Agents signed out of every website";
    }
    throw new Error("Unknown cleanup.");
  });
  initComputer(dir);
  // follow along: a ring on the control before each This PC click (src/host/followAlong.ts)
  if (!worker) setBeforeAct(followControl);
  // the quick box: Ctrl+Alt+K in any app types a request to the Chief of Staff (the renderer turns it on)
  if (!worker) {
    initQuickBox({
      send: (text) => broadcast("quickbox:send", { text }),
      chiefName: () => {
        const bots = (loadSnapshot() as { bots?: { chief?: boolean; hidden?: boolean; name?: string }[] } | null)?.bots;
        const name = bots?.find((b) => b.chief && !b.hidden)?.name;
        return typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : undefined;
      },
    });
    ipcMain.handle("quickbox:set", (_event, on: unknown) => setQuickBox(on === true));
  }
  // This PC: an agent waits while the user is using the computer (banner at the bottom of the screen)
  if (!worker) {
    initTakeoverOverlay({ command: takeoverCommand, onBar: placeVoicePill });
    initTakeover({
      dir,
      onView: showTakeover,
      onStop: (runIds) => runIds.forEach((id) => cancelRun(id)),
      // the key watch: Esc pressed twice stops every run using This PC, and Hey Chief
      onEscTwice: () => {
        escStop({ stopWaiting: () => takeoverCommand("stop"), runIds: screenRunIds, cancel: cancelRun, notify: (stopped) => broadcast("computer:esc-stop", { stopped }) });
        if (pillActive()) stopVoice();
      },
    });
  }
  if (!worker) {
    initVoicePill({
      enabled: () => voiceListenSettings().showPill,
      bannerVisible: takeoverBarVisible,
      onStop: stopVoice,
      onActive: (on) => {
        watchForVoice(on);
        refreshVoiceStatus();
      },
    });
    initVoiceListen({
      dir,
      bundledModels: deps.app.isPackaged
        ? path.join(process.resourcesPath, "voice-models")
        : path.join(deps.app.getAppPath?.() ?? process.cwd(), "build", "voice-models"),
      onStatus: (s) => broadcast("voice-listen:status", s),
      onWake: () => {
        broadcast("voice-listen:wake");
        // load the natural voice while the user is still talking, so the first word isn't held up by it
        if (chiefUsesNatural((loadSnapshot() as { bots?: { chief?: boolean; hidden?: boolean; voice?: string }[] } | null)?.bots)) warmNaturalVoice();
      },
      onPush: () => {
        broadcast("voice-listen:push");
        // as on a wake: the natural voice loads while the user talks
        if (chiefUsesNatural((loadSnapshot() as { bots?: { chief?: boolean; hidden?: boolean; voice?: string }[] } | null)?.bots)) warmNaturalVoice();
      },
      onBarge: () => broadcast("voice-listen:barge"),
      onPartial: (p) => broadcast("voice-listen:partial", p),
      onHeard: (h) => broadcast("voice-listen:heard", h),
      onMissed: (m) => broadcast("voice-listen:missed", m),
      onStop: () => broadcast("voice-listen:stop"),
      setTray: (status) => deps.setVoiceTray?.(voiceControls(status)),
      words: () => {
        const snap = loadSnapshot() as { bots?: { name?: string }[]; apps?: { name?: string }[] } | null;
        const names = (xs?: { name?: string }[]) => (xs ?? []).map((x) => String(x?.name ?? "")).filter(Boolean);
        return { bots: names(snap?.bots), apps: names(snap?.apps) };
      },
      startApps: startAppNames,
      groq: () => groqReady((loadSnapshot() as { connections?: import("../types").ProviderConnection[] } | null)?.connections ?? []),
    });    initNaturalVoice({
      dir: supertonicDir(dir),
      windows: process.platform === "win32",
      onStatus: (s) => broadcast("natural-voice:status", s),
    });
  }
  ipcMain.handle("voice-listen:get", () => ({ settings: voiceListenSettings(), status: voiceListenStatus() }));
  ipcMain.handle("voice-listen:set", (_event, patch: unknown) => {
    const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
    return setVoiceListenSettings({
      ...(typeof p.enabled === "boolean" ? { enabled: p.enabled } : {}),
      ...(typeof p.deviceId === "string" ? { deviceId: p.deviceId } : {}),
      ...(typeof p.deviceLabel === "string" ? { deviceLabel: p.deviceLabel } : {}),
      ...(typeof p.strictness === "string" ? { strictness: p.strictness as import("../lib/voiceCheck").Strictness } : {}), // validated in nextVoiceSettings
      ...(p.repeatBack === "relaxed" || p.repeatBack === "strict" ? { repeatBack: p.repeatBack } : {}),
      ...(typeof p.showPill === "boolean" ? { showPill: p.showPill } : {}),
      ...(typeof p.sounds === "boolean" ? { sounds: p.sounds } : {}),
      ...(p.recognition === "local" || p.recognition === "cloud" ? { recognition: p.recognition } : {}),
      ...(typeof p.wakeWord === "boolean" ? { wakeWord: p.wakeWord } : {}),
      ...(typeof p.pushToTalk === "boolean" ? { pushToTalk: p.pushToTalk } : {}),
      ...(typeof p.pushToTalkKeys === "string" ? { pushToTalkKeys: p.pushToTalkKeys } : {}), // validated in nextVoiceSettings
      ...(typeof p.sayProgress === "boolean" ? { sayProgress: p.sayProgress } : {}),
      ...(typeof p.talkOver === "boolean" ? { talkOver: p.talkOver } : {}),
      ...(typeof p.headStart === "boolean" ? { headStart: p.headStart } : {}),
    });
  });
  // the voice check: train (up to 40 s of speech), cancel training, forget the voiceprint
  ipcMain.handle("voice-listen:enroll", () => enrollVoice());
  ipcMain.handle("voice-listen:enroll-finish", () => finishEnroll());
  ipcMain.handle("voice-listen:enroll-cancel", () => cancelEnroll());
  ipcMain.handle("voice-listen:voiceprint-delete", () => deleteVoiceprint());
  ipcMain.handle("voice-listen:retry", () => retryVoiceDownload());
  // Either menu can stay open across a change of state. Only accept actions
  // still offered for the current phase.
  async function voiceAction(action: VoiceAction) {
    if (worker || !voiceControls(voiceListenStatus()).actions.some((item) => item.action === action)) return;
    if (action === "stop") stopVoice();
    else if (action === "off") await setVoiceListenSettings({ enabled: false });
    else muteVoiceListen(muteValues[action]);
  }
  ipcMain.handle("voice-listen:action", (_event, action: VoiceAction) => voiceAction(action));
  ipcMain.handle("voice-listen:mute", (_event, v: unknown) =>
    muteVoiceListen(v === "forever" || v === "unmute" ? v : typeof v === "number" ? v : "unmute"),
  );
  ipcMain.handle("voice-listen:cancel", () => cancelVoiceDownload());
  // natural voice (Supertonic 3, made on this computer)
  ipcMain.handle("natural-voice:get", () => naturalVoiceStatus());
  ipcMain.handle("natural-voice:download", () => downloadNaturalVoice());
  ipcMain.handle("natural-voice:cancel", () => cancelNaturalVoice());
  ipcMain.handle("natural-voice:remove", () => removeNaturalVoice());
  ipcMain.handle("natural-voice:say", (_event, text: unknown, sid: unknown, id: unknown) =>
    typeof text === "string" && Number.isInteger(sid) && (sid as number) >= 0 && (sid as number) < 10
      ? sayNatural(text.slice(0, 1000), sid as number, Number.isInteger(id) ? (id as number) : undefined)
      : Promise.reject(new Error("Bad speech request.")),
  );
  ipcMain.on("natural-voice:stop", () => cancelNaturalSpeech());
  ipcMain.on("natural-voice:drop", (_event, id: unknown) => {
    if (Number.isInteger(id)) dropNatural(id as number);
  });
  // the page is reading a reply aloud (the wake word is ignored meanwhile), then opens the 8 s follow-up window
  ipcMain.on("voice-listen:speaking", (_event, on: unknown, text: unknown) => setVoiceSpeaking(on === true, typeof text === "string" ? text : undefined));
  ipcMain.on("voice-listen:follow-up", () => openVoiceFollowUp());
  ipcMain.on("voice-listen:pill", (_event, view: unknown) => pillPage(validPillView(view)));
  ipcMain.on("voice-listen:timing", (_event, raw: unknown) => {
    const t = validTiming(raw);
    if (t) recordVoiceTiming(t);
  });
  ipcMain.handle("computer:takeover-get", () => takeoverSettings());
  ipcMain.handle("computer:takeover-set", (_event, v: { resumeAfter?: unknown; watchKeys?: unknown; followAlong?: unknown }) => setTakeoverSettings(v ?? {}));
  ipcMain.handle("computer:trust-get", async () => ({ ...(await accessTrust()), needInput: process.platform === "darwin" && MAC_NEEDS_INPUT_MONITORING }));
  ipcMain.handle("computer:trust-open", async (_event, which: unknown) => {
    const url = which === "accessibility" ? SETTINGS_URLS.accessibility : which === "input" ? SETTINGS_URLS.input : which === "screen" ? SETTINGS_URLS.screen : null;
    if (url) await (await import("electron")).shell.openExternal(url);
  });
  ipcMain.handle("browser:state", (_event, key: string) => browserState(browserKey(key)));
  ipcMain.handle("browser:navigate", (_event, url: string, key: string) => browserNavigate(String(url ?? "").slice(0, 2000), browserKey(key)));
  ipcMain.handle("browser:go", (_event, action: string, key: string) =>
    browserGo(action === "back" || action === "forward" || action === "reload" || action === "stop" ? action : "reload", browserKey(key)),
  );
  ipcMain.handle("browser:control", (_event, on: boolean, key: string) => setUserControl(on === true, browserKey(key)));
  ipcMain.on("browser:bounds", (_event, rect: { x: number; y: number; width: number; height: number } | null, key: string) => {
    const ok = rect && [rect.x, rect.y, rect.width, rect.height].every((n) => typeof n === "number" && Number.isFinite(n));
    browserBounds(ok ? rect : null, browserKey(key));
  });
  ipcMain.handle("host:tool-sizes", () => toolSizes());

  // query_workspace runs in the page: the data lives there, and the page's
  // sandbox can't touch files or the network the way a main-process SQL engine could
  const queries = new Map<string, (text: string) => void>();
  ipcMain.on("data:answer", (_event, id: string, text: string) => {
    const done = queries.get(String(id));
    if (!done) return;
    queries.delete(String(id));
    done(typeof text === "string" ? text.slice(0, 60_000) : "No answer.");
  });
  setWorkspaceQuery(
    (sql) =>
      new Promise((resolve) => {
        const win = mainWindow();
        if (!win) return resolve("The app window isn't open, so workspace data can't be read.");
        const id = randomUUID();
        const timer = setTimeout(() => {
          queries.delete(id);
          resolve("The query took too long.");
        }, 15_000);
        queries.set(id, (text) => {
          clearTimeout(timer);
          resolve(text);
        });
        win.webContents.send("data:query", id, sql);
      }),
  );

  // the Chief's workspace changes (create agent, automation, task…) happen in
  // the page with the same functions its UI uses; main only relays them
  const actions = new Map<string, (res: { ok: boolean; text: string }) => void>();
  ipcMain.on("workspace:answer", (_event, id: string, res: { ok?: boolean; text?: string }) => {
    const done = actions.get(String(id));
    if (!done) return;
    actions.delete(String(id));
    done({ ok: res?.ok === true, text: typeof res?.text === "string" ? res.text.slice(0, 4000) : "No answer." });
  });
  setWorkspaceAction(
    (action, input, botId, threadId) =>
      new Promise((resolve) => {
        const win = mainWindow();
        if (!win) return resolve({ ok: false, text: "The app window isn't open." });
        const id = randomUUID();
        const timer = setTimeout(() => {
          actions.delete(id);
          resolve({ ok: false, text: "The app didn't answer in time." });
        }, 15_000);
        actions.set(id, (res) => {
          clearTimeout(timer);
          resolve(res);
        });
        win.webContents.send("workspace:act", id, action, input, botId, threadId);
      }),
  );

  /* ---------------------------------------------------------- memory */

  memory.initMemory(dir);
  const botIdArg = (v: unknown) => {
    const id = String(v ?? "");
    if (!/^[\w-]{1,80}$/.test(id)) throw new Error("bad agent id");
    return id;
  };
  ipcMain.handle("memory:info", (_event, botId: string) => memory.info(botIdArg(botId)));
  ipcMain.handle("memory:set", (_event, botId: string, content: string) => memory.setCore(botIdArg(botId), String(content ?? "").slice(0, 100_000)));
  ipcMain.handle("memory:undo", (_event, botId: string, versionId: string) => memory.undo(botIdArg(botId), String(versionId ?? "")));
  // nightly memory review: the renderer asks the model, the host applies the plan and keeps one night to undo
  // memoryAfter is the host's own record for undo; the renderer never needs the file's text from it
  const forCard = <T extends { memoryAfter?: string }>(r: T | null) => {
    if (!r) return r;
    const { memoryAfter: _after, ...rest } = r;
    return rest;
  };
  ipcMain.handle("memory:review-apply", (_event, botId: string, plan: unknown, memoryRead: string) => {
    const id = botIdArg(botId);
    try {
      const ids = new Set<string>(learning.isCrewBot(id) ? [] : learning.load(id).lessons.filter((l) => !l.crewId && !l.shared).map((l) => l.id));
      const checked = parseReviewPlan(JSON.stringify(plan ?? null), ids);
      if (!checked) return forCard(recordReviewFailure(id, "The review reply couldn't be read."));
      return forCard(applyReview(id, checked, String(memoryRead ?? "")));
    } catch (err) {
      return forCard(recordReviewFailure(id, err instanceof Error ? err.message : String(err)));
    }
  });
  ipcMain.handle("memory:review-failed", (_event, botId: string, reason: string) => forCard(recordReviewFailure(botIdArg(botId), String(reason ?? "").slice(0, 300) || "The review didn't finish.")));
  ipcMain.handle("memory:review-last", (_event, botId: string) => forCard(lastReview(botIdArg(botId))));
  ipcMain.handle("memory:review-undo", (_event, botId: string, force: unknown) => undoReview(botIdArg(botId), force === true));
  // what agents learned: lessons and playbooks, plus the team's shared ones
  const kindArg = (v: unknown) => (v === "playbook" ? "playbook" : "lesson") as "lesson" | "playbook";
  ipcMain.handle("learning:view", (_event, botId: string) => learning.view(botIdArg(botId)));
  ipcMain.handle("learning:add", (_event, botId: string, input: { lessons?: { text?: string; tags?: string[] }[]; playbook?: { name?: string; when?: string; steps?: string } | null; source?: string }) => {
    const id = botIdArg(botId);
    const source = String(input?.source ?? "finished work").slice(0, 80);
    let saved = 0;
    for (const l of (Array.isArray(input?.lessons) ? input.lessons : []).slice(0, 3)) {
      try {
        const said = learning.addLesson(id, String(l?.text ?? ""), Array.isArray(l?.tags) ? l.tags.map(String) : [], source);
        if (said !== learning.CREW_LESSONS_FULL) saved++;
      } catch {
        /* too short: skip */
      }
    }
    if (input?.playbook) {
      try {
        const said = learning.savePlaybook(id, { name: String(input.playbook.name ?? ""), when: String(input.playbook.when ?? ""), steps: String(input.playbook.steps ?? "") }, source);
        if (said !== learning.CREW_PLAYBOOKS_FULL) saved++;
      } catch {
        /* incomplete: skip */
      }
    }
    return saved;
  });
  ipcMain.handle("learning:remove", (_event, botId: string, kind: string, id: string) => {
    const owner = String(botId) === learning.TEAM ? learning.TEAM : botIdArg(botId);
    return learning.remove(owner, kindArg(kind), String(id ?? ""));
  });
  ipcMain.handle("learning:edit", (_event, botId: string, id: string, patch: { name?: string; when?: string; steps?: string }) =>
    learning.editPlaybook(botIdArg(botId), String(id ?? ""), { name: patch?.name, when: patch?.when, steps: patch?.steps }),
  );
  ipcMain.handle("learning:share", (_event, botId: string, kind: string, id: string, on: boolean) => learning.share(botIdArg(botId), kindArg(kind), String(id ?? ""), on === true));

  // recall_past_work: the page searches its threads, tasks and routine runs
  const recalls = new Map<string, (text: string) => void>();
  ipcMain.on("recall:answer", (_event, id: string, text: string) => {
    const done = recalls.get(String(id));
    if (!done) return;
    recalls.delete(String(id));
    done(typeof text === "string" ? text.slice(0, 30_000) : "Nothing found.");
  });
  setRecall(
    (botId, threadId, query) =>
      new Promise((resolve) => {
        const win = mainWindow();
        if (!win) return resolve("The app window isn't open, so past work can't be searched.");
        const id = randomUUID();
        const timer = setTimeout(() => {
          recalls.delete(id);
          resolve("The search took too long.");
        }, 10_000);
        recalls.set(id, (text) => {
          clearTimeout(timer);
          resolve(text);
        });
        win.webContents.send("recall:search", id, botId, threadId, query);
      }),
  );

  ipcMain.handle("memory:open", (_event, botId: string) => {
    deps.openPath(memory.ensureDir(botIdArg(botId)));
  });

  /* ------------------------------------------------------------ voice */

  initVoice({ secret: (value, url) => value.replace(/vault:([A-Za-z0-9_-]+)/g, (_m, id: string) => deps.secretFor(id, url)) });
  const localSpeech = new LocalSpeech(dir, () => broadcast("meetings:changed", null));
  ipcMain.handle("meetings:local-speech-status", () => localSpeech.status());
  ipcMain.handle("meetings:local-speech-setup", () => localSpeech.setup());
  ipcMain.handle("meetings:local-speech-cancel", () => localSpeech.stop());
  let meetingStore: MeetingStore | undefined;
  let meetingError: unknown;
  try { meetingStore = new MeetingStore({ dir, changed: () => broadcast("meetings:changed", null), transcribe: (c, audio, mime, language, signal) => c.id === LOCAL_SPEECH_ID ? localSpeech.transcribe(audio, language, signal) : transcribe(c, audio, mime, language, signal) }); }
  catch (e) { meetingError = e; deps.log("Meeting storage could not be opened"); }
  const meetings = () => { if (!meetingStore) throw Error(`Meeting storage needs repair: ${meetingError instanceof Error ? meetingError.message : "unavailable"}`); return meetingStore; };
  ipcMain.handle("meetings:list", () => meetings().list());
  ipcMain.handle("meetings:get", (_e, id) => meetings().get(id));
  ipcMain.handle("meetings:create", (_e, title, url) => meetings().create(title, url));
  ipcMain.handle("meetings:recover", (_e, except) => meetings().recover(except));
  ipcMain.handle("meetings:begin", (_e, id) => meetings().begin(id));
  ipcMain.handle("meetings:append", (_e, id, index, start, end, audio, mime, track) => meetings().append(id, index, start, end, audio, mime, track ?? "mixed"));
  ipcMain.handle("meetings:finish", (_e, id, interrupted) => meetings().finish(id, interrupted === true));
  ipcMain.handle("meetings:transcript", (_e, id, text) => meetings().setTranscript(id, text));
  ipcMain.handle("meetings:transcribe", (_e, id, connectionId, language) => {
    if (connectionId === LOCAL_SPEECH_ID) return meetings().transcribe(id, { id: LOCAL_SPEECH_ID, kind: "custom", name: "faster-whisper", baseUrl: "", models: [], enabled: true, hasKey: false, createdAt: 0 }, typeof language === "string" ? language : "");
    const connections = (loadSnapshot() as { connections?: import("../types").ProviderConnection[] } | null)?.connections ?? [];
    const c = connections.find((c) => c.id === connectionId && c.enabled && c.hasKey && ["openrouter", "groq", "openai"].includes(c.kind));
    if (!c) throw Error("Connect OpenRouter, OpenAI or Groq for transcription in AI providers.");
    return meetings().transcribe(id, c, typeof language === "string" ? language : "");
  });
  ipcMain.handle("meetings:cancel-transcription", (_e, id) => meetings().cancelTranscription(id));
  ipcMain.handle("meetings:summary-run", (_e, id, revision, thread) => meetings().summaryRun(id, revision, thread));
  ipcMain.handle("meetings:summary", (_e, id, revision, thread, reply, value, error) => meetings().saveSummary(id, revision, thread, reply, value, error));
  ipcMain.handle("meetings:edit-turn", (_e, id, revision, ids, text) => meetings().editTurn(id, revision, ids, text));
  ipcMain.handle("meetings:update", (_e, id, patch) => meetings().update(id, patch));
  ipcMain.handle("meetings:ask-run", (_e, id, revision, thread) => meetings().askRun(id, revision, thread));
  ipcMain.handle("meetings:remove", (_e, id) => meetings().remove(id));
  ipcMain.handle("meetings:open", (_e, url) => { const link = meetingUrl(url); if (!link) throw Error("Enter a meeting link first."); return deps.openExternal(link); });
  ipcMain.handle("voice:transcribe", (_event, connection, audio: string, mime: string, lang: string) =>
    transcribe(connection, String(audio ?? ""), String(mime ?? ""), String(lang ?? "")),
  );

  /* --------------------------------------------- bot api and webhooks */

  // the page answers: an agent replies to an API message, an automation runs for a hook
  const pageCalls = new Map<string, (res: { ok: boolean; text: string; retryAfter?: number }) => void>();
  ipcMain.on("botapi:answer", (_event, id: string, res: { ok?: boolean; text?: string; retryAfter?: number }) => {
    const done = pageCalls.get(String(id));
    if (!done) return;
    pageCalls.delete(String(id));
    const retryAfter = typeof res?.retryAfter === "number" && Number.isFinite(res.retryAfter) && res.retryAfter > 0 ? Math.ceil(res.retryAfter) : undefined;
    done({ ok: res?.ok === true, text: typeof res?.text === "string" ? res.text.slice(0, 100_000) : "", ...(retryAfter ? { retryAfter } : {}) });
  });
  const askPage = (channel: string, args: unknown[], timeoutMs: number) =>
    new Promise<{ ok: boolean; text: string; retryAfter?: number }>((resolve) => {
      const win = mainWindow();
      if (!win) return resolve({ ok: false, text: "Clowder's window isn't open." });
      const id = randomUUID();
      const timer = setTimeout(() => {
        pageCalls.delete(id);
        resolve({ ok: false, text: "Timed out." });
      }, timeoutMs);
      pageCalls.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      win.webContents.send(channel, id, ...args);
    });
  initBotApi({
    dir,
    ask: async (botId, text) => {
      const r = await askPage("botapi:ask", [botId, text], 180_000);
      if (!r.ok && r.retryAfter) throw new BotApiWait(r.text, r.retryAfter);
      if (!r.ok) throw new Error(r.text || "The agent couldn't answer.");
      return r.text;
    },
    hook: async (automationId, payload) => (await askPage("botapi:hook", [automationId, payload], 15_000)).ok,
    audit: (summary) => record({ kind: "policy", decidedBy: "system", summary }),
    log: deps.log,
    publicPort: worker ? Number(process.env.PORT) || 8080 : undefined,
    publicHost: worker ? publicHostName(process.env.CLOWDER_PUBLIC_URL) : undefined,
    onShare: (shared) => devices.putKv("botapi", shared),
  });
  ipcMain.handle("botapi:status", () => apiStatus());

  // outgoing events: signed POSTs to other apps when something happens here (desktops only:
  // a cloud desktop has no vault to keep the signing secrets in)
  let outgoing: OutgoingEvents | null = null;
  if (!worker) {
    try {
      outgoing = new OutgoingEvents({ dir, setSecret: deps.setSecret, removeSecret: deps.removeSecret, secretFor: deps.secretFor, log: deps.log });
    } catch (error) {
      deps.log(`outgoing events: couldn't start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const needOutgoing = () => {
    if (!outgoing) throw new Error("Outgoing events work in the desktop app.");
    return outgoing;
  };
  ipcMain.handle("outgoing:list", () => outgoing?.list() ?? []);
  ipcMain.handle("outgoing:add", (_event, input: unknown) => {
    const added = needOutgoing().add((input && typeof input === "object" ? input : {}) as Record<string, unknown>);
    record({ kind: "policy", decidedBy: "user", summary: `Outgoing events endpoint added for ${added.endpoint.display}` });
    return added;
  });
  ipcMain.handle("outgoing:update", (_event, id: unknown, patch: unknown) => needOutgoing().update(String(id ?? ""), (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>));
  ipcMain.handle("outgoing:remove", (_event, id: unknown) => {
    const gone = outgoing?.list().find((e) => e.id === String(id ?? ""));
    const list = needOutgoing().remove(String(id ?? ""));
    if (gone) record({ kind: "policy", decidedBy: "user", summary: `Outgoing events endpoint removed for ${gone.display}` });
    return list;
  });
  ipcMain.handle("outgoing:test", (_event, id: unknown) => needOutgoing().sendTest(String(id ?? "")));
  /* ------------------------------------------- outside agents (MCP) */

  // Claude Code, Claude desktop or Codex reach the running app through `Clowder --mcp-server`.
  // The page runs each allowed tool against its state (the data lives there), like the Bot API.
  const outsideCalls = new Map<string, (r: { ok: boolean; text: string; data?: unknown }) => void>();
  ipcMain.on("outside:answer", (_event, id: unknown, r: { ok?: unknown; text?: unknown; data?: unknown }) => {
    const done = outsideCalls.get(String(id));
    if (!done) return;
    outsideCalls.delete(String(id));
    let data: unknown;
    try {
      // plain data only, and not too much of it
      data = r?.data === undefined ? undefined : JSON.parse(JSON.stringify(r.data).slice(0, 200_000));
    } catch {
      data = undefined;
    }
    done({ ok: r?.ok === true, text: typeof r?.text === "string" ? r.text.slice(0, 100_000) : "", ...(data !== undefined ? { data } : {}) });
  });
  const outside = worker
    ? null
    : new OutsideAgents({
        dir,
        log: deps.log,
        audit: (summary) => record({ kind: "policy", decidedBy: "user", summary }),
        onActivity: (entry) => broadcast("outside:activity", entry),
        askPage: (tool, args, client) =>
          new Promise((resolve) => {
            const win = mainWindow();
            if (!win) return resolve({ ok: false, text: "Clowder's window isn't open." });
            const id = randomUUID();
            const timer = setTimeout(() => {
              outsideCalls.delete(id);
              resolve({ ok: false, text: "Clowder didn't answer in time." });
            }, 20_000);
            outsideCalls.set(id, (r) => {
              clearTimeout(timer);
              resolve(r);
            });
            win.webContents.send("outside:call", id, tool, args, client);
          }),
      });
  void outside?.init();
  const needOutside = () => {
    if (!outside) throw new Error("Outside agents work in the desktop app.");
    return outside;
  };
  ipcMain.handle("outside:status", () => outside?.status() ?? { enabled: false, running: false, port: 0 });
  ipcMain.handle("outside:enable", (_event, on: unknown) => needOutside().setEnabled(on === true));
  ipcMain.handle("outside:rotate", () => needOutside().rotate());
  ipcMain.handle("outside:activity", () => outside?.activity() ?? []);
  // The stdio server is copied out of the app into userData (like the ACP bridge), so Clowder's own
  // executable can run it as plain Node with ELECTRON_RUN_AS_NODE, packaged or not, and an update
  // refreshes it. (Electron's main process has no usable stdin on Windows, so a bare
  // `Clowder --mcp-server` can't serve stdio there; the entries don't rely on it.)
  const outsideScript = (): string => {
    const target = path.join(dir, "outside-mcp.cjs");
    const source = fs.readFileSync(path.join(app.getAppPath?.() ?? process.cwd(), "electron", "outside-mcp.cjs"), "utf8");
    let current = "";
    try {
      current = fs.readFileSync(target, "utf8");
    } catch {
      /* not written yet */
    }
    if (current !== source) fs.writeFileSync(target, source, { encoding: "utf8", mode: 0o600 });
    // owner-only even if it was already there (the mode above only applies to a new file);
    // on Windows the %APPDATA% folder's ACL is what keeps it private
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      /* Windows */
    }
    return target;
  };
  if (!worker) {
    try {
      outsideScript();
    } catch (error) {
      deps.log(`outside agents: couldn't write the MCP server script: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // the entry other apps get: how to start our stdio server, never a token
  const installDeps = (): InstallDeps => ({
    home: os.homedir(),
    platform: process.platform,
    appData: process.env.APPDATA,
    localAppData: process.env.LOCALAPPDATA,
    entry: { command: process.execPath, args: [outsideScript(), `--user-data=${dir}`], env: { ELECTRON_RUN_AS_NODE: "1", CLOWDER_MCP_ENTRY: "1" } },
    findClaude: () => findClaudeOnPath(),
  });
  const targetArg = (v: unknown): InstallTarget => {
    if (!INSTALL_TARGETS.includes(v as InstallTarget)) throw new Error("Unknown app.");
    return v as InstallTarget;
  };
  ipcMain.handle("outside:install-preview", (_event, target: unknown) => {
    needOutside();
    return planInstall(targetArg(target), installDeps());
  });
  ipcMain.handle("outside:install-apply", async (_event, target: unknown, fingerprint: unknown) => {
    needOutside();
    const t = targetArg(target);
    const r = await applyInstall(t, String(fingerprint ?? ""), installDeps());
    record({ kind: "policy", decidedBy: "user", summary: r.state === "added" ? `Clowder's MCP server added to ${t}` : `Clowder's MCP server was already in ${t}; nothing changed` });
    return r;
  });

  // the page raises events where they happen; a failure here never reaches the run
  ipcMain.on("outgoing:raise", (_event, type: unknown, data: unknown) => {
    try {
      if (typeof type !== "string" || !data || typeof data !== "object" || Array.isArray(data)) return;
      outgoing?.raise(type, data as Record<string, unknown>);
    } catch (error) {
      deps.log(`outgoing events: couldn't queue ${String(type).slice(0, 40)}: ${error instanceof Error ? error.message : "error"}`);
    }
  });

  /* ------------------------------------------- phone monitoring relay */

  // a phone follows this desktop through Supabase; the page builds the redacted snapshot and applies
  // the phone's commands, this process does all the network traffic (desktops only, while signed in)
  if (!worker) {
    mobile = createRelay({
      client: () => accountClient() as unknown as RelayClient | null,
      userId: () => accountUser()?.id ?? null,
      desktopId: () => devices.self().id,
      relayUrl: accountUrl,
      sendCommand: (cmd) => mainWindow()?.webContents.send("mobile:command", cmd),
      sendPairing: (p) => broadcast("mobile:pairing", p),
      log: deps.log,
    });
    mobile.refresh();
  }
  ipcMain.handle("mobile:pair-start", () => mobile?.pairStart() ?? { ok: false, reason: "signed-out" });
  ipcMain.handle("mobile:pair-decide", (_event, id: string, approve: boolean) => mobile?.pairDecide(String(id ?? ""), approve === true));
  ipcMain.handle("mobile:devices", () => mobile?.devices() ?? []);
  ipcMain.handle("mobile:unpair", (_event, id: string) => mobile?.unpair(String(id ?? "")));
  ipcMain.on("mobile:publish", (_event, snapshot: MobileSnapshot, events: MobileEvent[]) => {
    if (!snapshot || typeof snapshot !== "object" || snapshot.v !== 1) return;
    mobile?.publish(snapshot, Array.isArray(events) ? events : []);
  });
  ipcMain.on("mobile:finish", (_event, id: string, r: CommandResult) => mobile?.finish(String(id ?? ""), r));
  ipcMain.on("mobile:ready", () => mobile?.pageReady());
  ipcMain.on("mobile:unready", () => mobile?.pageGone());
  ipcMain.handle("botapi:enable", async (_event, on: boolean, port?: number) => {
    const status = await setApiEnabled(on === true, port === undefined || port === null ? undefined : Number(port));
    // Tailscale follows the Bot API: off, or moved to another port
    await tailscale.syncTailscale(status);
    return status;
  });

  // reach this computer's Bot API from your other devices, over your tailnet (desktops only)
  if (!worker) {
    tailscale.initTailscale({ dir, log: deps.log, audit: (summary) => record({ kind: "policy", decidedBy: "user", summary }) });
    // the Bot API starts in the background; check once it has had a moment
    setTimeout(() => void tailscale.syncTailscale(apiStatus()), 4000);
  }
  ipcMain.handle("tailscale:status", () => tailscale.tailscaleStatus(apiStatus().port));
  ipcMain.handle("tailscale:publish", (_event, on: unknown) => tailscale.setPublish(on === true, apiStatus()));

  // your own computers on the tailnet, as a place agents work (over Tailscale SSH)
  remoteComputer.initRemoteComputers({ dir });
  ipcMain.handle("tailnet:machines", async () => {
    const [st, peers] = await Promise.all([tailscale.tailscaleStatus(apiStatus().port), tailscale.tailnetPeers()]);
    return { state: st.state, machines: peers.map(({ hostKeys: _keys, ...p }) => p) };
  });
  ipcMain.handle("tailnet:test", (_event, host: unknown, user: unknown) => remoteComputer.testRemote(user, host));
  ipcMain.handle("botapi:new-key", (_event, botId: string) => newKey(String(botId)));
  ipcMain.handle("botapi:revoke-key", (_event, botId: string) => revokeKey(String(botId)));
  ipcMain.handle("botapi:new-hook", (_event, automationId: string) => newHook(String(automationId)));
  ipcMain.handle("botapi:remove-hooks", (_event, automationId: string) => removeHooksFor(String(automationId)));

  /* --------------------------------------------------- notifications */

  // a system notification; clicking it brings the app back on that thread
  ipcMain.handle("notify:show", (_event, n: { title?: string; body?: string; threadId?: string; silent?: boolean }) => {
    if (!Notification.isSupported()) return false;
    const note = new Notification({
      title: String(n?.title ?? "Clowder").slice(0, 120),
      body: String(n?.body ?? "").slice(0, 300),
      silent: n?.silent !== false,
    });
    note.on("click", () => {
      const win = mainWindow();
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (n?.threadId) win.webContents.send("notify:open", String(n.threadId));
    });
    note.show();
    return true;
  });

  /* ------------------------------------------------------------- state */

  ipcMain.on("state:load", (event) => {
    event.returnValue = loadSnapshot();
  });
  ipcMain.on("state:save", (_event, snapshot: unknown) => {
    if (snapshot && typeof snapshot === "object") saveSnapshot(snapshot as Record<string, unknown>);
  });
  ipcMain.on("state:flush", (event, snapshot: unknown) => {
    if (snapshot && typeof snapshot === "object") saveSnapshot(snapshot as Record<string, unknown>);
    flushSnapshot();
    event.returnValue = true;
  });

  /* -------------------------------------------------------------- runs */

  // Runs outlive the page: a reload reattaches (host:attach) instead of
  // cancelling, and events go to every window so whichever one is open
  // keeps the reply current.
  initEngine(dir, (e: HostEvent) => broadcast("host:event", e));

  ipcMain.handle("host:run", (_event, req: RunRequest) => startRun(req, deps.files));
  ipcMain.handle("host:attach", () => attachRuns());
  ipcMain.handle("host:ack", (_event, runId: string) => ackRun(String(runId)));
  ipcMain.handle("host:cancel", (_event, runId: string) => cancelRun(String(runId)));
  // a run the page forced off after it ignored Stop: aborted, its CLI session ended, and dropped from the saved runs
  ipcMain.handle("host:forget", (_event, runId: string) => forgetRun(String(runId)));
  // voice head start: the words are final, so a held run may act
  ipcMain.handle("host:release", (_event, runId: string) => releaseHold(String(runId)));
  ipcMain.handle("host:approve", (_event, approvalId: string, ok: boolean, scope?: unknown) => resolveApproval(String(approvalId), ok === true, scope === "window" || scope === "mine" ? scope : undefined));
  // how much agents may do in one thread without asking (Full / Semi-governed / Ask each time / No access)
  ipcMain.handle("host:access", (_event, approvalId: unknown, level: unknown) => resolveAccess(String(approvalId), level));
  ipcMain.handle("host:thread-access", (_event, threadId: unknown) => threadAccess(String(threadId)) ?? null);
  ipcMain.handle("host:set-thread-access", (_event, threadId: unknown, level: unknown) => setThreadAccess(String(threadId), level === null ? null : (level as never)) ?? null);
  ipcMain.handle("host:runs", () => activeRuns());
  ipcMain.handle("host:complete", (_event, req) => complete(req));

  /* -------------------------------------------------------- permissions */

  ipcMain.handle("perm:list", () => listRules());
  ipcMain.handle("perm:set", (_event, agentId: string, tool: string, decision: Decision | null) => {
    if (decision !== null && !DECISIONS.has(decision)) throw new Error("invalid decision");
    return setRule(String(agentId).slice(0, 80), String(tool).slice(0, 120), decision);
  });
  // Your domains and numbers: the outbound check never holds a step for these (src/host/outboundMine.ts)
  ipcMain.handle("perm:mine", () => outboundMineLines());
  ipcMain.handle("perm:set-mine", (_event, lines: unknown) => setOutboundMine(lines));

  /* -------------------------------------------------------------- audit */

  ipcMain.handle("audit:list", (_event, limit?: number) => recentEvents(Math.min(Math.max(Number(limit) || 200, 1), 500)));
  ipcMain.handle("audit:verify", () => verifyChain());
  ipcMain.handle("audit:path", () => auditPath());
  // "Hey Chief" requests and spoken approvals: text only, never audio
  ipcMain.handle("audit:voice", (_event, e: unknown) => {
    const v = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const outcome = v.outcome === "ok" || v.outcome === "denied" || v.outcome === "started" ? v.outcome : undefined;
    if (typeof v.threadId !== "string" || typeof v.summary !== "string" || !outcome) return;
    record({ kind: "voice", source: "voice", threadId: v.threadId, decidedBy: "user", outcome, summary: v.summary.slice(0, 400) });
  });

  /* ----------------------------------------------------------- database */

  ipcMain.handle("db:status", () => getStatus());
  ipcMain.handle("db:configure", async (_event, url: string) => {
    if (typeof url !== "string" || url.length > 2000) throw new Error("That isn't a connection string.");
    const result = await testUrl(url.trim());
    writeUrl(url.trim());
    record({ kind: "db", decidedBy: "user", outcome: "ok", summary: `Database connected: ${result.label} (TLS ${result.tls}, schema v${result.version})` });
    return syncNow();
  });
  ipcMain.handle("db:disconnect", async () => {
    writeUrl(null);
    await disconnect();
    record({ kind: "db", decidedBy: "user", outcome: "ok", summary: "Database disconnected; local copy kept" });
    return getStatus();
  });
  ipcMain.handle("db:sync", () => syncNow());
  ipcMain.handle("db:confirm-deletes", () => confirmDeletes());

  app.on("before-quit", () => {
    meetingStore?.stop();
    localSpeech.stop();
    externalEvents?.stop();
    // end runs as "interrupted" rather than leaving them "unknown"
    cancelAll();
    stopAccount();
    stopChatGPT();
    stopAllAcp();
    stopAllLocal();
    stopComputer();
    stopTakeover();
    stopVoiceListen();
    destroyVoicePill();
    destroyTakeoverOverlay();
    destroySpotlight();
    destroyQuickBox();
    privateDesktop.stopPrivateDesktopNow();
    stopBotApi();
    outgoing?.stop();
    outside?.stop();
    mobile?.stop();
    devices.stopDevices();
    void stopSync();
  });

  return {
    workerKey,
    legacyAddress: (id) => {
      const snap = loadSnapshot() as {
        connections?: { id: string; baseUrl?: string }[];
        mcpServers?: { id: string; url?: string }[];
      } | null;
      const connection = snap?.connections?.find((c) => c.id === id);
      if (connection?.baseUrl) return connection.baseUrl;
      return snap?.mcpServers?.find((m) => m.id === id)?.url ?? null;
    },
    audit: (summary) => {
      record({ kind: "policy", decidedBy: "system", summary });
    },
    voiceAction,
    stopVoiceListen: () => {
      if (worker) return;
      stopVoiceListen();
      destroyVoicePill();
      // the main window closed: helper windows would keep the app alive
      destroySpotlight();
      destroyQuickBox();
    },
    resumeVoiceListen: () => (worker ? undefined : resumeVoiceListen()),
  };
}

/** The host name of a cloud desktop's public address (CLOWDER_PUBLIC_URL), for the Bot API's Host check. */
function publicHostName(url: string | undefined): string | undefined {
  try {
    return url?.trim() ? new URL(url.trim()).hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

function loadDevice(dir: string): { id: string; name: string } {
  const file = path.join(dir, "device.json");
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { id?: string; name?: string };
    if (saved.id) return { id: saved.id, name: saved.name ?? os.hostname() };
  } catch {
    /* first run */
  }
  const device = { id: randomUUID(), name: os.hostname() };
  try {
    fs.writeFileSync(file, JSON.stringify(device), "utf8");
  } catch {
    /* read-only profile: a fresh id each run is still correct, just noisier */
  }
  return device;
}
