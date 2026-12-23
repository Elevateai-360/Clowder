/**
 * Workspace actions: the Chief of Staff creating and changing agents,
 * automations and tasks. The host offers the tools (behind an approval card
 * that shows exactly what will change); the change itself happens here, in
 * the page, with the same functions the UI uses.
 */
import { setPrefs } from "./actions";
import { checkTheme } from "../lib/themes";
import { allConnections, modelRef } from "../lib/providers";
import { dateInput, describeSchedule, formatWhen, joinDateTime, nextRunAfter, parseAutomation } from "../lib/schedule";
import { describeTrigger, isScheduled, nextAutomationRun } from "../lib/taskTriggers";
import type { Automation, Bot, TaskStatus } from "../types";
import { createBot, uid, updateBot } from "./actions";
import { getState, setState } from "./store";
import { getCrewPlan } from "./crew";
import { crewUserId } from "./crewAgents";
import { canEditCrewAgent } from "../lib/crew";
import { voiceFromOf } from "../lib/voiceWork";
import { cancelTask, commentTask, createGoal, createTask, reassignTask, reopenTask, setBudget, setPaused, setTaskStatus, updateTask } from "./tasks";

type Input = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const has = (input: Input, key: string) => input[key] !== undefined && input[key] !== null && input[key] !== "";

function findBot(name: string): Bot {
  const n = name.trim().toLowerCase().replace(/^@/, "");
  const s = getState();
  const bot = s.bots.find((b) => b.name.toLowerCase() === n) ?? s.bots.find((b) => b.id === name) ?? s.bots.find((b) => n && b.name.toLowerCase().startsWith(n));
  if (!bot) throw new Error(`There's no agent called "${name}". Agents: ${s.bots.map((b) => b.name).join(", ")}.`);
  return bot;
}

function findAutomation(name: string): Automation {
  const n = name.trim().toLowerCase();
  const list = getState().automations;
  const a = list.find((x) => x.name.toLowerCase() === n) ?? list.find((x) => x.id === name) ?? list.find((x) => n && x.name.toLowerCase().includes(n));
  if (!a) throw new Error(`There's no automation called "${name}". Automations: ${list.map((x) => x.name).join(", ") || "none"}.`);
  return a;
}

function findTask(key: string) {
  const k = key.trim().toUpperCase();
  // proposed tasks (from an outside agent) wait for the user: agents can't find or change them
  const list = getState().tasks.filter((x) => !x.proposed);
  const t = list.find((x) => x.key.toUpperCase() === k) ?? list.find((x) => x.title.toLowerCase() === key.trim().toLowerCase());
  if (!t) throw new Error(`There's no task "${key}".`);
  return t;
}

/** "DeepSeek V4", "deepseek-v4-flash", "same as Brody" or a full ref → a model ref this app can run. */
function resolveModelRef(input: string, fallback: string): string {
  const want = input.trim().toLowerCase();
  if (!want) return fallback;
  const like = want.match(/^same as (.+)$/);
  if (like) return findBot(like[1]!).modelId;
  const connections = allConnections(getState().connections).filter((c) => c.enabled);
  for (const c of connections) {
    for (const m of c.models) {
      const ref = modelRef(c.id, m.id);
      if ([ref.toLowerCase(), m.id.toLowerCase(), m.label.toLowerCase(), `${c.name} ${m.label}`.toLowerCase()].includes(want)) return ref;
    }
  }
  for (const c of connections) {
    const m = c.models.find((x) => x.label.toLowerCase().includes(want) || x.id.toLowerCase().includes(want));
    if (m) return modelRef(c.id, m.id);
  }
  throw new Error(`No connected model matches "${input}". Leave the model out to use the same one as the Chief.`);
}

function schedule(when: string) {
  const parsed = parseAutomation(when);
  if (!parsed.understood) {
    throw new Error(`Couldn't read a schedule from "${when}". Try e.g. "every day at 8am", "weekdays at 9:30", "every monday at 10", "every 30 minutes", "tomorrow at 3pm".`);
  }
  const start = parsed.schedule.start ?? (parsed.schedule.kind === "interval" ? Date.now() + 60_000 : joinDateTime(dateInput(Date.now()), parsed.schedule.time));
  return { ...parsed.schedule, start };
}

