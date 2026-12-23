import type {
  AuditEvent,
  DbStatus,
  Decision,
  HostEvent,
  PolicyRule,
  RemoteChange,
  RunInfo,
  RunRequest,
  RunSnapshot,
  PluginCandidate,
} from "./host/protocol";
import type { VoiceHeard, VoiceListenSettings, VoiceListenStatus, VoiceMissed, VoicePartial } from "./lib/voiceListen";
import type { CreditsStatus, CrewEvent, CrewPlan, CrewRules } from "./lib/crew";
import type { AgentPayload, SharePart, ShareSummary } from "./lib/agentSnapshot";
import type { LocalWriteResult, OpenedShare, ReceivedShare } from "./host/share";
import type { LibraryEntry } from "./host/library";
import type { OrgoComputer, OrgoSize, OrgoStatus } from "./host/orgo";
import type { SlackRequest, SlackStatus } from "./host/slackChannel";
import type { PrivateStatus } from "./host/privateDesktop";
import type { TailnetPeer, TailscaleStatus } from "./host/tailscale";
import type { CrewAgentPoll, McpServer, ModelEntry, ProviderConnection } from "./types";
import type { ChatGPTStatus } from "./host/chatgpt";
import type { PlanSignal } from "./lib/planShare";
import type { AppsStatus } from "./host/composio";
import type { ExternalBatch, ExternalWatchStatus } from "./lib/externalEvents";
import type { ServiceKey as ServiceKeyInfo } from "./host/serviceKeys";

export {};

export interface NetRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface DeviceSelf {
  id: string;
  name: string;
  kind: "desktop" | "cloud";
  paused: boolean;
  revoked: boolean;
}

/** This computer as the always-on home (Devices). */
export interface AlwaysOnState {
  on: boolean;
  /** opening at sign-in works (the installed app) */
  loginItem: boolean;
  onBattery: boolean;
  /** kept awake right now (on and plugged in) */
  awake: boolean;
}

export interface DeviceRow {
  id: string;
  name: string;
  kind: "desktop" | "cloud";
  appVersion: string | null;
  lastSeen: number;
  online: boolean;
  paused: boolean;
  revoked: boolean;
  /** cloud: { accounts?: string[]; publicUrl?: string; running?: number } */
  info: { accounts?: string[]; publicUrl?: string; running?: number; platform?: string };
  self: boolean;
}

export interface LearnedLesson {
  id: string;
  text: string;
  tags: string[];
  at: number;
  source: string;
  uses: number;
  shared?: boolean;
  crewId?: string;
}

/** What the last nightly memory review did (mirrors src/host/nightlyReview.ts, without the host-only memoryAfter). */
export interface ReviewResult {
  at: number;
  summary: string;
  counts: { facts: number; merged: number; removed: number; promoted: number; rewrote: boolean };
  changes: string[];
  failed?: string;
  snapshot?: boolean;
  snapshotAt?: number;
}

export interface LearnedPlaybook {
  id: string;
  name: string;
  when: string;
  steps: string;
  at: number;
  source: string;
  uses: number;
  lastUsed?: number;
  shared?: boolean;
}

export interface LearnedView {
  lessons: LearnedLesson[];
  playbooks: LearnedPlaybook[];
  team: { lessons: LearnedLesson[]; playbooks: LearnedPlaybook[] };
}

export interface BotApiStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  error?: string;
  bots: string[];
  hooks: { hookId: string; automationId: string }[];
}

export type OutgoingEventType = "run.finished" | "approval.needed" | "task.changed" | "automation.failed";

/** One outgoing-events endpoint as the page sees it: host and path only, never the secret. */
export interface OutgoingEndpoint {
  id: string;
  display: string;
  events: OutgoingEventType[];
  includeResult: boolean;
  enabled: boolean;
  createdAt: number;
  pending: number;
  /** newest first, at most 50 */
  log: { at: number; event: string; eventId: string; status: "delivered" | "retrying" | "dropped" | "failed"; attempts: number; note?: string }[];
}

export interface OutsideStatus {
  enabled: boolean;
  running: boolean;
  port: number;
}

export interface OutsideActivity {
  at: number;
  tool: string;
  args: string;
  result: "ok" | "failed" | "refused";
  note?: string;
  client?: string;
}

export type OutsideInstallTarget = "claude-code" | "claude-desktop" | "codex";

