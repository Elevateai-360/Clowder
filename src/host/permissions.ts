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
import { evaluate, type Decision, type PolicyCheck, type PolicyRule } from "./protocol";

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

export function initPermissions(dir: string): void {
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
  rules = rules.filter((r) => !(r.agentId === agentId && r.tool === tool));
  if (decision) rules.push({ id: randomUUID(), agentId, tool, decision, createdAt: Date.now() });
  save();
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
