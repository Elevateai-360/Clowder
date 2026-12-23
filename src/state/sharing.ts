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
import { buildAgentPayload, SHARE_PARTS } from "../lib/agentSnapshot";
import { planImport } from "../lib/agentImport";
import { setCreditsMarkup } from "../lib/pricing";
import type { AccountStatus, ReceivedShare } from "../desktop";
import { setPrefs, toast, uid } from "./actions";
import { installPlannedAgent } from "./installAgent";
import { clearCrewPlan, refreshCrewPlan } from "./crew";
import { resetPaymentState } from "../components/PaymentWaiting";
import { pollCrewAgents, resetCrewAgents, setCrewUser } from "./crewAgents";
import { clearLibrary, refreshLibrary } from "./library";
import { getState } from "./store";

const POLL_MS = 5 * 60_000;
/** crew agents are polled more often: a crewmate's change should show up within a minute */
const CREW_AGENTS_MS = 60_000;
let received: ReceivedShare[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let started = false;
let inFlight: Promise<void> | null = null;
/** bumped by every new refresh and by an account change, so only the latest answer lands */
let generation = 0;
const seen = new Set<string>();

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
  if (inFlight) return inFlight;
  const mine = ++generation;
  const run = api
    .listReceived()
    .then((list) => {
      if (mine !== generation) return; // a newer refresh or an account change came after this one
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
      if (inFlight === run) inFlight = null;
      if (mine === generation) started = true;
    });
  inFlight = run;
  return run;
}

/** Another account (or none): forget the last one's shares, and drop any answer still on its way. */
function resetReceived(): void {
  generation++;
  inFlight = null;
  seen.clear();
  started = false;
  if (!received.length) return;
  received = [];
  emit();
}

/** Check now, every few minutes, and whenever the window comes back into focus. */
export function startShareWatch(): () => void {
  if (!window.desktop?.share || window.desktop.worker) return () => undefined;
  const refresh = () => {
    void refreshReceived();
    // the plan is read first (the main process still decides pause or break from a fresh one)
    void refreshCrewPlan().then(() => pollCrewAgents());
    void refreshLibrary();
  };
  refresh();
  const timer = window.setInterval(refresh, POLL_MS);
  const crewTimer = window.setInterval(() => void pollCrewAgents(), CREW_AGENTS_MS);
  const onFocus = refresh;
  window.addEventListener("focus", onFocus);
  // signing in, out or into another account: start over for that account
  let userId: string | null | undefined;
  const follow = (status: AccountStatus) => {
    const next = status.user?.id ?? null;
    if (userId === undefined) {
      setCrewUser(next);
      userId = next; // first answer: the launch refresh above already covers it
      return;
    }
    if (next === userId) return;
    userId = next;
    setCrewUser(next);
    // forget the last account's shares, plan and library before asking for this one's
    resetReceived();
    clearCrewPlan();
    resetPaymentState();
    clearLibrary();
    resetCrewAgents();
    if (next) refresh();
  };
  const account = window.desktop.account;
  void account?.status().then(follow).catch(() => undefined);
  const offAccount = account?.onChange(follow);
  // Clowder credits are priced with the crew's markup, which the host hears from the server
  const credits = window.desktop.credits;
  void credits?.markup().then((m) => { if (typeof m === "number") setCreditsMarkup(m); }).catch(() => undefined);
  const offMarkup = credits?.onMarkup(setCreditsMarkup);
  return () => {
    window.clearInterval(timer);
    window.clearInterval(crewTimer);
    window.removeEventListener("focus", onFocus);
    offAccount?.();
    offMarkup?.();
  };
}

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

/** Export an agent, everything included, to a readable folder the user picks. */
export async function exportAgentToFolder(botId: string): Promise<void> {
  const api = window.desktop?.agentFile;
  if (!api) return toast("Exporting agents needs the desktop app.");
  const bot = getState().bots.find((b) => b.id === botId);
  if (!bot) return;
  try {
    const done = await api.export(buildAgentPayload(getState(), botId, SHARE_PARTS), SHARE_PARTS);
    if (!done) return; // picker cancelled
    const skipped = done.summary.skippedFiles ? ` ${done.summary.skippedFiles} file${done.summary.skippedFiles === 1 ? " was" : "s were"} left out (too big or missing).` : "";
    void api.reveal(done.folder).catch(() => undefined);
    toast(`Exported ${bot.name}.${skipped}`);
  } catch (e) {
    toast(`Couldn't export ${bot.name}: ${cleanError(e)}`);
  }
}

/** "instructions, memory and skills" */
function listParts(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Import an agent from an exported folder. Resolves to the new agent's id, or null when cancelled. */
export async function importAgentFromFile(): Promise<string | null> {
  const api = window.desktop?.agentFile;
  if (!api) {
    toast("Importing agents needs the desktop app.");
    return null;
  }
  let opened: Awaited<ReturnType<typeof api.open>>;
  try {
    opened = await api.open();
  } catch (e) {
    toast(cleanError(e));
    return null;
  }
  if (!opened) return null;
  const { id, snapshot, edited } = opened;
  const plan = planImport(getState(), snapshot, uid);
  return installPlannedAgent({
    plan,
    fileCount: snapshot.files?.length ?? 0,
    writeLocal: (botId) => api.writeLocal(id, botId),
    welcome: {
      title: "Imported",
      intro: (bot) => [
        `${bot.name} was imported from an exported folder${snapshot.createdAt ? ` (exported ${new Date(snapshot.createdAt).toLocaleDateString()})` : ""}.`,
        "",
        "Its settings, instructions, skills and past work came with it. Its automations are off until you switch them on.",
        ...(edited?.length ? ["", `Your edits in the folder were used for its ${listParts(edited)}.`] : []),
      ],
    },
  });
}

export async function declineShare(share: ReceivedShare): Promise<void> {
  await window.desktop!.share!.respond(share.id, "declined");
  received = received.filter((s) => s.id !== share.id);
  emit();
  toast(`Declined ${share.agent_name}`);
}

/** Add a shared agent to the team. Resolves to the new agent's id. */
export async function acceptShare(share: ReceivedShare): Promise<string> {
  const api = window.desktop?.share;
  if (!api) throw new Error("Adding shared agents needs the desktop app.");
  if ((getState().prefs.importedShares ?? []).includes(share.id)) throw new Error("You already added this agent.");

  const { snapshot } = await api.open(share.id);
  const plan = planImport(getState(), snapshot, uid);
  const from = share.owner_name ? `${share.owner_name} (${share.owner_email})` : share.owner_email;
  return installPlannedAgent({
    plan,
    fileCount: snapshot.files?.length ?? 0,
    // accept first: if it was taken back in the meantime, nothing is added
    confirm: () => api.respond(share.id, "accepted"),
    onAdded: () => setPrefs({ importedShares: [...(getState().prefs.importedShares ?? []), share.id].slice(-500) }),
    writeLocal: (botId) => api.writeLocal(share.id, botId),
    welcome: {
      title: `Shared by ${share.owner_name || share.owner_email}`,
      intro: (bot) => [
        `${bot.name} was shared with you by ${from}.`,
        "",
        "It's your own copy now: its settings, instructions, skills and past work came with it, and nothing you do here goes back to them.",
      ],
    },
    onDone: () => {
      received = received.filter((s) => s.id !== share.id);
      emit();
    },
  });
}
