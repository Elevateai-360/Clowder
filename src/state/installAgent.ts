/**
 * One install path for an agent that arrives as a package: a share someone
 * sent, or an entry from the crew library. The caller opens the package and
 * plans it (planImport); this gives its files a home, adds it to the app,
 * writes its memory, lessons and files to disk, and opens a first thread that
 * says where it came from and what changed.
 */
import type { ImportPlan } from "../lib/agentImport";
import type { LocalWriteResult } from "../desktop";
import type { Bot } from "../types";
import { selectBot, selectThread, toast, uid } from "./actions";
import { setState } from "./store";

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

export interface InstallOptions {
  plan: ImportPlan;
  /** files the package carries; with any, the user picks a folder for them */
  fileCount: number;
  /** runs after the folder pick and before anything is added; a throw adds nothing */
  confirm?: () => Promise<void>;
  /** fields stamped on the new agent */
  extra?: Partial<Bot>;
  /** runs right after the agent is added to the app */
  onAdded?: () => void;
  writeLocal: (botId: string) => Promise<LocalWriteResult>;
  welcome: {
    title: string;
    /** the opening paragraphs; the notes follow */
    intro: (bot: Bot) => string[];
  };
  /** runs once everything is in place, before the new agent is opened */
  onDone?: () => void;
}

/** Install a planned agent. Resolves to the new agent's id. */
export async function installPlannedAgent(o: InstallOptions): Promise<string> {
  const files = window.desktop?.files;
  const { plan, fileCount } = o;
  const notes = [...plan.notes];

  // its files need a home: the user picks (or makes) a folder; skipping leaves them out
  let folder: string | null = null;
  if (fileCount) {
    toast(`Pick a folder for the ${fileCount} file${fileCount === 1 ? "" : "s"} ${plan.bot.name} made`);
    folder = (await files?.pickFor(plan.bot.id).catch(() => null)) ?? null;
    if (!folder) notes.push(`Its ${fileCount} file${fileCount === 1 ? " was" : "s were"} left out because no folder was picked.`);
  }

  if (o.confirm) {
    try {
      await o.confirm();
    } catch (e) {
      if (folder) void files?.clearFor(plan.bot.id);
      throw e;
    }
  }

  // its memory arrives tidied, so no upkeep pass (a model call on this user's account) right away
  const bot: Bot = { ...plan.bot, lastUpkeep: Date.now(), ...(folder ? { workingFolder: folder } : {}), ...o.extra };
  const now = Date.now();
  setState((s) => ({
    bots: [...s.bots, bot],
    threads: { ...s.threads, ...Object.fromEntries(plan.threads.map((t) => [t.id, t])) },
    // its past work is history, not new replies for the Inbox
    seen: { ...s.seen, ...Object.fromEntries(plan.threads.map((t) => [t.id, now])) },
    automations: [...s.automations, ...plan.automations],
    skills: [...s.skills, ...plan.newSkills],
  }));
  o.onAdded?.();

  try {
    const local = await o.writeLocal(bot.id);
    if (local.keptYours) notes.push(`${local.keptYours} file${local.keptYours === 1 ? " that was" : "s that were"} already in that folder ${local.keptYours === 1 ? "was" : "were"} left as ${local.keptYours === 1 ? "it was" : "they were"}.`);
  } catch (e) {
    notes.push(`Its memory, lessons and files couldn't be saved: ${cleanError(e)}`);
  }

  // a first thread that says where it came from and what changed
  const welcomeId = uid("t");
  const lines = [...o.welcome.intro(bot), ...(notes.length ? ["", "What changed to fit your Clowder:", ...notes.map((n) => `• ${n}`)] : [])];
  setState((s) => ({
    threads: {
      ...s.threads,
      [welcomeId]: {
        id: welcomeId,
        botId: bot.id,
        title: o.welcome.title,
        at: Date.now(),
        status: "active",
        messages: [{ id: uid("m"), author: "system", at: Date.now(), body: { kind: "text", text: lines.join("\n") } }],
      },
    },
  }));

  o.onDone?.();
  selectBot(bot.id);
  selectThread(welcomeId);
  toast(`${bot.name} joined your team`);
  return bot.id;
}
