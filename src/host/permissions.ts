/// <reference types="node" />
/**
 * The permission engine. Rules live in the main process (userData/policies.json)
 * and every tool call the host runs is checked here before it executes. The
 * page can show and edit rules, but it can't skip the check: the tools only
 * exist on this side.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { record } from "./audit";
import { evaluate, THREAD_ACCESS, type Decision, type PolicyCheck, type PolicyRule, type ThreadAccess } from "./protocol";
import { tighterAccess, tighterDecision, tightened } from "./tighten";

let file = "";
let rules: PolicyRule[] = [];
// a cloud desktop's allow-list, from the host's own settings (CLOWDER_ALLOW); never saved, never synced
let hostRules: PolicyRule[] = [];

/** Cloud desktop: always allow these tool keys ("*" for everything) for every agent. */
export function setHostAllows(keys: string[]): void {
  hostRules = keys
    .map((k) => k.trim())
    .filter((k) => k === "*" || /^[a-z]+(\.[\w-]+)*$/i.test(k))
    .map((tool) => ({ id: `host-${tool}`, agentId: "*", tool, decision: "allow" as const, createdAt: 0 }));
}

/* ------------------------------------------------- per-thread access */

// one choice per thread (Full / Semi-governed / Ask each time / No access), device-local like the rules
let accessFile = "";
let access: Record<string, { level: ThreadAccess; at: number }> = {};
const MAX_THREADS = 2000;
const LABEL: Record<ThreadAccess, string> = { full: "full access", semi: "semi-governed", ask: "ask each time", none: "no access" };

export function threadAccess(threadId: string | undefined): ThreadAccess | undefined {
  return threadId ? access[threadId]?.level : undefined;
}

/** Set (or clear, with null) one thread's access level. */
export function setThreadAccess(threadId: string, level: ThreadAccess | null, agentId?: string): ThreadAccess | undefined {
  if (typeof threadId !== "string" || !/^[\w:.-]{1,120}$/.test(threadId)) throw new Error("invalid thread");
  if (level !== null && !THREAD_ACCESS.includes(level)) throw new Error("invalid access level");
  const before = access[threadId]?.level;
  if (level) access[threadId] = { level, at: Date.now() };
  else delete access[threadId];
  // keep the file small: drop the oldest choices
  const ids = Object.keys(access);
  if (ids.length > MAX_THREADS) for (const id of ids.sort((a, b) => access[a]!.at - access[b]!.at).slice(0, ids.length - MAX_THREADS)) delete access[id];
  const tmp = `${accessFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, threads: access }), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, accessFile);
  if (before !== (level ?? undefined))
    record({ kind: "policy", agentId, decidedBy: "user", summary: level ? `Thread access set: ${LABEL[level]}${before ? ` (was ${LABEL[before]})` : ""}` : "Thread access cleared" });
  // lowered: "Allow for this task in this window" grants end at once
  if (tighterAccess(before, level ?? undefined)) tightened("a thread's access was lowered");
  return threadAccess(threadId);
}

export function initPermissions(dir: string): void {
  accessFile = path.join(dir, "thread-access.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(accessFile, "utf8")) as { threads?: Record<string, { level?: unknown; at?: unknown }> };
    access = {};
    for (const [id, v] of Object.entries(parsed.threads ?? {}))
      if (v && THREAD_ACCESS.includes(v.level as ThreadAccess)) access[id] = { level: v.level as ThreadAccess, at: Number(v.at) || 0 };
  } catch {
    access = {};
  }
  file = path.join(dir, "policies.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { rules?: PolicyRule[] };
    rules = Array.isArray(parsed.rules) ? parsed.rules.filter(valid) : [];
  } catch {
    rules = [];
  }
}

function valid(r: PolicyRule): boolean {
  return (
    !!r &&
    typeof r.id === "string" &&
    typeof r.agentId === "string" &&
    typeof r.tool === "string" &&
    (r.decision === "allow" || r.decision === "ask" || r.decision === "deny")
  );
}

function save(): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, rules }, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function listRules(): PolicyRule[] {
  return rules;
}

export function check(agentId: string, tool: string): PolicyCheck {
  return evaluate(hostRules.length ? [...rules, ...hostRules] : rules, agentId, tool);
}

/** Set (or replace) the rule for one agent/tool pair; `null` removes it. */
export function setRule(agentId: string, tool: string, decision: Decision | null): PolicyRule[] {
  if (typeof agentId !== "string" || typeof tool !== "string" || !agentId || !tool) throw new Error("invalid rule");
  const before = rules.find((r) => r.agentId === agentId && r.tool === tool);
  const was = check(agentId, tool).decision;
  rules = rules.filter((r) => !(r.agentId === agentId && r.tool === tool));
  if (decision) rules.push({ id: randomUUID(), agentId, tool, decision, createdAt: Date.now() });
  save();
  // stricter than before (ask or deny, or an allow removed): "Allow for this task in this window" grants end at once
  if (tighterDecision(was, check(agentId, tool).decision)) tightened("a Permissions rule got stricter");
  record({
    kind: "policy",
    agentId: agentId === "*" ? undefined : agentId,
    tool,
    decision: decision ?? undefined,
    decidedBy: "user",
    summary: decision
      ? `Rule set: ${agentId === "*" ? "every agent" : agentId} · ${tool} → ${decision}${before ? ` (was ${before.decision})` : ""}`
      : `Rule removed: ${agentId === "*" ? "every agent" : agentId} · ${tool}`,
  });
  return rules;
}
// Rules are deliberately device-local and never synced: whoever can write to
// the database must not be able to widen what agents may do on this machine.
