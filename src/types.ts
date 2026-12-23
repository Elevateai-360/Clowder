import type { VoiceStage } from "./lib/voiceConversation";
import type { RepeatBack } from "./lib/voiceListen";
import type { ConfirmCategory } from "./lib/voiceRisk";

/** One "Hey Chief" turn: its stage, and for "act" the Chief's other work at the time. */
export interface VoiceTurn {
  stage: VoiceStage;
  busyWith?: string[];
  /** whether it was repeated back first; absent on older turns, which all were */
  mode?: RepeatBack;
}
/** The cat-icon expression a bot wears while it works. */
export type AvatarState =
  | "idle"
  | "working"
  | "thinking"
  | "review"
  | "complete"
  | "error"
  | "queued";

/** Where an agent's computer work happens (Screen tab → "Where it works"). */
export type Workplace = "auto" | "cloud" | "private" | "remote" | "pc" | "browser" | "off";

/** How hard the model thinks. Maps to Claude's `output_config.effort`. */
export type ThinkingLevel = "auto" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Bot {
  id: string;
  name: string;
  /** avatar gradient stops, also used to tint the cat icon */
  from: string;
  to: string;
  /** one-line sidebar preview */
  subtitle: string;
  unread?: boolean;
  pinned?: boolean;
  hidden?: boolean;
  /** the Chief of Staff routes work to the other agents */
  chief?: boolean;
  /** "connectionId::modelId" — see lib/providers.ts */
  modelId: string;
  thinking: ThinkingLevel;
  /** short job title shown to teammates, e.g. "Research analyst" */
  role: string;
  /** standing instructions; becomes part of the system prompt */
  instructions: string;
  /** ids of skills this agent can use */
  skills: string[];
  workplace: Workplace;
  computerLabel: string;
  /** the Orgo cloud computer this agent works on when its workplace is "cloud" */
  cloudComputerId?: string;
  /** one of the user's own computers on their tailnet, when its workplace is "remote" (never shared) */
  remoteComputer?: { host: string; user: string; name: string };
  /** tool groups switched off for this agent: "web", "files", or an MCP server id */
  disabledTools?: string[];
  /**
   * What answers for this agent. Absent: the model in modelId. "acp": an
   * external CLI agent (Claude Code, Codex, Gemini CLI, OpenCode, Hermes…)
   * started with `command`, speaking the Agent Client Protocol.
   */
  engine?: { kind: "acp"; preset: string; command: string };
  /** monthly spend cap in US dollars for this agent; warns at 80%, stops at 100% */
  budget?: number;
  /** a paused agent starts no new replies, routines or tasks until resumed */
  paused?: boolean;
  /** keeps notes between conversations in MEMORY.md (default on) */
  memory?: boolean;
  /** a nightly pass files new facts and tidies the notes (default on) */
  memoryUpkeep?: boolean;
  /** when the last upkeep ran */
  lastUpkeep?: number;
  /** model refs tried in order when this agent's model is at its limit or down */
  backupModels?: string[];
  /** the thread results go to ("main thread") */
  mainThreadId?: string;
  /** another AI checks each finished answer against the request before it counts */
  checkBeforeDone?: boolean;
  /** "/name" shortcuts typed in its chat; {input} is whatever follows the name */
  commands?: SlashCommand[];
  /** its own browser session (separate logins) instead of the shared one */
  ownBrowser?: boolean;
  /** a browser profile (Settings → Desktops & browser) whose logins it shares; wins over ownBrowser */
  browserProfile?: string;
  /** its own working folder (shown here; the desktop app keeps the real choice) */
  workingFolder?: string;
  /** voice for read-aloud and call mode: a system voice name, "natural:<n>" (made on this computer), or "" = default */
  voice?: string;
  /** the voice it had before the natural voice was switched on (the Chief): used if the natural voice fails, restored by Remove */
  voiceBefore?: string;
  /** read each new reply aloud */
  speakReplies?: boolean;
  /** learns lessons and playbooks from finished work (default on, needs memory) */
  learning?: boolean;
  /**
   * A copy added from the crew library: which entry and version it came from,
   * and which skill ids and command names the library gave it (an update swaps
   * those; the crewmate's own stay).
   */
  library?: { entryId: string; version: number; skillIds: string[]; commands: string[] };
  /** the crew library entry this agent was published as (the publisher's own agent) */
  libraryEntry?: string;
  /**
   * Shared with the crew: the crew agent this one stays in sync with. `seen` is
   * the version of each shared path this computer last saw; skillItems and
   * commandItems map a shared item id to the local skill id or command name;
   * unknownTools are disabled tools the crew set that this computer can't offer.
   */
  crewAgent?: {
    id: string;
    seen: Record<string, number>;
    skillItems: Record<string, string>;
    commandItems: Record<string, string>;
    unknownTools?: string[];
    paused?: boolean;
    /** shared paths changed here and not yet sent (kept so a restart or a pause can't lose them) */
    dirty?: string[];
    editedBy?: { name: string; at: string };
    /** who first shared it (the crew agent's creator) */
    createdBy?: string;
  };
}

