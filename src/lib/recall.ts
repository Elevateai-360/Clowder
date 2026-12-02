/**
 * Looking back over an agent's own work, with plain word matching on this
 * computer (no extra AI calls):
 *
 *  - searchPastWork: earlier asks and answers similar to a query, so the
 *    agent reuses them instead of redoing the work (the recall_past_work tool)
 *  - findRepeats: things you've asked an agent for again and again, to
 *    suggest an automation, a /command or a playbook instead
 */
import type { AppState } from "../state/store";
import type { RepeatSuggestion, Thread } from "../types";

const STOP = new Set(
  "the and for with that this from your you are was were have has had not but all any can could would should will what when where which who how into about there their them then than also just only some more most very each make made does done doing get got use used using want need like please thanks thank its it's i'm i've let me our out over under again tell give send show".split(" "),
);

export function words(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]{2,}/g) ?? [])].filter((w) => !STOP.has(w) && !/^\d+$/.test(w));
}

export function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const x = new Set(a);
  const both = b.filter((w) => x.has(w)).length;
  return both / (x.size + b.length - both);
}

/** Threads that are the agent's own conversations and work (not API calls). */
function ownWork(t: Thread, botId: string): boolean {
  return t.botId === botId && !t.toolsOff;
}

const day = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Earlier asks and answers like this query, best first, as text for the agent. */
export function searchPastWork(s: AppState, botId: string, excludeThreadId: string, query: string, limit = 5): string {
  const q = words(query);
  if (!q.length) return "Give a few key words for the work to look for.";
  const taskByThread = new Map(s.tasks.filter((t) => t.threadId).map((t) => [t.threadId!, t]));
  const hits: { score: number; at: number; text: string }[] = [];
  for (const t of Object.values(s.threads)) {
    if (!ownWork(t, botId) || t.id === excludeThreadId) continue;
    const task = taskByThread.get(t.id);
    const title = task ? `${task.key} · ${task.title}` : t.title;
    const titleWords = new Set(words(title));
    const msgs = t.messages;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i]!;
      if (m.author !== "user" || m.body.kind !== "text") continue;
      const answer = msgs.slice(i + 1).find((x) => x.author === "user" || (x.author === "bot" && x.body.kind === "text" && !x.streaming));
      if (!answer || answer.author !== "bot" || answer.body.kind !== "text" || !answer.body.text.trim()) continue;
      const ask = m.body.text;
      const reply = answer.body.text;
      const w = new Set(words(ask + " " + reply));
      let score = 0;
      for (const word of q) {
        if (w.has(word)) score += 1;
        if (titleWords.has(word)) score += 0.5;
      }
      if (score < Math.max(1, Math.ceil(q.length * 0.4))) continue;
      hits.push({
        score: score + (task?.status === "done" ? 0.5 : 0),
        at: answer.at,
        text: `### ${title} · ${day(answer.at)}${task ? ` · task ${task.status.replace("_", " ")}` : ""}\nAsked: ${ask.replace(/\s+/g, " ").slice(0, 300)}\nAnswer:\n${reply.slice(0, 1500)}${reply.length > 1500 ? "\n…(cut)" : ""}`,
      });
    }
  }
  if (!hits.length) return `No earlier work matched "${query}". Do it fresh, and if it's likely to come up again save the steps with playbook_save.`;
  hits.sort((a, b) => b.score - a.score || b.at - a.at);
  return [
    `Earlier work matching "${query}" (most relevant first). This is your past output — reuse what still holds, check anything that may have changed, and say you built on earlier work:`,
    ...hits.slice(0, limit).map((h) => h.text),
  ].join("\n\n");
}

/* ---------------------------------------------------------- repeats */

const NOT_CHAT = /^(⏱|🧠|📋|🔌)/;
const TASK_TITLE = /^(Review )?[A-Z]+-\d+ · /;
const MONTH = 30 * 86_400_000;

/** Requests asked of one agent at least 3 times on 2+ days in the last 30 days, not already automated. */
export function findRepeats(s: AppState, botId: string, now = Date.now()): Omit<RepeatSuggestion, "id" | "at">[] {
  const bot = s.bots.find((b) => b.id === botId);
  if (!bot) return [];
  const asks: { text: string; w: string[]; at: number; threadId: string }[] = [];
  for (const t of Object.values(s.threads)) {
    if (!ownWork(t, botId) || t.origin || NOT_CHAT.test(t.title) || TASK_TITLE.test(t.title)) continue;
    for (const m of t.messages) {
      if (m.author !== "user" || m.body.kind !== "text" || now - m.at > MONTH) continue;
      const text = m.body.text.trim();
      if (text.startsWith("/") || text.length < 12) continue;
      const w = words(text);
      if (w.length < 2) continue;
      asks.push({ text, w, at: m.at, threadId: t.id });
    }
  }
  asks.sort((a, b) => a.at - b.at);
  const groups: { w: string[]; items: typeof asks }[] = [];
  for (const a of asks) {
    const g = groups.find((x) => jaccard(x.w, a.w) >= 0.5);
    if (g) g.items.push(a);
    else groups.push({ w: a.w, items: [a] });
  }
  const covered = [
    ...s.automations.filter((a) => a.botId === botId).map((a) => words(`${a.name} ${a.prompt}`)),
    ...(bot.commands ?? []).map((c) => words(`${c.name} ${c.prompt}`)),
  ];
  const out: Omit<RepeatSuggestion, "id" | "at">[] = [];
  for (const g of groups) {
    const days = new Set(g.items.map((i) => new Date(i.at).toDateString())).size;
    if (g.items.length < 3 || days < 2) continue;
    if (covered.some((c) => jaccard(c, g.w) >= 0.4)) continue;
    const latest = g.items[g.items.length - 1]!;
    out.push({ botId, sample: latest.text.slice(0, 400), key: [...g.w].sort().slice(0, 8).join(" "), count: g.items.length, days, threadId: latest.threadId });
  }
  return out.sort((a, b) => b.count - a.count).slice(0, 5);
}
