/**
 * Receiving a shared agent: turns a downloaded package into a new agent in this
 * workspace, under new ids.
 *
 * The package comes from another person, so it's treated as untrusted input:
 * every object is rebuilt from known fields only, strings are capped, ids are
 * all new, and anything that could act on this user's behalf is made inert:
 *   - automations arrive switched off
 *   - pending approvals become plain text (approving one could run an action here)
 *   - hand-offs to the sender's other agents become text quotes (those agents don't exist here)
 *   - the model falls back to this user's default if they don't have the sender's
 *   - an external CLI agent keeps only a known preset, with this app's own command line
 */
import { ACP_PRESETS } from "../host/protocol";
import { allConnections, DEMO_MODEL, splitModelRef } from "./providers";
import type { AppState } from "../state/store";
import type { Automation, Bot, Message, MessageBody, Schedule, Skill, SlashCommand, Thread, ThinkingLevel, ToolActivity, Workplace } from "../types";

export interface ImportPlan {
  bot: Bot;
  threads: Thread[];
  automations: Automation[];
  /** skills this workspace didn't have yet */
  newSkills: Skill[];
  /** what was changed to fit this workspace, shown after adding */
  notes: string[];
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 4000, fallback = ""): string => (typeof v === "string" ? v.slice(0, max) : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const arr = (v: unknown, max = 5000): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);
const color = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback);

const THINKING: ThinkingLevel[] = ["auto", "low", "medium", "high", "xhigh", "max"];
const WORKPLACES: Workplace[] = ["auto", "cloud", "private", "remote", "pc", "browser", "off"];
const BUILTIN_TOOLS = ["web", "files", "browser", "data", "computer"];
const LONG = 200_000;
const MAX_INSTRUCTIONS = 50_000;