/** Something you asked an agent for again and again: make it an automation, a /command or a playbook? */
export interface RepeatSuggestion {
  id: string;
  botId: string;
  /** the most recent way you asked */
  sample: string;
  /** identifies the group so it isn't suggested twice */
  key: string;
  count: number;
  days: number;
  /** where it was last asked (for "Save as playbook") */
  threadId: string;
  at: number;
  dismissed?: boolean;
}

/** A change to an agent's profile, kept so it can be undone. */
export interface ProfileChange {
  at: number;
  summary: string;
  /** the fields as they were before the change */
  before: Partial<Bot>;
}

export interface SlashCommand {
  name: string;
  description?: string;
  prompt: string;
}

/** One tool call shown on a reply, running or finished. */
export interface ToolActivity {
  id: string;
  name: string;
  /** short human summary, e.g. the URL or file path */
  detail?: string;
  /** held: paused because the user took over the screen, not run; stopped: the user pressed Stop */
  status: "running" | "done" | "error" | "denied" | "held" | "stopped";
  /** what it was called with, so later replies can be shown the call (keptInput in lib/pastTools.ts) */
  input?: Record<string, unknown>;
  /** set for write_file so the Files tab can list what changed */
  path?: string;
  /** the start of what the tool answered (up to 600 characters), for tracing a wrong step */
  result?: string;
  /** A connection offer, not an OAuth URL or proof that the app is connected. */
  appConnection?: { appId: string; reason?: string };
  /** a call from Claude's computer toolset: the member and its input, to send back as that call (lib/computerToolset.ts) */
  toolset?: { member: string; input: Record<string, unknown> };
}

export type MessageBody =
  | { kind: "text"; text: string }
  | { kind: "tools"; tools: string[] }
  | {
      kind: "question";
      title: string;
      prompt: string;
      hint?: string;
      options: { key: string; label: string }[];
    }
  | {
      /** one agent asking another; the answer lands back on this card */
      kind: "handoff";
      fromBotId: string;
      toBotId: string;
      question: string;
      /** the thread on the teammate's side where the exchange happened */
      targetThreadId: string;
      status: "asking" | "answered" | "failed";
      answer?: string;
      /** asks made in the same turn share a batch; their replies come back together */
      batchId?: string;
      /** delegation depth the replies are handled at */
      depth?: number;
    }
  | {
      kind: "error";
      text: string;
      detail?: string;
      /** set when the agent refused because it's paused: the card offers to resume it */
      pausedBotId?: string;
    }
  | {
      /** an agent wants to do something that needs the user's OK */
      kind: "approval";
      botId: string;
      action: string;
      summary: string;
      preview?: string;
      status: "pending" | "approved" | "denied";
      /** this card asks how much access the whole thread gets, once */
      access?: boolean;
      /** the access level chosen on it */
      level?: "full" | "semi" | "ask" | "none";
      /** a "Hey Chief" request's always-confirm category (asked whatever the access level) */
      confirm?: ConfirmCategory;
      /** an acting screen_* step's working window: offers "Allow for this task in this window" */
      window?: { handle: number; title: string };
      /** the outbound check held this step: why, and what "Always allow" adds (src/lib/outboundCheck.ts) */
      held?: { reasons: string[]; allow?: string[] };
    }
  | { kind: "suggestions"; items: { id: string; label: string; icon: string }[] };

