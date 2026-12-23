import type { AppState } from "../state/store";
import type { Bot, Message, Thread } from "../types";
import type { ChatTurn } from "./llm";
import { MAX_CALLS, pastCalls } from "./pastTools";
import { describeSchedule, parseAutomation } from "./schedule";
import { voicePromptSection } from "./voiceConversation";
import { OUTSIDE_RULE } from "./outsideData";

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

function messageText(message: Message, state: AppState, ownerId: string): string | null {
  const body = message.body;
  const nameOf = (id: string) =>
    id === "user" ? state.prefs.displayName || "The user" : state.bots.find((b) => b.id === id)?.name ?? "A teammate";
  switch (body.kind) {
    case "text":
      if (message.author === "bot" && message.botId && message.botId !== ownerId) {
        return `${nameOf(message.botId)} (teammate) says: ${body.text}`;
      }
      return body.text;
    case "question":
      return `${body.prompt}\n${body.options.map((o) => `${o.key}) ${o.label}`).join("\n")}`;
    case "handoff":
      if (body.status === "answered") {
        return `[${body.fromBotId === "user" ? `${nameOf("user")} asked` : "You asked"} ${nameOf(body.toBotId)}: "${body.question}"]\n${nameOf(body.toBotId)} answered: ${body.answer ?? ""}`;
      }
      return null;
    default:
      return null;
  }
}

/** Threads that belong to this agent, newest first. */
export function threadsOf(state: AppState, botId: string): Thread[] {
  return Object.values(state.threads)
    .filter((t) => t.botId === botId)
    .sort((a, b) => b.at - a.at);
}

/** One paragraph per teammate: role plus what they were last doing. */
export function teamDigest(state: AppState, selfId: string): string {
  const lines: string[] = [];
  for (const bot of state.bots) {
    if (bot.id === selfId || bot.hidden) continue;
    const latest = threadsOf(state, bot.id)[0];
    let recent = "";
    if (latest) {
      const texts = latest.messages
        .filter((m) => m.body.kind === "text" && !m.streaming)
        .slice(-2)
        .map((m) => `${m.author === "user" ? "user" : bot.name}: ${flat((m.body as { text: string }).text)}`);
      recent = texts.length ? ` Latest thread "${latest.title}" — ${clip(texts.join(" / "), 320)}` : "";
    }
    lines.push(`- ${bot.name}${bot.chief ? " (Chief of Staff)" : ""} — ${bot.role}.${recent}`);
  }
  return lines.join("\n");
}

function parentContext(state: AppState, thread: Thread): string {
  if (!thread.parentId) return "";
  const parent = state.threads[thread.parentId];
  if (!parent) return "";
  let messages = parent.messages;
  if (thread.branchFromMessageId) {
    const at = messages.findIndex((m) => m.id === thread.branchFromMessageId);
    if (at >= 0) messages = messages.slice(0, at + 1);
  }
  const owner = state.bots.find((b) => b.id === parent.botId)?.name ?? "assistant";
  const lines = messages
    .slice(-12)
    .map((m) => {
      const text = messageText(m, state, parent.botId);
      return text ? `${m.author === "user" ? "User" : owner}: ${clip(flat(text), 700)}` : null;
    })
    .filter(Boolean);
  return clip(lines.join("\n"), 6000);
}

