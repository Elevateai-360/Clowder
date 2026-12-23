/**
 * The page's side of Clowder's MCP server for outside agents: the host has
 * already checked the switch, the token and the allowlist; this runs the tool
 * against the app's state. Drafts go into the message box (never sent),
 * proposed tasks wait for the user, and only stops and pauses change anything
 * that's running.
 */
import { runOutsideTool, type OutsideEffects } from "../lib/outsideTools";
import { stopThread, toast } from "./actions";
import { getDraft, putOutsideDraft } from "./drafts";
import { getState, setState } from "./store";
import { createTask } from "./tasks";

const effects: OutsideEffects = {
  draft: (key, text, author) => {
    putOutsideDraft(key, text, author);
    toast(`${author} drafted a message for you. It isn't sent.`);
  },
  proposeTask: (input, author) => {
    const task = createTask({ title: input.title, description: input.description, ownerId: input.ownerId }, { by: "system", proposedBy: author });
    toast(`${author} proposed a task: ${input.title}`);
    return task;
  },
  currentDraft: (key) => getDraft(key),
  stopRun: (threadId) => stopThread(threadId),
  pauseAutomation: (id) => {
    setState((s) => ({ automations: s.automations.map((a) => (a.id === id ? { ...a, enabled: false } : a)) }));
    const name = getState().automations.find((a) => a.id === id)?.name;
    if (name) toast(`An outside agent paused "${name}"`);
  },
};

export function answerOutsideAgents(): () => void {
  const api = window.desktop?.outside;
  if (!api) return () => undefined;
  return api.onCall((id, tool, args, client) => {
    try {
      api.answer(id, runOutsideTool(tool, args, getState(), effects, client));
    } catch (error) {
      api.answer(id, { ok: false, text: error instanceof Error ? error.message : "It didn't work." });
    }
  });
}