export interface OutsideInstallPlan {
  target: OutsideInstallTarget;
  preview: string;
  state: "ready" | "already" | "added" | "refused";
  reason?: string;
  fingerprint: string;
}

/** A share this user sent (Share agent). */
export interface SentShare {
  id: string;
  recipient_email: string;
  agent_name: string;
  summary: ShareSummary;
  size_bytes: number;
  status: "pending" | "accepted" | "declined" | "revoked";
  created_at: string;
  responded_at: string | null;
}

export type { LibraryEntry, LocalWriteResult, OpenedShare, ReceivedShare };
export type { OrgoComputer, OrgoSize, OrgoStatus, PrivateStatus, TailscaleStatus };
/** the other machines on the tailnet (without their SSH host keys) */
export interface TailnetMachines {
  state: TailscaleStatus["state"];
  machines: Omit<TailnetPeer, "hostKeys">[];
}

/** The Clowder account (Google sign-in). The session token never reaches the page. */
export interface AccountUser {
  id: string;
  email: string;
  name: string;
  /** data: URL */
  avatar?: string;
}

export interface AccountStatus {
  /** false when this build has no account server: no sign-in required */
  configured: boolean;
  user: AccountUser | null;
  signingIn: boolean;
  /** the Google sign-in page, while waiting: to paste into a browser if none opened */
  link?: string;
  error?: string;
}

export interface MemoryInfo {
  path: string;
  content: string;
  lines: number;
  bytes: number;
  loadLines: number;
  maxBytes: number;
  topics: string[];
  versions: { id: string; file: string; why: string; at: string }[];
}

export interface AgentBrowserState {
  key: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  userControl: boolean;
}

export interface UpdateState {
  phase: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error";
  /** this copy's version */
  current: string;
  enabled: boolean;
  /** the portable exe: it updates by swapping its own file and relaunching */
  portable: boolean;
  reason?: string;
  version?: string;
  notes?: string;
  date?: string;
  downloadUrl?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  error?: string;
  checkedAt?: number;
}

/** This PC take-over settings (Screen tab) */
export interface TakeoverSettings {
  resumeAfter: 0 | 3 | 5 | 10;
  /** the key watch: notice that a key was pressed (never which one) while agents use this PC */
  watchKeys: boolean;
  /** false when this PC couldn't set up the key watch */
  keysAvailable: boolean;
  /** a ring on the control before each click, and the pointer gliding in vision mode; "off" acts at once */
  followAlong: "off" | "normal" | "slow";
}

export interface NetResponseMeta {
  status: number;
  statusText: string;
  headers: Record<string, string>;
}