export function buildSystemPrompt(state: AppState, bot: Bot, thread: Thread, allowDelegation: boolean): string {
  const parts: string[] = [];
  parts.push(
    `You are ${bot.name}, an AI agent in the Clowder desktop app. Your role: ${bot.role}.` +
      (bot.instructions ? `\n\n${bot.instructions}` : ""),
  );
  parts.push(`You are talking with ${state.prefs.displayName || "the user"}. Today is ${new Date().toDateString()}.`);
  const about = state.prefs.aboutMe?.trim();
  if (about) parts.push(`## About the user (shared with every agent)\n${about}`);
  const rules = state.prefs.rulesForAll?.trim();
  if (rules) parts.push(`## Rules for every agent\nFollow these unless your own instructions above say otherwise:\n${rules}`);
  // tool results and trigger payloads from outside Clowder arrive wrapped in <outside-data> (src/lib/outsideData.ts)
  parts.push(OUTSIDE_RULE);
  parts.push(`## How to write replies
Your replies are rendered as Markdown in a chat app, so make them easy to scan:
- Lead with the answer or the result in the first sentence. No preamble ("Great question", "I'll now…") and no recap of the request.
- Keep paragraphs to 1–3 sentences. Use **bold** sparingly for the few words that matter most.
- Use a bullet list for 3+ parallel items, a numbered list for steps, and a table only to compare several items across the same attributes. Never use a table for a single item's details — write a short list instead.
- Use a "### " heading only when a reply has two or more distinct sections; short replies need none.
- For a warning or key caveat, use a callout: a line starting with "> [!WARNING]" or "> [!TIP]" followed by the text.
- Put code, commands and file paths in backticks; longer code in fenced blocks with a language.
- Match length to the question: a quick question gets a few lines. End with at most one short follow-up question, and only when it genuinely helps.`);

  const skills = state.skills.filter((s) => bot.skills.includes(s.id));
  if (skills.length) {
    parts.push(`## Skills you have\n${skills.map((s) => `- ${s.name}: ${s.instructions}`).join("\n")}`);
  }

  const { features } = state.prefs;
  if (features.sharedContext) {
    const digest = teamDigest(state, bot.id);
    if (digest) parts.push(`## Your teammates (shared context — what each one is working on)\n${digest}`);
  }

  if (features.delegation && allowDelegation) {
    parts.push(
      `## Working with teammates\nWhen part of the request belongs to a teammate, write a line on its own in exactly this form:\n@ask(Name): the question\nUse at most two such lines, only for real needs. Each teammate works on it in their own thread, in parallel; when they're done their replies arrive here as a message and you finish the job then. So end your turn after asking: say who you asked and why, and don't guess their answers.\nTo pass something on without waiting for an answer, write:\n@tell(Name): the message\nDon't use either for things you can do yourself.`,
    );
  }

  if (thread.origin && thread.origin.botId !== "user") {
    const asker = state.bots.find((b) => b.id === thread.origin!.botId);
    if (asker) {
      parts.push(`This thread was opened by your teammate ${asker.name}, who needs an answer they can use directly. Answer concisely.`);
    }
  }

  if (features.subThreadContext && thread.parentId) {
    const context = parentContext(state, thread);
    const parent = state.threads[thread.parentId];
    if (context && parent) {
      parts.push(`## This is a sub-thread of "${parent.title}"\nThe conversation it branched from:\n${context}`);
    }
  }

  if (thread.voice) {
    // the turn this run answers: the user's own voice turn, or else a result arriving ("Replies to…")
    const last = thread.messages.at(-1);
    const turn = last?.author === "user" && last.voiceTurn?.stage === "act" ? last.voiceTurn : undefined;
    // a result keeps the wording of the request it belongs to
    const mode = [...thread.messages].reverse().find((m) => m.author === "user" && m.voiceTurn)?.voiceTurn?.mode ?? "strict";
    parts.push(voicePromptSection(turn ? "act" : "report", turn?.busyWith ?? [], mode));
  }

  return parts.join("\n\n");
}

/** Conversation → API turns. Must start with a user turn; same-role turns merge. */
export function buildTurns(state: AppState, thread: Thread): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const message of thread.messages) {
    if (message.streaming) continue;
    const text = messageText(message, state, thread.botId);
    if (!text) continue;
    const isOwner = message.author === "bot" && (!message.botId || message.botId === thread.botId);
    // answered hand-offs are information for the agent, so they read as user turns
    const role: ChatTurn["role"] = isOwner && message.body.kind !== "handoff" ? "assistant" : "user";
    const last = turns.at(-1);
    const calls = role === "assistant" ? pastCalls(message.tools) : [];
    if (last && last.role === role) {
      last.content += `\n\n${text}`;
      if (calls.length) last.calls = [...(last.calls ?? []), ...calls].slice(-MAX_CALLS);
    } else turns.push({ role, content: text, ...(calls.length ? { calls } : {}) });
  }
  if (turns[0]?.role === "assistant") turns.unshift({ role: "user", content: "(conversation start)" });
  if (!turns.length || turns.at(-1)!.role === "assistant") {
    turns.push({ role: "user", content: "Please continue." });
  }
  return turns;
}

export interface AskRequest {
  botId: string;
  question: string;
}

/** Pull `@tell(Name): message` lines out of a reply (no answer expected). */
export function parseTells(text: string, bots: Bot[], selfId: string): { tells: AskRequest[]; rest: string } {
  const tells: AskRequest[] = [];
  const rest = text
    .split("\n")
    .filter((line) => {
      const match = /^\s*@tell\(\s*([^)]+?)\s*\)\s*:\s*(.+)$/i.exec(line);
      if (!match) return true;
      const target = bots.find((b) => b.id !== selfId && !b.hidden && b.name.toLowerCase() === match[1]!.toLowerCase());
      if (!target || tells.length >= 2) return true;
      tells.push({ botId: target.id, question: match[2]!.trim() });
      return false;
    })
    .join("\n")
    .trim();
  return { tells, rest };
}

/** Pull `@ask(Name): question` lines out of a reply. */
export function parseAsks(text: string, bots: Bot[], selfId: string): { asks: AskRequest[]; rest: string } {
  const asks: AskRequest[] = [];
  const rest = text
    .split("\n")
    .filter((line) => {
      const match = /^\s*@ask\(\s*([^)]+?)\s*\)\s*:\s*(.+)$/i.exec(line);
      if (!match) return true;
      const target = bots.find(
        (b) => b.id !== selfId && !b.hidden && b.name.toLowerCase() === match[1]!.toLowerCase(),
      );
      if (!target || asks.length >= 2) return true;
      asks.push({ botId: target.id, question: match[2]!.trim() });
      return false;
    })
    .join("\n")
    .trim();
  return { asks, rest };
}