export interface Message {
  id: string;
  author: "bot" | "user" | "system";
  /** set when the author is an agent other than the thread owner */
  botId?: string;
  body: MessageBody;
  /** ms since epoch; drives grouping and the time separator */
  at: number;
  /** true while tokens are still arriving */
  streaming?: boolean;
  /** teammates' replies passed back to the agent that asked; their hand-off cards already show them, so the chat shows one line */
  relay?: boolean;
  /** a user message the user wrote themselves (typed, spoken, a routine's own prompt, the paired Slack owner): the
   *  outbound check counts what is in it as theirs to send. Briefs and prompts Clowder writes aren't marked. */
  typed?: true;
  /** "connectionId::modelId" that wrote this reply */
  model?: string;
  /** tools the agent used while writing this reply */
  tools?: ToolActivity[];
  /** estimated cost of this reply in US dollars */
  cost?: number;
  /** the host run that wrote this reply; set to done once its outcome is applied */
  runId?: string;
  runDone?: boolean;
  /** said aloud through "Hey Chief" (user) or the spoken repeat-back (bot), with what that turn may do */
  voiceTurn?: VoiceTurn;
  /** this reply or approval card is work for a "Hey Chief" request: the voice thread's id */
  voiceFrom?: string;
  /** Explicit outcome for result cards; absent on older messages and delegation notices. */
  completion?: "finished" | "stopped" | "declined";
  /** check before done: passed, fixed after a check, or still flagged */
  checked?: "passed" | "fixed" | "flagged";
  checkNote?: string;
  /** short replies the user might send next, shown under the latest answer */
  suggestions?: string[];
}

/** A message waiting for the agent to finish its current reply. */
export interface QueuedItem {
  id: string;
  text: string;
  at: number;
  /** user: typed by you; notice: teammates' replies or a @tell, delivered as that teammate */
  kind: "user" | "notice";
  fromBotId?: string;
  /** delegation depth the turn runs at (0 = may delegate) */
  depth: number;
  /** teammates' replies to hand-off cards (see Message.relay) */
  relay?: boolean;
  /** said aloud through "Hey Chief": posted as typed, without @mention parsing */
  voiceTurn?: VoiceTurn;
  /** handed on from a "Hey Chief" request: the voice thread's id, kept by the run it starts */
  voiceFrom?: string;
}

export interface Thread {
  id: string;
  botId: string;
  /** set for sub-threads */
  parentId?: string;
  /** the message in the parent this sub-thread was branched from */
  branchFromMessageId?: string;
  /** set when another agent (or "user" via @mention) opened this thread */
  origin?: { botId: string; threadId: string };
  title: string;
  messages: Message[];
  at: number;
  status: "active" | "finished";
  collapsed?: boolean;
  /** messages waiting their turn, in order */
  queue?: QueuedItem[];
  /** Stop pauses the queue until you resume it */
  queuePaused?: boolean;
  /** set while this thread still owes an answer to the hand-off card that opened it */
  originCardId?: string;
  /** answers with no tools and no delegation (the Bot API thread) */
  toolsOff?: boolean;
  /** the log thread of a run of this automation */
  automationId?: string;
  /** A real first task chosen during onboarding; its replies get result cards. */
  firstTask?: boolean;
  /** Teaching conversations stay separate from ordinary chat learning. */
  teaching?: "draft" | "test";
  /** a Slack conversation (src/state/slackBridge.ts): replies also go back to Slack */
  slackKey?: string;
  /** the Chief's "Hey Chief" thread: replies are spoken; a restate turn runs without tools */
  voice?: true;
  /** opened for a "Hey Chief" request, directly or by another teammate: the voice thread's id */
  voiceFrom?: string;
  /** the request was stopped: its hand-off card closes, but the answer goes nowhere */
  voiceCancelled?: true;
  meeting?: string;
  /** started on the cloud desktop */
  cloud?: boolean;
}

/* ------------------------------------------------------------ providers */

