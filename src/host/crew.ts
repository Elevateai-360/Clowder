/**
 * Crew plan, main-process half: crews, invites and the plan summary, all
 * through the Supabase RPCs (the database enforces who may do what).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeEmail } from "../lib/agentSnapshot";
import { effectiveRules, type CrewEvent, type CrewPlan, type CrewRules } from "../lib/crew";
import { friendly } from "./share";

export interface CrewDeps {
  client: () => SupabaseClient | null;
}

const UUID = /^[0-9a-f-]{36}$/i;

function signedIn(d: CrewDeps): SupabaseClient {
  const client = d.client();
  if (!client) throw new Error("Sign in to use a Crew plan.");
  return client;
}

async function call(d: CrewDeps, name: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await signedIn(d).rpc(name, args);
  if (error) throw new Error(friendly(error.message));
  return data;
}

function cleanName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new Error("Give the crew a name.");
  if (name.length > 60) throw new Error("Crew names can be at most 60 characters.");
  return name;
}

function cleanId(raw: unknown, what: string): string {
  if (typeof raw !== "string" || !UUID.test(raw)) throw new Error(`Unknown ${what}.`);
  return raw;
}

/** The caller's plan, or null when signed out or Supabase isn't configured. */
export async function plan(d: CrewDeps): Promise<CrewPlan | null> {
  if (!d.client()) return null;
  return withRules((await call(d, "my_plan")) as Record<string, any>);
}

/** Old servers send no rules or only some: read the missing ones as the defaults. */
/** The server's billing keys are snake_case; the rest of the plan is already camelCase. Absent ones default safely. */
function withRules(raw: Record<string, any>): CrewPlan {
  if (!raw || typeof raw !== "object") return raw as never;
  const { own_credits, ...rest } = raw;
  const p = { ...rest, ownCredits: own_credits === true } as CrewPlan;
  if (!raw.crew) return p;
  const { billing, comped, ...crew } = raw.crew;
  return {
    ...p,
    crew: {
      ...crew,
      rules: effectiveRules(crew.rules),
      comped: comped === true,
      billing:
        billing && typeof billing === "object"
          ? {
              status: String(billing.status ?? ""),
              seats: Number(billing.seats) || 0,
              currentPeriodEnd: typeof billing.current_period_end === "string" ? billing.current_period_end : null,
              cancelAtPeriodEnd: billing.cancel_at_period_end === true,
            }
          : null,
    },
  };
}

const RULE_KEYS = ["share_agents", "edit_agents", "publish_library", "share_outside"] as const;

/** Change some rules (captain only; the server checks). Returns the rules now in force. */
export async function setRules(d: CrewDeps, patch: unknown): Promise<CrewRules> {
  const src = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const rules: Record<string, unknown> = {};
  for (const k of RULE_KEYS) if (src[k] !== undefined) rules[k] = src[k];
  if (!Object.keys(rules).length) throw new Error("Pick a rule to change.");
  return effectiveRules(await call(d, "set_crew_rules", { rules }));
}

/** The crew's activity log, newest first (captain only; the server checks). Page with `before`, the smallest id seen. */
export async function activity(d: CrewDeps, opts?: { before?: unknown; member?: unknown; page?: unknown }): Promise<CrewEvent[]> {
  const before = typeof opts?.before === "number" && Number.isFinite(opts.before) ? Math.floor(opts.before) : null;
  const member = opts?.member == null ? null : cleanId(opts.member, "crewmate");
  const page = typeof opts?.page === "number" && Number.isFinite(opts.page) ? Math.min(100, Math.max(1, Math.floor(opts.page))) : 50;
  const rows = await call(d, "crew_activity", { before, member, page });
  if (!Array.isArray(rows)) return [];
  return rows.map((r: Record<string, unknown>) => ({
    id: Number(r.id),
    at: String(r.at),
    actorId: typeof r.actor_id === "string" ? r.actor_id : null,
    actorName: String(r.actor_name ?? ""),
    kind: String(r.kind),
    subject: typeof r.subject === "string" ? r.subject : null,
    detail: r.detail && typeof r.detail === "object" && !Array.isArray(r.detail) ? (r.detail as Record<string, unknown>) : {},
  }));
}

export async function createCrew(d: CrewDeps, name: unknown): Promise<void> {
  await call(d, "create_crew", { name: cleanName(name) });
}

export async function renameCrew(d: CrewDeps, name: unknown): Promise<void> {
  await call(d, "rename_crew", { name: cleanName(name) });
}

export async function invite(d: CrewDeps, email: unknown): Promise<void> {
  const e = typeof email === "string" ? normalizeEmail(email) : null;
  if (!e) throw new Error("That doesn't look like an email address.");
  await call(d, "invite_crewmate", { email: e });
}

export async function revokeInvite(d: CrewDeps, id: unknown): Promise<void> {
  await call(d, "revoke_crew_invite", { id: cleanId(id, "invite") });
}

export async function respondInvite(d: CrewDeps, id: unknown, accept: unknown): Promise<void> {
  await call(d, "respond_crew_invite", { id: cleanId(id, "invite"), accept: accept === true });
}

export async function removeMember(d: CrewDeps, userId: unknown): Promise<void> {
  await call(d, "remove_crewmate", { user_id: cleanId(userId, "crewmate") });
}

export async function leave(d: CrewDeps): Promise<void> {
  await call(d, "leave_crew");
}

export async function deleteCrew(d: CrewDeps): Promise<void> {
  await call(d, "delete_crew");
}