/** `@Name` mentions in something the user typed. */
export function parseMentions(text: string, bots: Bot[], selfId: string): Bot[] {
  const found: Bot[] = [];
  for (const bot of bots) {
    if (bot.id === selfId || bot.hidden) continue;
    const pattern = new RegExp(`(^|\\s)@${bot.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (pattern.test(text)) found.push(bot);
  }
  return found.slice(0, 3);
}

/* -------------------------------------------------------------- demo mode */

const ROUTES: { botId: string; words: RegExp }[] = [
  { botId: "emailly", words: /\b(e-?mails?|inbox|reply|draft|gmail)\b/i },
  { botId: "gitscout", words: /\b(repo|git|commits?|pull requests?|prs?|code|branch)\b/i },
  { botId: "brody", words: /\b(data|sheet|spreadsheet|research|companies|numbers|csv)\b/i },
  { botId: "scout", words: /\b(trip|travel|flight|hotel|lisbon|itinerary|visa)\b/i },
  { botId: "pixel", words: /\b(image|photo|resize|crop|logo|design|png|jpe?g)\b/i },
  { botId: "atlas", words: /\b(api|docs?|documentation|sdk|endpoint)\b/i },
];

/**
 * A believable reply without any API. It reads the same context a real model
 * would get, so the team digest, sub-threads and hand-offs all show through.
 */
export function demoReply(state: AppState, bot: Bot, thread: Thread, allowDelegation: boolean): string {
  const lastUserIndex = thread.messages.map((m) => m.author).lastIndexOf("user");
  // in a thread a teammate opened, the question is authored by that teammate
  const lastUser = lastUserIndex >= 0 ? thread.messages[lastUserIndex] : thread.messages.find((m) => m.body.kind === "text");
  const asked = lastUser?.body.kind === "text" ? lastUser.body.text : "";
  const after = thread.messages.slice(lastUserIndex + 1);
  const answered = after.filter((m) => m.body.kind === "handoff" && m.body.status === "answered");
  const nameOf = (id: string) => state.bots.find((b) => b.id === id)?.name ?? "a teammate";

  // second pass after teammates replied: combine
  if (answered.length) {
    // the answers are already in the hand-off cards above; name who replied instead of repeating them
    const names = [...new Set(answered.map((m) => nameOf((m.body as Extract<Message["body"], { kind: "handoff" }>).toBotId)))];
    const who = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    return `${who} came back — ${names.length > 1 ? "their answers are" : "the answer is"} in the card${answered.length > 1 ? "s" : ""} above.\n\nWant me to turn this into a task list, or hand any of it back for a deeper pass?`;
  }

  // a teammate asked us something
  if (thread.origin && thread.origin.botId !== "user") {
    const latest = threadsOf(state, bot.id).find((t) => t.id !== thread.id && t.messages.length > 1);
    const known = latest ? ` The most relevant thing on my plate is "${latest.title}".` : "";
    return `Happy to help, ${nameOf(thread.origin.botId)}. As ${bot.role.toLowerCase()}, here's my take on "${clip(flat(asked), 120)}": I'd start with the smallest useful slice and report back with specifics.${known} *(Offline demo — connect a provider for a real answer.)*`;
  }

  // something to run on a schedule: say plainly the demo can't, and offer the real way (a button follows the reply)
  const plan = asked ? parseAutomation(asked) : null;

  // the chief routes
  if (!plan?.understood && allowDelegation && state.prefs.features.delegation && bot.chief && asked) {
    const route = ROUTES.find((r) => r.words.test(asked) && state.bots.some((b) => b.id === r.botId && !b.hidden));
    if (route) {
      return `That's one for ${nameOf(route.botId)} — asking now.\n@ask(${nameOf(route.botId)}): ${asked}`;
    }
  }

  const parts: string[] = [];
  if (thread.parentId && state.prefs.features.subThreadContext) {
    const parent = state.threads[thread.parentId];
    if (parent) parts.push(`Picking this up from **${parent.title}**.`);
  }
  if (!asked) {
    parts.push("Ready when you are. This is the offline demo: connect an AI account for real answers.");
    return parts.join("\n\n");
  }
  // never pretend: the demo can't do the work, so say so first
  parts.push("**This is the offline demo**, so I can't actually do this yet. It only shows how Clowder works.");
  if (plan?.understood) {
    parts.push(
      `That sounds like something to run on a schedule (${describeSchedule(plan.schedule).replace(/^./, (c) => c.toLowerCase())}). You can set it up now with **Create this automation** below, no AI account needed. Clowder will notify you at that time while it's open; connect an AI account if you want the agent to do real work when it runs.`,
    );
  } else {
    parts.push("Connect an AI account to get a real answer. It takes about two minutes, and some providers have a free tier.");
  }
  return parts.join("\n\n");
}