export type ProviderKind =
  | "anthropic"
  | "openai"
  | "gemini"
  | "openrouter"
  | "groq"
  | "mistral"
  | "deepseek"
  | "xai"
  | "together"
  | "ollama"
  | "lmstudio"
  | "custom"
  /** the user's own ChatGPT plan, through Sign in with ChatGPT (no API key) */
  | "chatgpt"
  /** the crew's Clowder credits, spent through OpenRouter with a key the host fetches (no API key) */
  | "credits"
  | "demo";

export interface ModelEntry {
  id: string;
  label: string;
}

/** A provider the user connected with an API key (or a local server). */
export interface ProviderConnection {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string;
  models: ModelEntry[];
  enabled: boolean;
  /** a key is stored in the vault under this connection's id */
  hasKey: boolean;
  /** e.g. "sk-ant-…9f2c" — never the key itself */
  keyPreview?: string;
  createdAt: number;
  lastTest?: { ok: boolean; at: number; message: string };
  /** ChatGPT plan only: the user agreed that automations may use the plan while they aren't watching */
  background?: boolean;
}

export interface UsageRecord {
  connectionId: string;
  model: string;
  botId: string;
  at: number;
  /** uncached input tokens (incl. cache writes) */
  input: number;
  output: number;
  /** input tokens served from the prompt cache, billed at ~10% */
  cacheRead?: number;
  /** written for a run of this automation (its own agent or a teammate it handed work to) */
  automationId?: string;
  /** a background call (a title, a summary, a voice risk check), not a reply the user asked for */
  side?: true;
}

/* ------------------------------------------------------------ the rest */

export type ScheduleKind = "once" | "interval" | "hourly" | "daily" | "weekdays" | "weekly";

export interface Schedule {
  kind: ScheduleKind;
  /** "HH:MM", local time; ignored for hourly */
  time: string;
  /** 0 = Sunday; weekly only */
  day?: number;
  /** ms since epoch: nothing runs before this; "once" runs exactly then */
  start?: number;
  /** interval only: minutes between runs */
  everyMinutes?: number;
}

/** Where a routine or task runs: whichever device is awake (default), only a desktop, or only the cloud desktop. */
export type RunOn = "any" | "pc" | "cloud";

export interface Automation {
  id: string;
  name: string;
  /** the agent that runs it */
  botId: string;
  /** what the agent is asked each time */
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  nextRun: number;
  lastRun?: number;
  lastThreadId?: string;
  /** task: one reply per run; goal: keeps going until the agent says it's done */
  type?: "task" | "goal";
  /** where the result lands besides the run's own log thread */
  postTo?: "run" | "main";
  /** a run is stopped after this much work (minutes); default 180 */
  maxMinutes?: number;
  /** text files sent along with the instructions each run */
  attachments?: { name: string; text: string }[];
  /** how the last run went, for the status line */
  lastOutcome?: { ok: boolean; summary: string; limited?: string };
  /** the goal this routine serves */
  goalId?: string;
  /** what starts a run; omitted means schedule for older saved routines */
  trigger?: "schedule" | "webhook" | "task-status" | "external";
  /** destination status for task-status triggers */
  taskStatus?: TaskStatus;
  externalWatch?: ExternalWatch;
  /** when its agent last learned from a run of it */
  lastLearned?: number;
  /** which device runs it */
  runOn?: RunOn;
}

export type ExternalWatch = (
  | { kind: "gmail"; query: string; accountId?: string }
  | { kind: "calendar"; calendarId: string; query: string; accountId?: string }
  | { kind: "github"; owner: string; repo: string; event: "all" | "pull-request-opened" | "issue-opened" | "push"; accountId?: string }
  | { kind: "file"; path: string; deviceId?: string }
) & { armedAt?: number };

/* ---------------------------------------------------------------- tasks */

export type TaskStatus = "todo" | "in_progress" | "blocked" | "in_review" | "done" | "cancelled";

