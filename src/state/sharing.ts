/**
 * Shares sent to this user ("Shared with you"): kept fresh while the app is
 * open, and added to the team on request.
 *
 * Adding one: download and check the package, plan the new agent (new ids,
 * this workspace's model, everything inert), let the user pick a folder for its
 * files, accept the share (so one taken back meanwhile isn't added), then put
 * the agent in the app and write its memory, lessons and files to disk.
 */
import { useSyncExternalStore } from "react";
import { planImport } from "../lib/agentImport";
import type { ReceivedShare } from "../desktop";
import { selectBot, selectThread, setPrefs, toast, uid } from "./actions";
import { getState, setState } from "./store";

const POLL_MS = 5 * 60_000;
let received: ReceivedShare[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let started = false;
let inFlight: Promise<void> | null = null;
const seen = new Set<string>();

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

/** Shares waiting for an answer, plus accepted ones not added on this computer yet. */
export function waitingShares(list: ReceivedShare[] = received): ReceivedShare[] {
  const done = new Set(getState().prefs.importedShares ?? []);
  return list.filter((s) => s.status === "pending" || (s.status === "accepted" && !done.has(s.id)));
}

export function useReceivedShares(): ReceivedShare[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => received,
  );
}

export function refreshReceived(): Promise<void> {
  const api = window.desktop?.share;
  if (!api) return Promise.resolve();
  inFlight ??= api
    .listReceived()
    .then((list) => {
      const fresh = waitingShares(list).filter((s) => !seen.has(s.id));
      // say so once per share, not on the first load after launch
      if (started && fresh.length)
        toast(fresh.length === 1 ? `${fresh[0]!.owner_name || fresh[0]!.owner_email} shared ${fresh[0]!.agent_name} with you` : `${fresh.length} agents were shared with you`);
      for (const s of list) seen.add(s.id);
      received = list;
      emit();
    })
    .catch(() => undefined) // offline or signed out: keep what we had
    .finally(() => {
      inFlight = null;
      started = true;
    });
  return inFlight;
}

/** Check now, every few minutes, and whenever the window comes back into focus. */
export function startShareWatch(): () => void {
  if (!window.desktop?.share || window.desktop.worker) return () => undefined;
  void refreshReceived();
  const timer = window.setInterval(() => void refreshReceived(), POLL_MS);
  const onFocus = () => void refreshReceived();
  window.addEventListener("focus", onFocus);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", onFocus);
  };
}

export async function declineShare(share: ReceivedShare): Promise<void> {
  await window.desktop!.share!.respond(share.id, "declined");
  received = received.filter((s) => s.id !== share.id);
  emit();
  toast(`Declined ${share.agent_name}`);
}

/** Add a shared agent to the team. Resolves to the new agent's id. */
export async function acceptShare(share: ReceivedShare): Promise<string> {
  const desktop = window.desktop;
  const api = desktop?.share;
  if (!api) throw new Error("Adding shared agents needs the desktop app.");
  if ((getState().prefs.importedShares ?? []).includes(share.id)) throw new Error("You already added this agent.");

  const { snapshot } = await api.open(share.id);
  const plan = planImport(getState(), snapshot, uid);
  const notes = [...plan.notes];

  // its files need a home: the user picks (or makes) a folder; skipping leaves them out
  let folder: string | null = null;
  const fileCount = snapshot.files?.length ?? 0;
  if (fileCount) {
    toast(`Pick a folder for the ${fileCount} file${fileCount === 1 ? "" : "s"} ${plan.bot.name} made`);
    folder = (await desktop?.files?.pickFor(plan.bot.id).catch(() => null)) ?? null;
    if (!folder) notes.push(`Its ${fileCount} file${fileCount === 1 ? " was" : "s were"} left out because no folder was picked.`);
  }

  // accept first: if it was taken back in the meantime, nothing is added
  try {
    await api.respond(share.id, "accepted");
  } catch (e) {
    if (folder) void desktop?.files?.clearFor(plan.bot.id);
    throw e;
  }

  // its memory arrives tidied, so no upkeep pass (a model call on this user's account) right away
  const bot = { ...plan.bot, lastUpkeep: Date.now(), ...(folder ? { workingFolder: folder } : {}) };
  const now = Date.now();
  setState((s) => ({
    bots: [...s.bots, bot],
    threads: { ...s.threads, ...Object.fromEntries(plan.threads.map((t) => [t.id, t])) },
    // its past work is history, not new replies for the Inbox
    seen: { ...s.seen, ...Object.fromEntries(plan.threads.map((t) => [t.id, now])) },
    automations: [...s.automations, ...plan.automations],
    skills: [...s.skills, ...plan.newSkills],
  }));
  setPrefs({ importedShares: [...(getState().prefs.importedShares ?? []), share.id].slice(-500) });

  try {
    const local = await api.writeLocal(share.id, bot.id);
    if (local.keptYours) notes.push(`${local.keptYours} file${local.keptYours === 1 ? " that was" : "s that were"} already in that folder ${local.keptYours === 1 ? "was" : "were"} left as ${local.keptYours === 1 ? "it was" : "they were"}.`);
  } catch (e) {
    notes.push(`Its memory, lessons and files couldn't be saved: ${cleanError(e)}`);
  }

  // a first thread that says where it came from and what changed
  const from = share.owner_name ? `${share.owner_name} (${share.owner_email})` : share.owner_email;
  const welcomeId = uid("t");
  const lines = [
    `${bot.name} was shared with you by ${from}.`,
    "",
    "It's your own copy now: its settings, instructions, skills and past work came with it, and nothing you do here goes back to them.",
    ...(notes.length ? ["", "What changed to fit your Clowder:", ...notes.map((n) => `• ${n}`)] : []),
  ];
  setState((s) => ({
    threads: {
      ...s.threads,
      [welcomeId]: {
        id: welcomeId,
        botId: bot.id,
        title: `Shared by ${share.owner_name || share.owner_email}`,
        at: Date.now(),
        status: "active",
        messages: [{ id: uid("m"), author: "system", at: Date.now(), body: { kind: "text", text: lines.join("\n") } }],
      },
    },
  }));

  received = received.filter((s) => s.id !== share.id);
  emit();
  selectBot(bot.id);
  selectThread(welcomeId);
  toast(`${bot.name} joined your team`);
  return bot.id;
}