function goalIdFor(title: string): string | undefined {
  if (!title) return undefined;
  return getState().goals.find((g) => g.title.toLowerCase() === title.toLowerCase())?.id ?? createGoal(title).id;
}

/* ---------------------------------------------------------------- run */

export async function runWorkspaceAction(action: string, input: Input, actorId: string, threadId?: string): Promise<string> {
  const actor = getState().bots.find((b) => b.id === actorId);
  if (!actor?.chief) throw new Error("Only the Chief of Staff can change the workspace.");
  // asked for by voice: the tasks it starts are that request's work
  const from = threadId ? getState().threads[threadId] : undefined;
  const voiceFrom = from && voiceFromOf(from, from.messages.findLast((m) => m.streaming));

  switch (action) {
    case "create_agent": {
      const name = str(input.name);
      if (!/^[\w .'-]{1,40}$/.test(name)) throw new Error("Give the agent a short name (letters, numbers, spaces).");
      if (getState().bots.some((b) => b.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already an agent called ${name}.`);
      const role = str(input.role) || "General assistant";
      const modelId = resolveModelRef(str(input.model), actor.modelId);
      createBot({ name, role, instructions: str(input.instructions), modelId }, { select: false });
      return `Created agent ${name} (${role}). It's in the sidebar, and teammates can @ask it.`;
    }

    case "update_agent": {
      const bot = findBot(str(input.agent));
      // role, instructions and name are shared with the crew: refuse when the crew's rules don't let this user change the agent
      if (bot.crewAgent && (has(input, "role") || has(input, "instructions") || has(input, "name"))) {
        const me = await crewUserId();
        if (!canEditCrewAgent(getCrewPlan(), me, bot.crewAgent)) throw new Error("Only whoever shared this agent, or the captain, can change it.");
      }
      const patch: Partial<Bot> = {};
      if (has(input, "role")) patch.role = str(input.role);
      if (has(input, "instructions")) patch.instructions = str(input.instructions);
      if (has(input, "model")) patch.modelId = resolveModelRef(str(input.model), bot.modelId);
      if (has(input, "name")) {
        const name = str(input.name);
        if (getState().bots.some((b) => b.id !== bot.id && b.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already an agent called ${name}.`);
        patch.name = name;
        patch.computerLabel = `${name}'s screen`;
      }
      if (Object.keys(patch).length) updateBot(bot.id, patch);
      if (has(input, "budget")) setBudget(bot.id, Number(input.budget) > 0 ? Number(input.budget) : undefined);
      if (typeof input.paused === "boolean") setPaused(bot.id, input.paused);
      return `Updated ${patch.name ?? bot.name}.`;
    }

    case "create_automation": {
      const bot = findBot(str(input.agent) || actor.name);
      const name = str(input.name);
      const prompt = str(input.instructions);
      if (!name || !prompt) throw new Error("An automation needs a name and instructions.");
      const sched = schedule(str(input.when));
      const routine: Automation = {
        id: uid("auto"),
        name,
        botId: bot.id,
        prompt,
        schedule: sched,
        enabled: true,
        nextRun: nextRunAfter(sched, Date.now() - 1),
        type: input.type === "goal" ? "goal" : "task",
        postTo: input.post_to_main === true ? "main" : "run",
        maxMinutes: 180,
        goalId: goalIdFor(str(input.goal)),
      };
      setState((s) => ({ automations: [routine, ...s.automations] }));
      return `Created automation "${name}" for ${bot.name}: ${describeSchedule(sched)}. First run ${formatWhen(routine.nextRun)}. It runs while Clowder is open.`;
    }

    case "update_automation": {
      const a = findAutomation(str(input.automation));
      if (input.delete === true) {
        setState((s) => ({ automations: s.automations.filter((x) => x.id !== a.id) }));
        return `Deleted automation "${a.name}".`;
      }
      const patch: Partial<Automation> = {};
      if (has(input, "name")) patch.name = str(input.name);
      if (has(input, "instructions")) patch.prompt = str(input.instructions);
      if (has(input, "agent")) patch.botId = findBot(str(input.agent)).id;
      if (has(input, "when")) {
        patch.schedule = schedule(str(input.when));
        if (a.trigger === "task-status") { patch.trigger = "schedule"; patch.taskStatus = undefined; }
      }
      if (typeof input.enabled === "boolean") patch.enabled = input.enabled;
      if (patch.schedule || patch.enabled) patch.nextRun = nextAutomationRun({ ...a, ...patch }, Date.now());
      setState((s) => ({ automations: s.automations.map((x) => (x.id === a.id ? { ...x, ...patch } : x)) }));
      const after = { ...a, ...patch };
      return `Updated "${after.name}": ${after.enabled ? `on, ${describeTrigger(after)}${isScheduled(after) ? `, next ${formatWhen(after.nextRun)}` : ""}` : "off"}.`;
    }

    case "create_task": {
      const title = str(input.title);
      if (!title) throw new Error("A task needs a title.");
      const who = str(input.owner).toLowerCase();
      const owner = who === "user" || who === "you" ? "user" : findBot(str(input.owner) || actor.name).id;
      const reviewer = has(input, "reviewer") ? findBot(str(input.reviewer)).id : undefined;
      const parent = has(input, "parent") ? findTask(str(input.parent)).id : undefined;
      const blockedBy = (Array.isArray(input.blocked_by) ? input.blocked_by : []).map((k) => findTask(String(k)).id);
      const start = input.start !== false && owner !== "user";
      const task = createTask(
        { title, description: str(input.done), ownerId: owner, reviewerId: reviewer, approver: input.you_approve === true, parentId: parent, blockedBy, goalId: goalIdFor(str(input.goal)), voiceFrom },
        { start, by: actor.id },
      );
      return `Created ${task.key} "${title}" for ${owner === "user" ? "you" : findBot(owner).name}${start ? " and started it" : ""}. It's on the Tasks page.`;
    }

    case "update_task": {
      const t = findTask(str(input.task));
      const done: string[] = [];
      if (voiceFrom) updateTask(t.id, { voiceFrom });
      if (has(input, "owner")) {
        const o = str(input.owner).toLowerCase();
        reassignTask(t.id, o === "user" || o === "you" ? "user" : findBot(str(input.owner)).id);
        done.push("reassigned");
      }
      if (has(input, "title") || has(input, "done")) {
        updateTask(t.id, { ...(has(input, "title") ? { title: str(input.title) } : {}), ...(has(input, "done") ? { description: str(input.done) } : {}) });
        done.push("edited");
      }
      if (has(input, "comment")) {
        commentTask(t.id, str(input.comment));
        done.push("commented");
      }
      const status = str(input.status);
      if (status === "done") throw new Error("A task is marked done by its owner's work, its reviewer or the user — not by an update.");
      if (status === "cancelled") cancelTask(t.id);
      else if (status === "reopen") reopenTask(t.id);
      else if (["todo", "in_progress", "blocked", "in_review"].includes(status)) setTaskStatus(t.id, status as TaskStatus);
      if (status) done.push(`moved to ${status}`);
      return done.length ? `${t.key}: ${done.join(", ")}.` : `Nothing to change on ${t.key}.`;
    }

    case "set_theme": {
      // same checks as an import: real colours, readable text
      const theme = checkTheme(input, uid("theme"));
      const p = getState().prefs;
      setPrefs({ themes: [...(p.themes ?? []), theme].slice(-30), themeId: theme.id });
      return `Applied the ${theme.name} theme. The user can switch back in Settings → Appearance, or press Ctrl+Alt+Shift+R.`;
    }

    default:
      throw new Error(`Unknown workspace action "${action}".`);
  }
}

/** Carry out the Chief's approved workspace changes for the desktop host. */
export function answerWorkspaceActions(): () => void {
  const api = window.desktop?.workspace;
  if (!api) return () => undefined;
  return api.onAction((id, action, input, actorId, threadId) => {
    runWorkspaceAction(action, input, actorId, threadId)
      .then((text) => api.answer(id, { ok: true, text }))
      .catch((error: unknown) => api.answer(id, { ok: false, text: error instanceof Error ? error.message : String(error) }));
  });
}