/** One piece of owned work: an agent (or you) is accountable for getting it to done. */
export interface Task {
  meetingSource?: { meetingId: string; replyId: string; actionIndex: number };
  /** which device works on it */
  runOn?: RunOn;
  id: string;
  /** short reference shown everywhere, e.g. "CLW-12" */
  key: string;
  title: string;
  /** what "done" means; the owner is held to it and the reviewer checks it */
  description: string;
  /** a bot id, or "user" */
  ownerId: string;
  status: TaskStatus;
  parentId?: string;
  /** tasks that must be done before this one can start */
  blockedBy: string[];
  goalId?: string;
  /** an agent that checks the work before it counts as done */
  reviewerId?: string;
  /** you approve before it counts as done */
  approver?: boolean;
  /** who the review is waiting on while in_review */
  reviewStage?: "agent" | "you";
  reviewRounds?: number;
  /** what the owner says is in the way, when blocked */
  blocker?: string;
  /** the owner's working thread, and the reviewer's */
  threadId?: string;
  reviewThreadId?: string;
  /** the voice thread whose request made it (or last changed it): its runs keep the voice approval rules */
  voiceFrom?: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  activity: TaskEvent[];
  /**
   * Suggested by an outside agent (Claude Code, Codex…) through Clowder's MCP server. It's yours
   * (ownerId "user") and waits, unworked and out of agents' sight, until you accept it (then it goes
   * to `ownerId`, the owner it was meant for, as a normal To do task) or dismiss it (deleted).
   */
  proposed?: { by: string; at: number; ownerId?: string };
}

export interface TaskEvent {
  at: number;
  /** a bot id, "user" or "system" */
  by: string;
  text: string;
  /** comments wake the owner; status lines don't */
  kind?: "comment" | "status";
}

export interface Goal {
  id: string;
  title: string;
  description?: string;
  createdAt: number;
  status: "active" | "done";
}

export interface AppIntegration {
  id: string;
  name: string;
  category: string;
  description: string;
  connected: boolean;
  glyph: string;
  tint: string;
  suggested?: boolean;
}

export interface McpServer {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** a bearer token is stored in the vault under this server's id */
  hasToken?: boolean;
  /** tool names from the last successful check */
  tools?: string[];
  lastTest?: { ok: boolean; at: number; message: string };
  /** main process only: headers attached to every request (e.g. Composio's key) */
  extraHeaders?: Record<string, string>;
  /** "http" (default): a remote Streamable HTTP endpoint at url. "stdio": a local program. */
  transport?: "http" | "stdio";
  /** stdio: the program and its arguments; it runs only after a native confirmation */
  command?: string;
  args?: string[];
  /** stdio: environment variable names whose values are stored encrypted in the main process */
  envNames?: string[];
  /** where it came from, for the list */
  source?: "custom" | "catalog" | "registry" | "import";
}

export interface Skill {
  id: string;
  name: string;
  emoji: string;
  description: string;
  /** injected into the system prompt of every agent the skill is given to */
  instructions: string;
}

export type TeachingSkill = Pick<Skill, "name" | "description" | "instructions">;

/** One local, resumable teaching session. Nothing runs until the user starts it. */
export interface TeachingWorkflow {
  id: string;
  botId: string;
  phase: "teach" | "review" | "test" | "schedule" | "done";
  name: string;
  demonstration: string;
  sourceThreadId?: string;
  generationThreadId?: string;
  generationProcessed?: string;
  draft?: TeachingSkill;
  testPrompt: string;
  test?: { threadId: string; signature: string; accepted?: boolean; acceptedReplyId?: string };
  skillId?: string;
  schedule: Schedule;
  automationId?: string;
  error?: string;
}

export interface NotifyPrefs {
  /** a system notification when an agent finishes or needs you, while you're elsewhere */
  desktop: boolean;
  /** a short sound with it */
  sounds: boolean;
  /** also when a routine finishes a scheduled run */
  routines: boolean;
}

/** One entry in the notifications feed. */
export interface Notice {
  id: string;
  at: number;
  title: string;
  body: string;
  threadId?: string;
  kind: "reply" | "needs-you" | "routine" | "error";
  read?: boolean;
}

export interface Features {
  /** every agent sees a digest of its teammates' recent work */
  sharedContext: boolean;
  /** agents may ask each other with @ask(Name): … */
  delegation: boolean;
  /** sub-threads inherit their parent thread as context */
  subThreadContext: boolean;
  /** the Browser tab may load pages */
  browser: boolean;
  /** agents may search and read the web */
  webTools: boolean;
  /** agents may list, read and write files in the working folder */
  fileTools: boolean;
  /** writing a file waits for the user's OK */
  confirmWrites: boolean;
}

