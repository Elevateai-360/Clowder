/**
 * The crew library as this page sees it: the paid crew's shelf of agents,
 * kept fresh with the share poll, and the page's half of publishing, adding,
 * updating and removing (the main process does the network and the disk).
 *
 * Adding mirrors accepting a share: open and check the package, plan the new
 * agent, let the user pick a folder for its files, then put the agent in the
 * app and write its memory, lessons and files to disk.
 */
import { useSyncExternalStore } from "react";
import { planImport, planUpdate } from "../lib/agentImport";
import { buildAgentPayload, type SharePart } from "../lib/agentSnapshot";
import { libraryStatus } from "../lib/library";
import type { LibraryEntry } from "../desktop";
import { append, mainThreadOf, toast, uid } from "./actions";
import { useCrewPlan } from "./crew";
import { installPlannedAgent } from "./installAgent";
import { getState, setState } from "./store";

let entries: LibraryEntry[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let inFlight: Promise<boolean> | null = null;
/** bumped by every new refresh and by clearLibrary, so only the latest answer lands */
let generation = 0;

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function useLibrary(): LibraryEntry[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => entries,
  );
}

/** The crew library is for members of a paid crew (two seats or more), in the desktop app. */
export function useLibraryAvailable(): boolean {
  const plan = useCrewPlan();
  return !!plan?.crew && plan.crew.seats >= 2 && !!window.desktop?.library;
}

/** Re-read the shelf. Resolves false when it couldn't be reached (the last list is kept). */
export function refreshLibrary(): Promise<boolean> {
  const api = window.desktop?.library;
  if (!api) return Promise.resolve(false);
  if (inFlight) return inFlight;
  const mine = ++generation;
  const run = api
    .list()
    .then((list) => {
      if (mine !== generation) return true; // a newer refresh or an account change came after this one
      entries = list;
      emit();
      return true;
    })
    .catch(() => false) // offline, signed out or not paid: keep what we had
    .finally(() => {
      if (inFlight === run) inFlight = null;
    });
  inFlight = run;
  return run;
}

/** Another account (or none): forget the last one's shelf, and drop any answer still on its way. */
export function clearLibrary(): void {
  generation++;
  inFlight = null;
  if (!entries.length) return;
  entries = [];
  emit();
}

/** Entries being added or updated right now: a second click while one runs is refused. */
const busy = new Set<string>();
async function busyWith<T>(entryId: string, run: () => Promise<T>): Promise<T> {
  if (busy.has(entryId)) throw new Error("Already on it: this agent is still being added or updated.");
  busy.add(entryId);
  try {
    return await run();
  } finally {
    busy.delete(entryId);
  }
}

/** Re-list after a change, even if a refresh started before it is still on its way. */
function relist(): Promise<boolean> {
  inFlight = null;
  return refreshLibrary();
}

/** Publish an agent (or a new version of it). True on success; a failure is toasted. */
export async function publishToLibrary(botId: string, parts: SharePart[]): Promise<boolean> {
  const api = window.desktop?.library;
  if (!api) {
    toast("The crew library needs the desktop app.");
    return false;
  }
  try {
    const bot = getState().bots.find((b) => b.id === botId);
    if (!bot) throw new Error("That agent doesn't exist any more.");
    const payload = buildAgentPayload(getState(), botId, parts);
    const { id } = await api.publish(payload, parts, bot.libraryEntry ?? null);
    // an entry removed meanwhile comes back as a new one: stamp whichever id came back
    setState((s) => ({
      bots: s.bots.map((b) => (b.id === botId ? { ...b, libraryEntry: id } : b)),
    }));
    toast(`Published ${bot.name} to the crew library`);
    void relist();
    return true;
  } catch (e) {
    toast(cleanError(e));
    return false;
  }
}

