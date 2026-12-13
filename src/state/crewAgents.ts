/**
 * Crew agents as this page sees them: agents a paid crew shares, kept in sync
 * for every crewmate (setup, lessons, playbooks). The logic lives in
 * ./crewAgentsCore (testable under node); this wires it to the app.
 */
import { getCrewPlan, refreshCrewPlan } from "./crew";
import { removeBot, toast, uid } from "./actions";
import { getState, setState } from "./store";
import { createCrewSync } from "./crewAgentsCore";

/** the signed-in user's id: set by the share watch, read from the account when it hasn't said yet */
let userId: string | null | undefined;
export function setCrewUser(id: string | null): void {
  userId = id;
}
const me = async (): Promise<string | null> => {
  if (userId !== undefined) return userId;
  const status = await window.desktop?.account?.status().catch(() => null);
  return status?.user?.id ?? null;
};
/** the signed-in user's id, for "is this mine" checks on the screens */
export const crewUserId = (): Promise<string | null> => me();

// every cross-module call goes through a lambda: actions.ts imports this file, so nothing may run at load
const sync = createCrewSync({
  api: () => window.desktop?.crewAgents,
  get: () => getState(),
  set: (fn) => setState((s) => fn(s)),
  plan: () => getCrewPlan(),
  refreshPlan: () => void refreshCrewPlan(),
  me,
  toast: (text) => toast(text),
  uid: (prefix) => uid(prefix),
  itemId: () => crypto.randomUUID(),
  later: (fn, ms) => {
    const t = window.setTimeout(fn, ms);
    return () => window.clearTimeout(t);
  },
  removeBot: (botId) => removeBot(botId),
  onNewBot: (bot) => {
    // a first thread that says where it came from; its id comes from the crew agent's, so each of a user's computers adds the same one
    const id = `t-crew-${bot.crewAgent?.id ?? bot.id}`;
    if (getState().threads[id]) return;
    setState((s) => ({
      threads: {
        ...s.threads,
        [id]: {
          id,
          botId: bot.id,
          title: "Shared with the crew",
          at: Date.now(),
          status: "active",
          messages: [
            {
              id: uid("m"),
              author: "system",
              at: Date.now(),
              body: { kind: "text", text: `${bot.name} is shared with your crew. Changes to its setup, and what it learns, are kept in sync for everyone in the crew. Its model, memory and threads stay yours.` },
            },
          ],
        },
      },
      seen: { ...s.seen, [id]: Date.now() },
    }));
  },
});

export const shareWithCrew = sync.shareWithCrew;
export const stopSharing = sync.stopSharing;
export const removeJustForMe = sync.removeJustForMe;
export const noteBotEdit = sync.noteBotEdit;
export const noteSkillEdit = sync.noteSkillEdit;
export const pollCrewAgents = sync.poll;
export const resetCrewAgents = sync.reset;
