/**
 * The agent editor's Save: only what was changed in the form. The form copies
 * the agent when it opens, and a crew agent can change meanwhile (a crewmate's
 * edit pulled by a poll), so writing back every field would undo theirs.
 * Pure; the editor builds `opened` and `form` with the same function, so a value
 * the form only normalises (a /command name, an unset switch) never counts as a change.
 */
import { same } from "./crewSetup";
import type { Bot, SlashCommand } from "../types";

type Patch = Partial<Bot>;
const ITEMS = new Set(["skills", "disabledTools", "commands"]);

/** Ids added and removed in the form, laid over the agent's list as it is now. */
function mergeIds(opened: string[], form: string[], now: string[]): string[] | null {
  const removed = new Set(opened.filter((id) => !form.includes(id)));
  const added = form.filter((id) => !opened.includes(id));
  if (!removed.size && !added.length) return null;
  const out = now.filter((id) => !removed.has(id));
  for (const id of added) if (!out.includes(id)) out.push(id);
  return out;
}

/** /commands (by name, any case) removed, added or edited in the form, laid over the agent's commands as they are now. */
function mergeCommands(opened: SlashCommand[], form: SlashCommand[], now: SlashCommand[]): SlashCommand[] | null {
  const key = (c: SlashCommand) => c.name.toLowerCase();
  const was = new Map(opened.map((c) => [key(c), c]));
  const is = new Map(form.map((c) => [key(c), c]));
  const removed = new Set([...was.keys()].filter((k) => !is.has(k)));
  const changed = form.filter((c) => !same(was.get(key(c)), c));
  if (!removed.size && !changed.length) return null;
  const out = now.filter((c) => !removed.has(key(c)));
  for (const c of changed) {
    const at = out.findIndex((x) => key(x) === key(c));
    if (at >= 0) out[at] = c;
    else out.push(c);
  }
  return out;
}

/**
 * The fields of `form` that differ from `opened` (the same form as it opened).
 * skills, disabledTools and commands change per item on top of `now` (the agent
 * as it is at Save), so items the form didn't touch stay as the agent has them.
 */
export function changedFields(opened: Patch, form: Patch, now: Pick<Bot, "skills" | "disabledTools" | "commands">): Patch {
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(opened), ...Object.keys(form)]) as Set<keyof Bot>) {
    if (ITEMS.has(k)) continue;
    if (!same(opened[k], form[k])) out[k] = form[k];
  }
  const skills = mergeIds(opened.skills ?? [], form.skills ?? [], now.skills ?? []);
  if (skills) out.skills = skills;
  const tools = mergeIds(opened.disabledTools ?? [], form.disabledTools ?? [], now.disabledTools ?? []);
  if (tools) out.disabledTools = tools;
  const commands = mergeCommands(opened.commands ?? [], form.commands ?? [], now.commands ?? []);
  if (commands) out.commands = commands;
  return out as Patch;
}