export type Theme = "dark" | "light" | "system";

export interface Price {
  /** US dollars per million tokens */
  input: number;
  output: number;
  /** cached input tokens, when the provider lists a price for them; else 10% of input */
  cacheRead?: number;
}

export interface FirstTask {
  botId: string;
  prompt: string;
  choices: { botId: string; prompt: string }[];
  /** Set before dispatch so reconnecting or reopening never sends the task twice. */
  threadId?: string;
}

export interface Prefs {
  /** the Chief was switched to the natural voice when it finished downloading (once; cleared by Remove) */
  naturalVoiceSwitched?: boolean;
  /** crew agents removed just for me: not added again on the next sync */
  removedCrewAgents?: string[];
  /** the welcome flow has been finished or skipped */
  onboarded?: boolean;
  /** Saved onboarding guide; null when dismissed or accepted by the user. */
  firstTask?: FirstTask | null;
  accent: string;
  reduceMotion: boolean;
  /** Clowder's own mouse cursor inside the window; false keeps the system's (default on) */
  cursor?: boolean;
  advanced: boolean;
  displayName: string;
  sidebarColor: string | null;
  sidebarImage: string | null;
  showChief: boolean;
  features: Features;
  /** token budgets per connection, used by the usage meters */
  budgets: Record<string, { fiveHour?: number; weekly?: number }>;
  workingFolder: string | null;
  defaultModel: string;
  /** shares already added on this computer (Share agent), so one is never added twice */
  importedShares?: string[];
  theme: Theme;
  /** price overrides per model id, $/MTok */
  prices: Record<string, Price>;
  /** monthly spend cap per connection in US dollars; requests stop once reached */
  spendLimits: Record<string, number>;
  /** how much of a ChatGPT plan background work may use, in percent (0 = no cap; unset = 80) */
  backgroundPlanShare?: number;
  /** stop the computer sleeping while automations are on (desktop only) */
  keepAwake?: boolean;
  /** facts about the user every agent reads */
  aboutMe?: string;
  /** rules every agent follows; an agent's own instructions win */
  rulesForAll?: string;
  notify?: NotifyPrefs;
  /** a message sent while an agent works: queue it (default) or steer the running turn */
  whileBusy?: "queue" | "steer";
  /** suggest what you might say next after each reply */
  suggestReplies?: boolean;
  /** the quick box: Ctrl+Alt+K in any app opens a box for a request to the Chief of Staff (on unless false) */
  quickBox?: boolean;
  automationView?: "list" | "calendar";
  /** chat display on this computer: tool steps (failures always show), message width, interface font */
  chat?: { toolCalls: boolean; width: "standard" | "wide" | "full"; font: "default" | "system" | "serif" | "mono" };
  /** sidebar layout: thread lists, and shortcuts as rows or icons */
  sidebar?: { threads: boolean; tools: "rows" | "icons" };
  /** the chosen look (a built-in theme id or one of `themes`) */
  themeId?: string;
  /** themes made here, imported, or designed by an agent */
  themes?: import("./lib/themes").AppTheme[];
  /** web pages kept one click away in the sidebar; agents can't see them */
  pinnedPages?: { id: string; title: string; url: string }[];
  /** named sets of browser logins agents can share */
  browserProfiles?: import("./lib/browserProfiles").BrowserProfile[];
}

/** One crew agent as the crew database holds it (see supabase/migrations/20261212150000_crew_agents.sql). */
export interface CrewAgentRow {
  id: string;
  /** the shared setup: a flat object keyed by shared path (name, instructions, skills.<id>, …) */
  setup: Record<string, unknown>;
  /** per path: the version of its last write, when, and who */
  field_edits: Record<string, { v: number; at: string; by_name: string }>;
  version: number;
  /** set when sharing was stopped */
  deleted_at: string | null;
  created_by: string;
}

/**
 * One crew-agents poll, as the main process decided it from a fresh my_plan:
 * ok (the crew's changes), paused (in a crew under two seats), none (no crew,
 * or left it) or signedOut. The page pauses or breaks links only on these.
 */
export type CrewAgentPoll = { state: "ok"; version: number; agents: CrewAgentRow[] } | { state: "paused" } | { state: "none" } | { state: "signedOut" };
