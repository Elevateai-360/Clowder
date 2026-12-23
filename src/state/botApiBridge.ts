/**
 * The page's side of the local Bot API: other programs on this computer send
 * an agent a message (answered in its "🔌 API" thread, with no tools), or
 * start a webhook automation with whatever they sent.
 */
import { append, newThread, runAgent, runRoutine, uid } from "./actions";
import { getState } from "./store";
import { backgroundShare, someoneAtPC } from "./planShare";
import { waitSummary } from "../lib/planShare";

export const API_THREAD_TITLE = "🔌 API";

// one message at a time per agent, in the order they arrived
const lanes = new Map<string, Promise<unknown>>();

function apiThread(botId: string): string {
  const existing = Object.values(getState().threads).find((t) => t.botId === botId && t.toolsOff && t.title === API_THREAD_TITLE);
  return existing?.id ?? newThread(botId, { title: API_THREAD_TITLE, open: false, toolsOff: true });
}

async function answer(botId: string, text: string): Promise<{ ok: boolean; text: string; retryAfter?: number }> {
  const me = await window.desktop?.device?.self().catch(() => null);
  if (me?.paused || me?.revoked) return { ok: false, text: "This computer is paused." };
  const bot = getState().bots.find((b) => b.id === botId);
  if (!bot) return { ok: false, text: "No agent with that id." };
  const threadId = apiThread(bot.id);
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text } });
  // asked while nobody is at the PC: background work, kept under the ChatGPT plan share
  const outcome = await runAgent(threadId, 0, undefined, { background: !(await someoneAtPC()) });
  if (outcome.ok) return { ok: true, text: outcome.text };
  // held back on the ChatGPT plan: the caller hears when to try again (HTTP 429 with Retry-After)
  if (outcome.refused === "plan" && outcome.wait) {
    const now = Date.now();
    return { ok: false, text: waitSummary(outcome.wait, backgroundShare(), now), retryAfter: Math.max(1, Math.ceil((outcome.wait.until - now) / 1000)) };
  }
  const last = getState().threads[threadId]?.messages.at(-1);
  return { ok: false, text: last?.body.kind === "error" ? last.body.text : "The agent couldn't answer." };
}

export function answerBotApi(): () => void {
  const api = window.desktop?.botApi;
  if (!api) return () => undefined;
  const offAsk = api.onAsk((id, botId, text) => {
    const prev = lanes.get(botId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => answer(botId, text))
      .then(
        (res) => api.answer(id, res),
        () => api.answer(id, { ok: false, text: "The agent couldn't answer." }),
      );
    lanes.set(botId, next);
  });
  const offHook = api.onHook((id, automationId, payload) => {
    const routine = getState().automations.find((a) => a.id === automationId);
    const ok = !!routine && routine.enabled && routine.trigger === "webhook";
    api.answer(id, { ok, text: "" });
    // a webhook run is an automation run: no schedule change, but kept under the ChatGPT plan share
    if (ok) void runRoutine(automationId, { manual: true, background: true, payload });
  });
  return () => {
    offAsk();
    offHook();
  };
}