declare global {
  /** package.json version, injected at build time by vite.config.ts */
  const __APP_VERSION__: string;

  interface Window {
    desktop?: {
      platform: "darwin" | "win32" | "linux" | "browser";
      /** this copy is a cloud desktop (headless worker) */
      worker?: boolean;
      meetings?: {
        localSpeechStatus(): Promise<import("./lib/localSpeech").LocalSpeechStatus>;
        setupLocalSpeech(): Promise<import("./lib/localSpeech").LocalSpeechStatus>;
        cancelLocalSpeechSetup(): Promise<void>;
        list(): Promise<import("./lib/meetings").Meeting[]>;
        get(id: string): Promise<import("./lib/meetings").Meeting>;
        create(title: string, url: string): Promise<import("./lib/meetings").Meeting>;
        recover(except?: string): Promise<void>;
        armCapture(computerAudio: boolean): Promise<void>;
        captureDone(): Promise<void>;
        onRequestStop(fn: () => void): () => void;
        begin(id: string): Promise<import("./lib/meetings").Meeting>;
        append(id: string, index: number, start: number, end: number, audio: string, mime: string, track?: import("./lib/meetings").MeetingTrack): Promise<import("./lib/meetings").Meeting>;
        finish(id: string, interrupted?: boolean): Promise<import("./lib/meetings").Meeting>;
        setTranscript(id: string, text: string): Promise<import("./lib/meetings").Meeting>;
        editTurn(id: string, revision: number, ids: string[], text: string): Promise<import("./lib/meetings").Meeting>;
        update(id: string, patch: { title?: string; notes?: string; speakers?: Record<string, string> }): Promise<import("./lib/meetings").Meeting>;
        askRun(id: string, revision: number, threadId: string): Promise<import("./lib/meetings").Meeting>;
        transcribe(id: string, connectionId: string, language?: string): Promise<import("./lib/meetings").Meeting>;
        cancelTranscription(id: string): Promise<void>;
        summaryRun(id: string, revision: number, threadId: string): Promise<import("./lib/meetings").Meeting>;
        saveSummary(id: string, revision: number, threadId: string, replyId: string, value?: import("./lib/meetings").MeetingSummary, error?: string): Promise<import("./lib/meetings").Meeting>;
        remove(id: string): Promise<void>;
        open(url: string): Promise<void>;
        onChanged(fn: () => void): () => void;
      };
      events?: {
        test(watch: import("./types").ExternalWatch): Promise<{ ok: boolean; message: string }>;
        check(id: string, sig: string): Promise<ExternalWatchStatus>;
        begin(id: string, sig: string, batch: string, ids: string[]): Promise<ExternalBatch | null>;
        link(id: string, sig: string, batch: string, thread: string): Promise<void>;
        complete(id: string, sig: string, batch: string, error?: string): Promise<void>;
        resume(id: string, sig: string): Promise<void>;
        reset(id: string): Promise<void>;
      };
      device?: {
        self: () => Promise<DeviceSelf>;
        list: () => Promise<DeviceRow[]>;
        claim: (job: string, ttlSeconds: number) => Promise<boolean>;
        release: (job: string) => Promise<void>;
        desktopOnline: () => Promise<boolean>;
        set: (id: string, patch: { paused?: boolean; revoked?: boolean }) => Promise<DeviceRow[]>;
        remove: (id: string) => Promise<DeviceRow[]>;
        updateAll?: () => Promise<boolean>;
      };
      cloud?: {
        /** write the setup files into a new folder the user picks; the folder, or null if cancelled */
        saveKit: (files: Record<string, string>) => Promise<string | null>;
      };
      minimize: () => Promise<void>;
      toggleMaximize: () => Promise<boolean>;
      close: () => Promise<void>;
      isMaximized: () => Promise<boolean>;
      onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
      /** provider HTTP goes through the main process: no CORS, keys stay there */
      net?: {
        start: (id: string, req: NetRequest) => Promise<NetResponseMeta>;
        abort: (id: string) => Promise<void>;
        onChunk: (cb: (id: string, chunk: Uint8Array) => void) => () => void;
        onEnd: (cb: (id: string) => void) => () => void;
        onError: (cb: (id: string, message: string) => void) => () => void;
      };
      vault?: {
        set: (id: string, key: string, forUrl: string) => Promise<{ encrypted: boolean }>;
        remove: (id: string) => Promise<void>;
        list: () => Promise<string[]>;
        status: () => Promise<{ encrypted: boolean; path: string }>;
      };
      serviceKeys?: {
        list: () => Promise<ServiceKeyInfo[]>;
        add: (input: { name: string; url: string; key: string; header?: string; scheme?: "bearer" | "raw"; note?: string }) => Promise<ServiceKeyInfo>;
        remove: (id: string) => Promise<void>;
      };
      pickFolder?: () => Promise<string | null>;
      power?: { keepAwake: (on: boolean) => Promise<boolean>; idleSeconds?: () => Promise<number> };
      browser?: {
        state: (key?: string) => Promise<AgentBrowserState>;
        navigate: (url: string, key?: string) => Promise<AgentBrowserState>;
        go: (action: "back" | "forward" | "reload" | "stop", key?: string) => Promise<AgentBrowserState>;
        getProxy?: () => Promise<string>;
        setProxy?: (rule: string) => Promise<string>;
        forget?: (key: string) => Promise<void>;
        control: (on: boolean, key?: string) => Promise<AgentBrowserState>;
        bounds: (rect: { x: number; y: number; width: number; height: number } | null, key?: string) => void;
        onState: (fn: (state: AgentBrowserState) => void) => () => void;
      };
      /** Mac: which permissions This PC has (needInput: whether Input Monitoring is needed at all) */
      computerTrust?: {
        get(): Promise<{ accessibility: boolean; inputMonitoring: boolean; screenRecording: boolean; needInput: boolean }>;
        open(which: "accessibility" | "input" | "screen"): Promise<void>;
      };
      /**
       * This PC: seconds of stillness before a waiting agent carries on (0 = only on Resume), and the key watch
       * (keysAvailable is false when this PC couldn't set it up)
       */
      /** the quick box: a global shortcut (Ctrl+Alt+K) opens a small box over any app for a request to the Chief */
      quickBox?: {
        /** true when the shortcut is on (false also when another app already uses it) */
        set: (on: boolean) => Promise<boolean>;
        onSend: (cb: (m: { text: string }) => void) => () => void;
      };
      takeover?: {
        get: () => Promise<TakeoverSettings>;
        set: (v: { resumeAfter?: 0 | 3 | 5 | 10; watchKeys?: boolean; followAlong?: "off" | "normal" | "slow" }) => Promise<TakeoverSettings>;
        /** Esc pressed twice stopped the agents using this PC */
        onEscStop?: (cb: (e: { stopped: number }) => void) => () => void;
      };
      /** "Hey Chief": always-listening voice on this computer */
      voiceListen?: {
        action: (action: import("./lib/voiceControls").VoiceAction) => Promise<void>;
        onOpenSettings: (cb: () => void) => () => void;
        get: () => Promise<{ settings: VoiceListenSettings; status: VoiceListenStatus }>;
        set: (patch: { enabled?: boolean; deviceId?: string; deviceLabel?: string; strictness?: VoiceListenSettings["strictness"]; repeatBack?: VoiceListenSettings["repeatBack"]; showPill?: boolean; sounds?: boolean; recognition?: VoiceListenSettings["recognition"]; wakeWord?: boolean; pushToTalk?: boolean; pushToTalkKeys?: string; sayProgress?: boolean; talkOver?: boolean; headStart?: boolean }) => Promise<VoiceListenStatus>;
        mute: (v: number | "forever" | "unmute") => Promise<void>;
        cancelDownload: () => Promise<void>;
        /** "Try again" after the model download failed */
        retryDownload: () => Promise<VoiceListenStatus>;
        /** train the voice check: resolves when up to 40 s of speech has been heard (or it failed / was cancelled) */
        enroll: () => Promise<{ ok: true; seconds: number } | { ok: false; message: string }>;
        /** stop now and save what was heard */
        finishEnroll: () => Promise<void>;
        cancelEnroll: () => Promise<void>;
        deleteVoiceprint: () => Promise<void>;
        onStatus: (cb: (s: VoiceListenStatus) => void) => () => void;
        /** the wake word was heard; onHeard or onMissed follows */
        onWake: (cb: () => void) => () => void;
        onHeard: (cb: (h: VoiceHeard) => void) => () => void;
        /** a wake, or a follow-up window, that gave no words */
        onMissed: (cb: (m: VoiceMissed) => void) => () => void;
        /** the push-to-talk shortcut started a request; onHeard or onMissed follows (with `pushed`) */
        onPush: (cb: () => void) => () => void;
        /** Esc twice in any app, or Stop on the pill: end the conversation and everything it started */
        onStop: (cb: () => void) => () => void;
        /** the user talked over Chief: stop speaking; onHeard or onMissed follows (with `barged`) */
        onBarge: (cb: () => void) => () => void;
        /** head start: the words so far at a short pause in a request (wake phrase stripped); onHeard or onMissed follows */
        onPartial: (cb: (p: VoicePartial) => void) => () => void;
        /** tell the listener Clowder is speaking (and what), so it ignores its own voice */
        speaking: (on: boolean, text?: string) => void;
        /** open the 8 s window for an answer without "Hey Chief" */
        followUp: () => void;
        /** how long a request took, stage by stage (times only) */
        timing: (t: import("./lib/voiceTiming").VoiceTiming) => void;
        /** what the pill shows; null hides it */
        pill: (view: import("./lib/voicePill").PillView | null) => void;
      };
      /** natural voice (Supertonic 3, made on this computer); Windows only */
      naturalVoice?: {
        get: () => Promise<import("./lib/naturalVoice").NaturalVoiceStatus>;
        download: () => Promise<void>;
        cancel: () => Promise<void>;
        remove: () => Promise<void>;
        /** make one piece (sid 0-9); rejects if it failed or was stopped */
        say: (text: string, sid: number, id?: number) => Promise<{ samples: Float32Array; sampleRate: number }>;
        /** drop every piece still being made */
        stop: () => void;
        /** drop one piece (by the id given to say) that's no longer wanted */
        drop: (id: number) => void;
        onStatus: (cb: (s: import("./lib/naturalVoice").NaturalVoiceStatus) => void) => () => void;
      };
      alwaysOn?: {
        get: () => Promise<AlwaysOnState>;
        set: (on: boolean) => Promise<AlwaysOnState>;
      };
      storage?: {
        info: () => Promise<{ id: string; label: string; bytes: number }[]>;
        clear: (kind: "runs" | "browser-cache" | "browser-signout") => Promise<string>;
      };
      orgo?: {
        status: () => Promise<OrgoStatus>;
        setKey: (key: string) => Promise<OrgoStatus>;
        removeKey: () => Promise<void>;
        setWorkspace: (id: string) => Promise<OrgoStatus>;
        create: (input: { name?: string; size?: OrgoSize }) => Promise<OrgoComputer>;
        action: (id: string, action: "start" | "stop" | "delete") => Promise<void>;
        screenshot: (id: string) => Promise<{ url: string; width: number; height: number }>;
      };
      tailnet?: {
        machines: () => Promise<TailnetMachines>;
        test: (host: string, user: string) => Promise<{ ok: boolean; text: string; checkUrl?: string }>;
      };
      privateDesktop?: {
        status: () => Promise<PrivateStatus>;
        installWsl: () => Promise<void>;
        setup: () => Promise<void>;
        start: () => Promise<void>;
        stop: () => Promise<void>;
        remove: () => Promise<void>;
        screenshot: () => Promise<{ url: string; width: number; height: number }>;
      };
      credits?: {
        status: () => Promise<CreditsStatus>;
        /** lists the models through the main process, which carries the crew's key */
        test: () => Promise<ModelEntry[]>;
        /** the crew's price over list price, null until the host has heard it from the server */
        markup: () => Promise<number | null>;
        onMarkup: (fn: (markup: number) => void) => () => void;
      };
      billing?: {
        /** opens the checkout page in the browser */
        checkout: (item: { item: "crew_plan"; seats: number } | { item: "crew_credits" | "my_credits"; pack: 10 | 25 }) => Promise<void>;
        seats: (seats: number) => Promise<void>;
        /** opens the page for managing the subscription in the browser */
        portal: () => Promise<void>;
        /** picks up payments not applied yet; resolves to how many it applied */
        recover: () => Promise<number>;
      };
      crew?: {
        plan: () => Promise<CrewPlan | null>;
        createCrew: (name: string) => Promise<void>;
        renameCrew: (name: string) => Promise<void>;
        invite: (email: string) => Promise<void>;
        revokeInvite: (id: string) => Promise<void>;
        respondInvite: (id: string, accept: boolean) => Promise<void>;
        removeMember: (userId: string) => Promise<void>;
        /** captain only; returns the rules now in force */
        setRules: (rules: Partial<CrewRules>) => Promise<CrewRules>;
        activity: (opts?: { before?: number; member?: string; page?: number }) => Promise<CrewEvent[]>;
        leave: () => Promise<void>;
        deleteCrew: () => Promise<void>;
      };
      share?: {
        preview: (payload: AgentPayload, parts: SharePart[]) => Promise<ShareSummary>;
        send: (payload: AgentPayload, parts: SharePart[], email: string) => Promise<SentShare>;
        listSent: () => Promise<SentShare[]>;
        revoke: (id: string) => Promise<void>;
        listReceived: () => Promise<ReceivedShare[]>;
        open: (id: string) => Promise<OpenedShare>;
        respond: (id: string, answer: "accepted" | "declined") => Promise<void>;
        writeLocal: (id: string, botId: string) => Promise<LocalWriteResult>;
      };
      /** export an agent to a readable folder; import one back (null: the picker was cancelled) */
      agentFile?: {
        export: (payload: AgentPayload, parts: SharePart[]) => Promise<{ folder: string; summary: ShareSummary } | null>;
        open: () => Promise<(OpenedShare & { id: string; edited: import("./lib/agentExport").EditedPart[] }) | null>;
        writeLocal: (id: string, botId: string) => Promise<LocalWriteResult>;
        /** open the exported folder in Explorer / Finder */
        reveal: (folder: string) => Promise<void>;
      };
      library?: {
        list: () => Promise<LibraryEntry[]>;
        /** a new entry (entryId null) or a new version; returns the entry to stamp on the agent */
        publish: (payload: AgentPayload, parts: SharePart[], entryId: string | null) => Promise<{ id: string; version: number }>;
        open: (id: string) => Promise<OpenedShare>;
        writeLocal: (id: string, botId: string) => Promise<LocalWriteResult>;
        mergeLearned: (id: string, botId: string) => Promise<{ lessons: number; playbooks: number }>;
        remove: (id: string) => Promise<void>;
      };
      crewAgents?: {
        create: (setup: Record<string, unknown>) => Promise<{ id: string; version: number }>;
        /** `base[path]` = the version of that path the editor last saw; paths changed meanwhile come back in `skipped` */
        edit: (id: string, patch: Record<string, unknown>, base: Record<string, number>) => Promise<{ version: number; skipped: string[] }>;
        stop: (id: string) => Promise<void>;
        /**
         * links: local agent id -> crew agent id. The state comes from a fresh my_plan: ok, paused (a crew
         * under two seats), none (no crew) or signedOut. `resync` reads the whole crew once.
         */
        poll: (links: Record<string, string>, opts?: { resync?: boolean }) => Promise<CrewAgentPoll>;
      };
      account?: {
        status: () => Promise<AccountStatus>;
        signIn: () => Promise<AccountStatus>;
        cancel: () => Promise<void>;
        signOut: () => Promise<AccountStatus>;
        onChange: (fn: (status: AccountStatus) => void) => () => void;
      };
      chatgpt?: {
        status: () => Promise<ChatGPTStatus>;
        signIn: () => Promise<ChatGPTStatus>;
        cancel: () => Promise<void>;
        signOut: () => Promise<ChatGPTStatus & { revoked: boolean }>;
        models: () => Promise<ModelEntry[]>;
        onChange: (fn: (status: ChatGPTStatus) => void) => () => void;
        onPlan?: (fn: (connectionId: string, signal: PlanSignal) => void) => () => void;
      };
      memory?: {
        info: (botId: string) => Promise<MemoryInfo>;
        set: (botId: string, content: string) => Promise<MemoryInfo>;
        undo: (botId: string, versionId: string) => Promise<MemoryInfo>;
        open: (botId: string) => Promise<void>;
        reviewApply: (botId: string, plan: unknown, memoryRead: string) => Promise<ReviewResult>;
        reviewFailed: (botId: string, reason: string) => Promise<ReviewResult>;
        reviewLast: (botId: string) => Promise<ReviewResult | null>;
        reviewUndo: (botId: string, force: boolean) => Promise<{ ok: true } | { needsConfirm: true } | { error: string }>;
      };
      learning?: {
        view: (botId: string) => Promise<LearnedView>;
        add: (botId: string, input: { lessons?: { text: string; tags?: string[] }[]; playbook?: { name: string; when: string; steps: string } | null; source?: string }) => Promise<number>;
        remove: (botId: string, kind: "lesson" | "playbook", id: string) => Promise<LearnedView>;
        edit: (botId: string, id: string, patch: { name?: string; when?: string; steps?: string }) => Promise<LearnedView>;
        share: (botId: string, kind: "lesson" | "playbook", id: string, on: boolean) => Promise<LearnedView>;
      };
      recall?: {
        onSearch: (fn: (id: string, botId: string, threadId: string, query: string) => void) => () => void;
        answer: (id: string, text: string) => void;
      };
      voice?: {
        transcribe: (connection: ProviderConnection, audioBase64: string, mime: string, lang: string) => Promise<string>;
      };
      /** Slack: DM the agent, or @mention it in a channel */
      slack?: {
        status: () => Promise<SlackStatus>;
        /** checks the tokens with Slack, saves them in the vault and connects */
        setTokens: (botToken: string, appToken: string, botId: string) => Promise<SlackStatus>;
        setAgent: (botId: string) => Promise<SlackStatus>;
        /** forget the paired Slack user and show a new code */
        repair: () => Promise<SlackStatus>;
        remove: () => Promise<SlackStatus>;
        reply: (channel: string, text: string, threadTs?: string) => Promise<void>;
        onStatus: (fn: (s: SlackStatus) => void) => () => void;
        onRequest: (fn: (r: SlackRequest) => void) => () => void;
      };
      botApi?: {
        status: () => Promise<BotApiStatus>;
        enable: (on: boolean, port?: number) => Promise<BotApiStatus>;
        newKey: (botId: string) => Promise<string>;
        revokeKey: (botId: string) => Promise<BotApiStatus>;
        newHook: (automationId: string) => Promise<{ hookId: string; secret: string; url: string }>;
        removeHooks: (automationId: string) => Promise<BotApiStatus>;
        tailscale?: () => Promise<TailscaleStatus>;
        publishToTailnet?: (on: boolean) => Promise<TailscaleStatus>;
        onAsk: (fn: (id: string, botId: string, text: string) => void) => () => void;
        onHook: (fn: (id: string, automationId: string, payload: string) => void) => () => void;
        /** `retryAfter`: held back on the ChatGPT plan, seconds until it may go (the API answers 429) */
        answer: (id: string, res: { ok: boolean; text: string; retryAfter?: number }) => void;
      };
      /** signed POSTs to other apps when runs finish, approvals wait, tasks change or automations fail */
      outgoing?: {
        list: () => Promise<OutgoingEndpoint[]>;
        add: (input: { url: string; events: OutgoingEventType[]; includeResult: boolean }) => Promise<{ endpoint: OutgoingEndpoint; secret: string }>;
        update: (id: string, patch: { enabled?: boolean; events?: OutgoingEventType[]; includeResult?: boolean }) => Promise<OutgoingEndpoint[]>;
        remove: (id: string) => Promise<OutgoingEndpoint[]>;
        test: (id: string) => Promise<OutgoingEndpoint["log"][number]>;
        /** fire and forget: never throws, never waits */
        raise: (type: OutgoingEventType, data: Record<string, unknown>) => void;
      };
      /** Clowder as an MCP server for Claude Code, Claude desktop and Codex (read, draft, stop only) */
      outside?: {
        status: () => Promise<OutsideStatus>;
        enable: (on: boolean) => Promise<OutsideStatus>;
        rotate: () => Promise<OutsideStatus>;
        activity: () => Promise<OutsideActivity[]>;
        onActivity: (fn: (entry: OutsideActivity) => void) => () => void;
        preview: (target: OutsideInstallTarget) => Promise<OutsideInstallPlan>;
        apply: (target: OutsideInstallTarget, fingerprint: string) => Promise<OutsideInstallPlan>;
        onCall: (fn: (id: string, tool: string, args: Record<string, unknown>, client: string) => void) => () => void;
        answer: (id: string, r: { ok: boolean; text: string; data?: unknown }) => void;
      };
      /** phone monitoring over the Supabase relay (main process does the network) */
      mobile?: {
        pairStart: () => Promise<{ ok: true; code: string; qr: string; expiresAt: number } | { ok: false; reason: "signed-out" }>;
        /** realtime changes to the current pairing row */
        onPairing: (fn: (p: { id: string; state: string; deviceName?: string; platform?: string }) => void) => () => void;
        pairDecide: (id: string, approve: boolean) => Promise<void>;
        devices: () => Promise<{ id: string; name: string; platform: string; createdAt: string; lastSeenAt: string | null }[]>;
        unpair: (id: string) => Promise<void>;
        /** main sends at most one publish per 5 s (events accumulated) and a 60 s heartbeat while signed in */
        publish: (snapshot: import("./lib/mobileTypes").MobileSnapshot, events: import("./lib/mobileTypes").MobileEvent[]) => void;
        onCommand: (fn: (cmd: import("./lib/mobileTypes").MobileCommand) => void) => () => void;
        finish: (id: string, r: import("./lib/mobileTypes").CommandResult) => void;
      };
      notify?: {
        show: (n: { title: string; body: string; threadId?: string; silent?: boolean }) => Promise<boolean>;
        onOpen: (fn: (threadId: string) => void) => () => void;
      };
      workspace?: {
        onAction: (fn: (id: string, action: string, input: Record<string, unknown>, botId: string, threadId: string) => void) => () => void;
        answer: (id: string, res: { ok: boolean; text: string }) => void;
      };
      data?: {
        onQuery: (fn: (id: string, sql: string) => void) => () => void;
        answer: (id: string, text: string) => void;
      };
      updates?: {
        state: () => Promise<UpdateState>;
        check: () => Promise<UpdateState>;
        download: () => Promise<UpdateState>;
        install: () => Promise<void>;
        onStatus: (cb: (state: UpdateState) => void) => () => void;
      };
      /** sandboxed to the folder picked with pickFolder */
      files?: {
        root: (botId?: string) => Promise<string | null>;
        list: (rel?: string, botId?: string) => Promise<{ path: string; dir: boolean; size: number }[]>;
        read: (rel: string, botId?: string) => Promise<string>;
        /** the canvas window saving the user's own edits (.excalidraw files only) */
        writeCanvas?: (rel: string, content: string, botId?: string) => Promise<{ path: string; bytes: number }>;
        pickFor: (botId: string) => Promise<string | null>;
        clearFor: (botId: string) => Promise<void>;
      };
      state?: {
        load: () => Record<string, unknown> | null;
        save: (snapshot: Record<string, unknown>) => void;
        flush: (snapshot: Record<string, unknown>) => boolean;
        onRemote: (cb: (changes: RemoteChange[]) => void) => () => void;
      };
      host?: {
        run: (req: RunRequest) => Promise<RunSnapshot>;
        attach: () => Promise<RunSnapshot[]>;
        ack: (runId: string) => Promise<void>;
        cancel: (runId: string) => Promise<void>;
        /** a run forced off after ignoring Stop: aborted, its CLI session ended, dropped from the saved runs */
        forget?: (runId: string) => Promise<void>;
        /** voice head start: a held run's words are final, so its waiting steps go on; false for an unknown or unheld run */
        release: (runId: string) => Promise<boolean>;
        /** `scope: "window"`: "Allow for this task in this window" */
        /** scope "window": Allow for this task in this window; "mine": Always allow the held step's domain or number */
        approve: (approvalId: string, ok: boolean, scope?: "window" | "mine") => Promise<boolean>;
        access?: (approvalId: string, level: "full" | "semi" | "ask" | "none") => Promise<boolean>;
        threadAccess?: (threadId: string) => Promise<"full" | "semi" | "ask" | "none" | null>;
        setThreadAccess?: (threadId: string, level: "full" | "semi" | "ask" | "none" | null) => Promise<"full" | "semi" | "ask" | "none" | null>;
        runs: () => Promise<RunInfo[]>;
        toolSizes: () => Promise<Record<string, number>>;
        complete: (req: { botId: string; connection: ProviderConnection; modelId: string; system: string; prompt: string; purpose: string }) => Promise<{ text: string; input: number; output: number }>;
        onEvent: (cb: (e: HostEvent) => void) => () => void;
      };
      apps?: {
        status: () => Promise<AppsStatus>;
        refresh: () => Promise<AppsStatus>;
        setKey: (key: string) => Promise<AppsStatus>;
        removeKey: () => Promise<AppsStatus>;
        connect: (appId: string) => Promise<AppsStatus>;
        cancel: (appId: string) => Promise<void>;
        openSignIn: (appId: string) => Promise<void>;
        copySignInLink: (appId: string) => Promise<void>;
        disconnect: (appId: string) => Promise<AppsStatus>;
        onStatus: (cb: (s: AppsStatus) => void) => () => void;
      };
      mcp?: {
        add: (payload: { servers: McpServer[]; env?: Record<string, Record<string, string>>; importKeys?: Record<string, string> }) => Promise<boolean>;
        test: (server: McpServer) => Promise<string[]>;
        remove: (serverId: string) => Promise<void>;
        registry: (query: string) => Promise<PluginCandidate[]>;
        importScan: () => Promise<PluginCandidate[]>;
      };
      permissions?: {
        list: () => Promise<PolicyRule[]>;
        set: (agentId: string, tool: string, decision: Decision | null) => Promise<PolicyRule[]>;
        /** Your domains and numbers: the outbound check never holds a step for these */
        mine?: () => Promise<string[]>;
        setMine?: (lines: string[]) => Promise<string[]>;
      };
      audit?: {
        list: (limit?: number) => Promise<AuditEvent[]>;
        verify: () => Promise<{ ok: boolean; brokenAt?: number; count: number }>;
        path: () => Promise<string>;
        /** a "Hey Chief" request or spoken approval (text only) */
        voice: (entry: { threadId: string; summary: string; outcome: "started" | "ok" | "denied" }) => Promise<void>;
      };
      db?: {
        status: () => Promise<DbStatus>;
        configure: (url: string) => Promise<DbStatus>;
        disconnect: () => Promise<DbStatus>;
        sync: () => Promise<DbStatus>;
        confirmDeletes: () => Promise<DbStatus>;
        onStatus: (cb: (s: DbStatus) => void) => () => void;
      };
      openPath?: (path: string) => Promise<void>;
    };
  }
}
