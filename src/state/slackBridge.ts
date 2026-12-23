/**
 * The page's side of the Slack channel (src/host/slackChannel.ts does the network). Each Slack
 * conversation (a DM, or a thread where the agent was @mentioned) is one thread of the chosen
 * agent, with its tools: the same agent and memory as in the app, so a correction made in Slack
 * applies everywhere. Its reply goes back to Slack; when it needs an OK, it asks there too, and a
 * "yes" or "no" answers the card (it can also be answered in the app).
 */
import { cleanSlackText, yesOrNo } from "../lib/slackChannel";
import type { SlackRequest } from "../host/slackChannel";
import type { Thread } from "../types";
import { append, isApprovalLive, newThread, resolveApproval, runAgent, uid, updateThread } from "./actions";
import { getState, subscribe } from "./store";
import { backgroundShare, someoneAtPC } from "./planShare";
import { holdingOffText } from "../lib/planShare";

/** Past this, Slack hears "On it" so the silence isn't mistaken for nothing happening. */
export const ON_IT_MS = 6000;

function threadFor(botId: string, r: SlackRequest): string {
  const existing = Object.values(getState().threads).find((t) => t.botId === botId && t.slackKey === r.key);
  if (existing) return existing.id;
  const words = cleanSlackText(r.text).split(" ").slice(0, 6).join(" ");
  const id = newThread(botId, { title: `💬 Slack: ${words.length > 40 ? words.slice(0, 40) + "…" : words}`, open: false });
  updateThread(id, (t) => ({ ...t, slackKey: r.key }));
  return id;
}

export function answerSlack(): () => void {
  const api = window.desktop?.slack;
  if (!api || window.desktop?.worker) return () => undefined;
  /** one request at a time per conversation, in the order they arrived */
  const lanes = new Map<string, Promise<unknown>>();
  /** where each conversation replies */
  const where = new Map<string, { channel: string; threadTs?: string }>();
  /** approval cards asked in Slack: card id → conversation key */
  const asked = new Map<string, string>();
  let stopped = false;

  const reply = (key: string, text: string) => {
    const w = where.get(key);
    if (w && !stopped) void api.reply(w.channel, text, w.threadTs).catch(() => undefined);
  };

  const run = async (r: SlackRequest) => {
    const me = await window.desktop?.device?.self().catch(() => null);
    if (me?.paused || me?.revoked) return reply(r.key, "Clowder is paused on this computer.");
    const status = await api.status().catch(() => null);
    const bot = getState().bots.find((b) => b.id === status?.botId);
    if (!bot) return reply(r.key, "The agent I'd pass this to isn't in Clowder any more. Pick one in Settings → Slack.");
    const threadId = threadFor(bot.id, r);
    // only the paired owner is heard: their words count as their own
    append(threadId, { id: uid("m"), author: "user", at: Date.now(), typed: true, body: { kind: "text", text: r.text } });
    const onIt = setTimeout(() => reply(r.key, "On it. I'll reply here when it's done."), ON_IT_MS);
    try {
      // sent while nobody is at the PC: background work, kept under the ChatGPT plan share
      const outcome = await runAgent(threadId, 0, undefined, { background: !(await someoneAtPC()) });
      if (outcome.ok && outcome.text.trim()) return reply(r.key, outcome.text);
      if (outcome.refused === "plan" && outcome.wait) return reply(r.key, holdingOffText(outcome.wait, backgroundShare(), Date.now()));
      const last = getState().threads[threadId]?.messages.at(-1);
      reply(r.key, last?.body.kind === "error" ? `That didn't work: ${last.body.text}` : outcome.ok ? "Done." : "I couldn't finish that.");
    } finally {
      clearTimeout(onIt);
    }
  };

  const offRequest = api.onRequest((r) => {
    where.set(r.key, { channel: r.channel, threadTs: r.threadTs });
    // an answer to a question asked in this conversation goes in now, not behind the run that's waiting for it
    const waiting = [...asked].find(([id, key]) => key === r.key && isApprovalLive(id));
    if (waiting) {
      const yes = yesOrNo(r.text);
      if (yes === null) {
        // queued behind the run that waits for this answer, it would stall, then run as a new request later
        const card = findCard(waiting[0]);
        return reply(r.key, `I'm waiting on a yes or no first${card ? `: ${card}` : ""}.`);
      }
      asked.delete(waiting[0]);
      resolveApproval(waiting[0], yes);
      return reply(r.key, yes ? "Okay, going ahead." : "Okay, I won't.");
    }
    const prev = lanes.get(r.key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => run(r));
    lanes.set(r.key, next);
    void next.catch(() => reply(r.key, "Something went wrong on my side."));
  });

  const findCard = (id: string): string | null => {
    for (const t of Object.values(getState().threads)) {
      const m = t.slackKey ? t.messages.find((x) => x.id === id) : undefined;
      if (m?.body.kind === "approval") return m.body.summary;
    }
    return null;
  };

  // a card waiting in a Slack conversation is asked there
  const watch = () => {
    const threads: Thread[] = Object.values(getState().threads).filter((t) => t.slackKey && where.has(t.slackKey));
    for (const t of threads)
      for (const m of t.messages.slice(-5)) {
        if (m.body.kind !== "approval" || m.body.status !== "pending" || asked.has(m.id) || !isApprovalLive(m.id)) continue;
        asked.set(m.id, t.slackKey!);
        reply(t.slackKey!, `I need your OK first: ${m.body.summary}${m.body.held ? `\nHeld because: ${m.body.held.reasons.join(" · ")}` : ""}${m.body.preview ? `\n> ${m.body.preview.slice(0, 300).replace(/\n/g, "\n> ")}` : ""}\n${t.slackKey!.startsWith("dm:") ? "Reply *yes* or *no*." : "Reply in this thread with an @mention: *yes* or *no*."}`);
      }
    for (const id of [...asked.keys()]) if (!isApprovalLive(id)) asked.delete(id);
  };
  const offStore = subscribe(watch);

  return () => {
    stopped = true;
    offRequest();
    offStore();
  };
}
