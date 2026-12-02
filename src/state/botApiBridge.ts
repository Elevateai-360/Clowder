/**
 * The page's side of the local Bot API: other programs on this computer send
 * an agent a message (answered in its "🔌 API" thread, with no tools), or
 * start a webhook automation with whatever they sent.
 */
import { append, newThread, runAgent, runRoutine, uid } from "./actions";
import { getState } from "./store";

export const API_THREAD_TITLE = "🔌 API";

// one message at a time per agent, in the order they arrived
const lanes = new Map<string, Promise<unknown>>();

function apiThread(botId: string): string {
  const existing = Object.values(getState().threads).find((t) => t.botId === botId && t.toolsOff && t.title === API_THREAD_TITLE);
  return existing?.id ?? newThread(botId, { title: API_THREAD_TITLE, open: false, toolsOff: true });
}

async function answer(botId: string, text: string): Promise<{ ok: boolean; text: string }> {
  const me = await window.desktop?.device?.self().catch(() => null);
  if (me?.paused || me?.revoked) return { ok: false, text: "This computer is paused." };
  const bot = getState().bots.find((b) => b.id === botId);
  if (!bot) return { ok: false, text: "No agent with that id." };
  const threadId = apiThread(bot.id);
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text } });
  const outcome = await runAgent(threadId, 0);
  if (outcome.ok) return { ok: true, text: outcome.text };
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
    if (ok) void runRoutine(automationId, { manual: true, payload });
  });
  return () => {
    offAsk();
    offHook();
  };
}
