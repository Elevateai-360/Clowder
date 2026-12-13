/**
 * Apply what the user chose in the welcome flow: create (or reuse) the
 * agents of the chosen starter packs, add the automations they ticked,
 * optionally hide sample agents nobody needs, and leave a short "here's what
 * I set up" note from the Chief of Staff. Nothing is created that the user
 * didn't see in the preview.
 */
import { dateInput, describeSchedule, joinDateTime, nextRunAfter } from "../lib/schedule";
import type { StarterPack } from "../lib/starterPacks";
import type { Automation } from "../types";
import { firstTaskFromPacks, firstTaskReady } from "../lib/firstTask";
import { append, createBot, newThread, selectThread, sendUserMessage, setPrefs, uid, updateBot } from "./actions";
import { getState, setState } from "./store";

export interface SetupChoice {
  packs: StarterPack[];
  /** automation keys the user left ticked */
  automations: Set<string>;
  /** sample agent ids to hide */
  hide: string[];
  aboutMe: string;
}

export interface SetupResult {
  agents: string[];
  automations: string[];
}

export function applySetup(choice: SetupChoice): SetupResult {
  const created: SetupResult = { agents: [], automations: [] };
  const idByName = new Map<string, string>();

  for (const pack of choice.packs) {
    for (const a of pack.agents) {
      if (idByName.has(a.name)) continue;
      const s = getState();
      const sample = a.reuse ? s.bots.find((b) => b.id === a.reuse) : undefined;
      const same = sample ?? s.bots.find((b) => b.name.toLowerCase() === a.name.toLowerCase());
      if (same) {
        if (same.hidden) updateBot(same.id, { hidden: false });
        idByName.set(a.name, same.id);
        continue;
      }
      const id = createBot(
        { name: a.name, role: a.role, instructions: a.instructions ?? "", subtitle: a.subtitle ?? a.role, ...(a.from && a.to ? { from: a.from, to: a.to } : {}) },
        { select: false },
      );
      idByName.set(a.name, id);
      created.agents.push(a.name);
    }
  }

  const now = Date.now();
  const add: Automation[] = [];
  const enable: string[] = [];
  for (const pack of choice.packs) {
    for (const auto of pack.automations) {
      if (!choice.automations.has(auto.key)) continue;
      const botId = idByName.get(auto.agent);
      if (!botId) continue;
      const existing = auto.reuse ? getState().automations.find((x) => x.id === auto.reuse) : undefined;
      if (existing) {
        enable.push(existing.id);
        created.automations.push(`${auto.name} (${describeSchedule(existing.schedule).replace(/^./, (c) => c.toLowerCase())})`);
        continue;
      }
      if (add.some((x) => x.name === auto.name) || getState().automations.some((x) => x.name === auto.name && x.botId === botId)) continue;
      const schedule = { ...auto.schedule, start: joinDateTime(dateInput(now), auto.schedule.time) };
      add.push({
        id: uid("auto"),
        name: auto.name,
        botId,
        prompt: auto.prompt,
        schedule,
        enabled: true,
        nextRun: nextRunAfter(schedule, now - 1),
        type: "task",
        // results land in the agent's main chat, where the user will see them
        postTo: "main",
        maxMinutes: 30,
      });
      created.automations.push(`${auto.name} (${describeSchedule(schedule).replace(/^./, (c) => c.toLowerCase())})`);
    }
  }
  if (add.length || enable.length) {
    setState((s) => ({
      automations: [...add, ...s.automations.map((a) => (enable.includes(a.id) ? { ...a, enabled: true, nextRun: nextRunAfter(a.schedule, now) } : a))],
    }));
  }

  for (const id of choice.hide) updateBot(id, { hidden: true });

  const about = choice.aboutMe.trim();
  if (about) {
    const before = getState().prefs.aboutMe?.trim();
    setPrefs({ aboutMe: before ? `${before}\n${about}` : about });
  }
  setPrefs({ onboarded: true });

  // a short note from the Chief: what exists now, and what to try first
  const s = getState();
  if (!s.prefs.firstTask) {
    const firstTask = firstTaskFromPacks(choice.packs, s.bots);
    if (firstTask) setPrefs({ firstTask });
  }
  const chief = s.bots.find((b) => b.chief) ?? s.bots[0];
  if (chief && choice.packs.length) {
    const threadId = s.activeThreadByBot[chief.id] ?? newThread(chief.id, { title: "Getting started", open: false });
    const lines = ["**You're set up.** Here's what I added for you:"];
    if (created.agents.length) lines.push(`- New agents: ${created.agents.join(", ")}`);
    const kept = [...idByName.keys()].filter((n) => !created.agents.includes(n));
    if (kept.length) lines.push(`- On your team: ${kept.join(", ")}`);
    if (created.automations.length) lines.push(`- Automations: ${created.automations.join("; ")}. They run while Clowder is open.`);
    const tries = choice.packs.flatMap((p) => p.tryAsking).slice(0, 4);
    if (tries.length) {
      lines.push("", "Things to try (click an agent on the left, then ask):");
      for (const t of tries) lines.push(`- **${t.agent}:** "${t.text}"`);
    }
    if (!s.connections.some((c) => c.kind !== "demo" && c.enabled)) {
      lines.push("", "Until you connect an AI account, replies come from the offline demo.");
    }
    append(threadId, { id: uid("m"), author: "bot", at: Date.now(), body: { kind: "text", text: lines.join("\n") } });
  }
  return created;
}

/** Start once, in a new thread. Provider setup and retries preserve the user's draft. */
export async function startFirstTask(): Promise<void> {
  const s = getState();
  const task = s.prefs.firstTask;
  if (!task) return;
  if (task.threadId && s.threads[task.threadId]) {
    selectThread(task.threadId);
    return;
  }
  const bot = s.bots.find((b) => b.id === task.botId);
  if (!firstTaskReady(bot, s.connections)) throw new Error(bot?.paused ? "Resume this agent before starting your task." : "Connect an AI provider and choose a model for this agent first.");
  const prompt = task.prompt.trim();
  if (!prompt) throw new Error("Describe the task you want help with first.");
  const threadId = newThread(task.botId, { title: "Your first task", firstTask: true });
  setPrefs({ firstTask: { ...task, prompt, threadId } });
  selectThread(threadId);
  await sendUserMessage(prompt);
}