/** Add an agent from the library to the team. Resolves to the new agent's id. */
export async function addFromLibrary(entry: LibraryEntry): Promise<string> {
  const api = window.desktop?.library;
  if (!api) throw new Error("The crew library needs the desktop app.");
  const status = libraryStatus(entry, getState().bots);
  if (status.kind === "mine") throw new Error("This is your own agent.");
  if (status.kind !== "add") throw new Error("You already added this agent.");
  return busyWith(entry.id, async () => {
    const { snapshot } = await api.open(entry.id);
    const plan = planImport(getState(), snapshot, uid);
    const by = entry.publisher_name ? `${entry.publisher_name} (${entry.publisher_email})` : entry.publisher_email;
    return installPlannedAgent({
      plan,
      fileCount: snapshot.files?.length ?? 0,
      // the stamp lets later versions update it
      extra: { library: { entryId: entry.id, version: entry.version, skillIds: plan.skillIds, commands: plan.commandNames } },
      writeLocal: (botId) => api.writeLocal(entry.id, botId),
      welcome: {
        title: "From the crew library",
        intro: () => [
          `Added from the crew library, published by ${by}.`,
          "",
          "It's your own copy now: its settings, instructions, skills and past work came with it, and nothing you do here goes back to the library. When a new version is published, you can update it and keep your work.",
        ],
      },
    });
  });
}

/** Update a copy to the entry's current version: setup replaced, the crewmate's work kept. */
export async function updateFromLibrary(entry: LibraryEntry, botId: string): Promise<void> {
  const api = window.desktop?.library;
  if (!api) throw new Error("The crew library needs the desktop app.");
  const before = getState().bots.find((b) => b.id === botId);
  if (!before) throw new Error("That agent doesn't exist any more.");
  if (before.library?.entryId !== entry.id) throw new Error("That agent wasn't added from this library entry.");
  return busyWith(entry.id, () => update(api, entry, botId));
}

async function update(api: NonNullable<NonNullable<typeof window.desktop>["library"]>, entry: LibraryEntry, botId: string): Promise<void> {
  const { snapshot } = await api.open(entry.id);
  // plan against the agent as it is now (the download may have taken a while)
  const current = getState().bots.find((b) => b.id === botId);
  if (!current || current.library?.entryId !== entry.id) throw new Error("That agent doesn't exist any more.");
  const plan = planUpdate(getState(), current, snapshot, entry.id, entry.version, uid);
  setState((s) => ({
    bots: s.bots.map((b) => (b.id === botId ? plan.bot : b)),
    skills: [...s.skills, ...plan.newSkills],
  }));

  const notes = [...plan.notes];
  try {
    const added = await api.mergeLearned(entry.id, botId);
    const got = [added.lessons ? plural(added.lessons, "new lesson") : "", added.playbooks ? plural(added.playbooks, "new playbook") : ""].filter(Boolean);
    if (got.length) notes.push(`It learned ${got.join(" and ")} from this version.`);
  } catch (e) {
    notes.push(`Its new lessons and playbooks couldn't be saved: ${cleanError(e)}`);
  }

  const text = [`Updated to version ${entry.version} from the crew library.`, ...(notes.length ? ["", ...notes.map((n) => `• ${n}`)] : [])].join("\n");
  const message = {
    id: uid("m"),
    author: "system" as const,
    at: Date.now(),
    body: { kind: "text" as const, text },
  };
  const main = mainThreadOf(getState(), botId);
  if (main) append(main, message);
  else {
    const threadId = uid("t");
    setState((s) => ({
      threads: {
        ...s.threads,
        [threadId]: {
          id: threadId,
          botId,
          title: "From the crew library",
          at: Date.now(),
          status: "active",
          messages: [message],
        },
      },
    }));
  }
  toast(`Updated ${plan.bot.name} to version ${entry.version}`);
}

/** Take an agent off the shelf (its publisher or the captain). True on success; a failure is toasted. */
export async function removeFromLibrary(entry: LibraryEntry): Promise<boolean> {
  const api = window.desktop?.library;
  if (!api) {
    toast("The crew library needs the desktop app.");
    return false;
  }
  try {
    await api.remove(entry.id);
    // the publisher's agent stops pointing at it, so the next publish makes a new entry
    setState((s) => ({
      bots: s.bots.map((b) => {
        if (b.libraryEntry !== entry.id) return b;
        const { libraryEntry: _gone, ...rest } = b;
        return rest;
      }),
    }));
    entries = entries.filter((e) => e.id !== entry.id);
    emit();
    toast(`Removed ${entry.agent_name} from the crew library`);
    void relist();
    return true;
  } catch (e) {
    toast(cleanError(e));
    return false;
  }
}