/** Agent names may only use these characters (the editor enforces the same). */
export const safeName = (s: string) => s.replace(/[^\w .'-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

/** A name not already used here: "Brody", else "Brody from Anil", else "Brody from Anil 2"… */
export function uniqueName(name: string, sender: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const base = safeName(name) || "Shared agent";
  if (!used.has(base.toLowerCase())) return base;
  const from = safeName(sender.split(/[\s@]/)[0] ?? "");
  const withFrom = from ? `${base} from ${from}` : `${base} shared`;
  if (!used.has(withFrom.toLowerCase())) return withFrom;
  for (let i = 2; ; i++) if (!used.has(`${withFrom} ${i}`.toLowerCase())) return `${withFrom} ${i}`;
}

/** Can the model this ref points to be used here? */
function modelAvailable(ref: string, state: Pick<AppState, "connections">): boolean {
  const { connectionId } = splitModelRef(ref);
  return allConnections(state.connections).some((c) => c.enabled && c.id === connectionId);
}

function schedule(v: unknown): Schedule {
  const s = isObj(v) ? v : {};
  const kind = oneOf(s.kind, ["once", "interval", "hourly", "daily", "weekdays", "weekly"] as const, "daily");
  return {
    kind,
    time: /^\d{2}:\d{2}$/.test(str(s.time, 5)) ? str(s.time, 5) : "09:00",
    ...(typeof s.day === "number" ? { day: Math.min(6, Math.max(0, Math.round(s.day))) } : {}),
    ...(typeof s.everyMinutes === "number" ? { everyMinutes: Math.max(5, Math.round(s.everyMinutes)) } : {}),
    ...(typeof s.start === "number" ? { start: s.start } : {}),
  } as Schedule;
}

export function planImport(
  state: Pick<AppState, "bots" | "skills" | "connections" | "prefs" | "mcpServers">,
  raw: unknown,
  newId: (prefix: string) => string,
): ImportPlan {
  if (!isObj(raw) || raw.format !== "clowder-agent" || !isObj(raw.agent)) throw new Error("That isn't a Clowder agent.");
  if (num(raw.version) > 1) throw new Error("This agent was shared from a newer Clowder. Update Clowder and try again.");
  const a = raw.agent;
  const notes: string[] = [];
  const sender = str(isObj(raw.from) ? raw.from.name || raw.from.email : "", 80);
  const oldBotId = str(a.id, 100);
  const botId = newId("bot");
  const teammates: Record<string, string> = {};
  if (isObj(raw.teammates)) for (const [k, v] of Object.entries(raw.teammates)) teammates[k] = safeName(str(v, 60)) || "a teammate";
  const mateName = (id: string) => teammates[id] ?? "a teammate";

  /* ---- skills: reuse an identical one, else add a copy */
  const skillIds = new Map<string, string>();
  const newSkills: Skill[] = [];
  for (const sv of arr(raw.skills, 200)) {
    if (!isObj(sv)) continue;
    const skill: Skill = { id: "", name: str(sv.name, 80) || "Skill", emoji: str(sv.emoji, 8) || "✨", description: str(sv.description, 500), instructions: str(sv.instructions, 20_000) };
    const same = [...state.skills, ...newSkills].find((s) => s.name === skill.name && s.instructions === skill.instructions);
    if (same) skillIds.set(str(sv.id, 100), same.id);
    else {
      skill.id = newId("skill");
      newSkills.push(skill);
      skillIds.set(str(sv.id, 100), skill.id);
    }
  }

  /* ---- model */
  let modelId = str(a.modelId, 200);
  const fallback = state.prefs.defaultModel || DEMO_MODEL;
  if (!modelId || !modelAvailable(modelId, state)) {
    if (modelId) notes.push("It used a model you don't have connected, so it uses your default model. Pick another in its profile.");
    modelId = fallback;
  }
  const backupModels = arr(a.backupModels, 10)
    .map((m) => str(m, 200))
    .filter((m) => m && modelAvailable(m, state));

  /* ---- external CLI agent: only a preset this app knows, with its own command */
  let engine: Bot["engine"];
  if (isObj(a.engine)) {
    const preset = str(a.engine.preset, 40);
    const known = Object.prototype.hasOwnProperty.call(ACP_PRESETS, preset) ? ACP_PRESETS[preset] : undefined;
    if (known) engine = { kind: "acp", preset, command: known.command };
    else notes.push("It ran on an external agent this Clowder doesn't know, so it answers with a model instead.");
  }

  const mcpIds = new Set(state.mcpServers.map((s) => s.id));
  const commands: SlashCommand[] = arr(a.commands, 100)
    .filter(isObj)
    .map((c) => ({ name: str(c.name, 40).replace(/[^\w-]/g, ""), description: str(c.description, 200) || undefined, prompt: str(c.prompt, 10_000) }))
    .filter((c) => c.name && c.prompt);

  /* ---- threads: new ids for threads and messages */
  const threadIds = new Map<string, string>();
  const messageIds = new Map<string, string>();
  const rawThreads = arr(raw.threads, 2000).filter(isObj);
  for (const t of rawThreads) threadIds.set(str(t.id, 100), newId("t"));
  for (const t of rawThreads) for (const m of arr(t.messages, 20_000)) if (isObj(m)) messageIds.set(str(m.id, 100), newId("m"));

  const asText = (text: string): MessageBody => ({ kind: "text", text: text.slice(0, LONG) });
  const who = (id: string) => (id === oldBotId ? "This agent" : id === "user" ? sender || "Its owner" : `${mateName(id)} (${sender ? `${sender}'s` : "the sender's"} team)`);
  const body = (b: unknown): MessageBody | null => {
    if (!isObj(b)) return null;
    switch (b.kind) {
      case "text":
        return asText(str(b.text, LONG));
      case "tools":
        return { kind: "tools", tools: arr(b.tools, 100).map((x) => str(x, 200)) };
      case "question":
        return {
          kind: "question",
          title: str(b.title, 300),
          prompt: str(b.prompt, 10_000),
          hint: str(b.hint, 500) || undefined,
          options: arr(b.options, 20)
            .filter(isObj)
            .map((o) => ({ key: str(o.key, 40), label: str(o.label, 300) })),
        };
      case "error":
        return { kind: "error", text: str(b.text, 4000), detail: str(b.detail, 10_000) || undefined };
      case "handoff": {
        const answer = b.status === "answered" ? `\n\n**Answer:** ${str(b.answer, LONG)}` : b.status === "failed" ? "\n\n_No answer came back._" : "\n\n_Still waiting for an answer when it was shared._";
        return asText(`**${who(str(b.fromBotId, 100))} asked ${who(str(b.toBotId, 100)).replace(/^This agent$/, "this agent")}:** ${str(b.question, LONG)}${answer}`);
      }
      case "approval":
        // never imported as a live approval: approving it would act here
        return asText(`_Asked for permission to ${str(b.summary, 2000) || "do something"} (${str(b.status, 20) || "pending"} when shared)._`);
      default:
        return null; // suggestions and anything unknown
    }
  };
  const tool = (x: unknown): ToolActivity | null => {
    if (!isObj(x)) return null;
    const status = oneOf(x.status, ["running", "done", "error", "denied"] as const, "done");
    return {
      id: newId("tool"),
      name: str(x.name, 100),
      detail: str(x.detail, 500) || undefined,
      status: status === "running" ? "error" : status,
      path: str(x.path, 400) || undefined,
      result: str(x.result, 600) || undefined,
    };
  };

  const threads: Thread[] = rawThreads.map((t) => {
    const messages: Message[] = [];
    for (const m of arr(t.messages, 20_000)) {
      if (!isObj(m) || m.streaming) continue;
      let b = body(m.body);
      if (!b) continue;
      const by = str(m.botId, 100);
      // written by one of the sender's other agents: keep who said it
      if (by && by !== oldBotId && b.kind === "text") b = asText(`**${mateName(by)}:** ${b.text}`);
      messages.push({
        id: messageIds.get(str(m.id, 100)) ?? newId("m"),
        author: oneOf(m.author, ["bot", "user", "system"] as const, "system"),
        body: b,
        at: num(m.at, Date.now()),
        ...(str(m.model, 200) ? { model: str(m.model, 200) } : {}),
        ...(Array.isArray(m.tools) ? { tools: arr(m.tools, 200).map(tool).filter((x): x is ToolActivity => !!x) } : {}),
        ...(m.checked === "passed" || m.checked === "fixed" || m.checked === "flagged" ? { checked: m.checked, checkNote: str(m.checkNote, 2000) || undefined } : {}),
      });
    }
    const parent = threadIds.get(str(t.parentId, 100));
    const branch = parent ? messageIds.get(str(t.branchFromMessageId, 100)) : undefined;
    return {
      id: threadIds.get(str(t.id, 100))!,
      botId,
      ...(parent ? { parentId: parent } : {}),
      ...(branch ? { branchFromMessageId: branch } : {}),
      title: str(t.title, 200) || "Thread",
      messages,
      at: num(t.at, Date.now()),
      status: t.status === "active" ? "active" : "finished",
      ...(t.toolsOff === true ? { toolsOff: true } : {}),
    } satisfies Thread;
  });

  /* ---- automations: always off, ids new */
  const now = Date.now();
  const automations: Automation[] = arr(raw.automations, 200)
    .filter(isObj)
    .map((x) => ({
      id: newId("auto"),
      name: str(x.name, 120) || "Automation",
      botId,
      prompt: str(x.prompt, 20_000),
      schedule: schedule(x.schedule),
      enabled: false,
      nextRun: now,
      ...(x.type === "goal" ? { type: "goal" as const } : {}),
      ...(x.postTo === "main" ? { postTo: "main" as const } : {}),
      ...(typeof x.maxMinutes === "number" ? { maxMinutes: Math.min(1440, Math.max(1, Math.round(x.maxMinutes))) } : {}),
      ...(Array.isArray(x.attachments)
        ? {
            attachments: arr(x.attachments, 20)
              .filter(isObj)
              .map((f) => ({ name: str(f.name, 200), text: str(f.text, 200_000) })),
          }
        : {}),
      ...(x.trigger === "webhook" ? { trigger: "webhook" as const } : {}),
      ...(x.runOn === "pc" || x.runOn === "cloud" ? { runOn: x.runOn } : {}),
    }));
  if (automations.length) notes.push(`${automations.length} automation${automations.length === 1 ? " is" : "s are"} switched off. Turn ${automations.length === 1 ? "it" : "them"} on in Automations when you're ready.`);

  /* ---- the agent itself */
  const name = uniqueName(str(a.name, 80), sender, state.bots.map((b) => b.name));
  if (name !== safeName(str(a.name, 80))) notes.push(`You already had an agent with its name, so this one is called ${name}.`);
  if (typeof a.instructions === "string" && a.instructions.length > MAX_INSTRUCTIONS) notes.push("Its instructions were cut to 50,000 characters.");
  const mainThreadId = threadIds.get(str(a.mainThreadId, 100));
  const bot: Bot = {
    id: botId,
    name,
    from: color(a.from, "#8b8b8b"),
    to: color(a.to, "#5a5a5a"),
    subtitle: sender ? `Shared by ${sender}` : "Shared with you",
    unread: true,
    modelId,
    thinking: oneOf(a.thinking, THINKING, "auto"),
    role: str(a.role, 120) || "General assistant",
    instructions: str(a.instructions, MAX_INSTRUCTIONS),
    skills: arr(a.skills, 200)
      .map((id) => skillIds.get(str(id, 100)))
      .filter((x): x is string => !!x),
    workplace: oneOf(a.workplace, WORKPLACES, "auto"),
    computerLabel: `${name}'s screen`,
    disabledTools: arr(a.disabledTools, 50)
      .map((x) => str(x, 100))
      .filter((x) => BUILTIN_TOOLS.includes(x) || mcpIds.has(x)),
    ...(engine ? { engine } : {}),
    ...(typeof a.memory === "boolean" ? { memory: a.memory } : {}),
    ...(typeof a.memoryUpkeep === "boolean" ? { memoryUpkeep: a.memoryUpkeep } : {}),
    ...(backupModels.length ? { backupModels } : {}),
    ...(typeof a.checkBeforeDone === "boolean" ? { checkBeforeDone: a.checkBeforeDone } : {}),
    ...(commands.length ? { commands } : {}),
    ...(typeof a.learning === "boolean" ? { learning: a.learning } : {}),
    ...(mainThreadId ? { mainThreadId } : {}),
  };
  return { bot, threads, automations, newSkills, notes };
}
