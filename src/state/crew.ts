/**
 * The Crew plan as this page sees it: the signed-in user's plan, crew, and invites sent to them.
 * `null` means signed out, no accounts, or not loaded yet; the page then shows the plain Free plan.
 */
import { useSyncExternalStore } from "react";
import type { CrewPlan, CrewRules } from "../lib/crew";
import { toast } from "./actions";

let current: CrewPlan | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let inFlight: Promise<void> | null = null;
/** bumped by every new refresh and by clearCrewPlan, so only the latest answer lands */
let generation = 0;

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

export function useCrewPlan(): CrewPlan | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/** The plan as last read; null when signed out or not loaded yet. */
export const getCrewPlan = (): CrewPlan | null => current;

export function refreshCrewPlan(): Promise<void> {
  const api = window.desktop?.crew;
  if (!api) return Promise.resolve();
  if (inFlight) return inFlight;
  const mine = ++generation;
  const run = api
    .plan()
    .then((plan) => {
      if (mine !== generation) return; // a newer refresh or a sign-out came after this one
      current = plan;
      emit();
    })
    .catch(() => undefined) // offline or signed out: keep what we had
    .finally(() => {
      if (inFlight === run) inFlight = null;
    });
  inFlight = run;
  return run;
}

/** Signed out: forget the plan, and drop any answer still on its way. */
export function clearCrewPlan(): void {
  generation++;
  inFlight = null;
  if (current === null) return;
  current = null;
  emit();
}

/** Run one change, toast a failure, refresh either way. True on success. */
async function change(run: (api: NonNullable<NonNullable<typeof window.desktop>["crew"]>) => Promise<void>): Promise<boolean> {
  const api = window.desktop?.crew;
  if (!api) {
    toast("Crew plan needs the desktop app.");
    return false;
  }
  let ok = true;
  try {
    await run(api);
  } catch (e) {
    ok = false;
    toast(cleanError(e));
  }
  inFlight = null; // a refresh started before this change may hold stale data
  await refreshCrewPlan();
  return ok;
}

export const createCrew = (name: string) => change((a) => a.createCrew(name));
export const renameCrew = (name: string) => change((a) => a.renameCrew(name));
export const inviteCrewmate = (email: string) => change((a) => a.invite(email));
export const revokeCrewInvite = (id: string) => change((a) => a.revokeInvite(id));
export const respondCrewInvite = (id: string, accept: boolean) => change((a) => a.respondInvite(id, accept));
export const removeCrewmate = (userId: string) => change((a) => a.removeMember(userId));
export const leaveCrew = () => change((a) => a.leave());
export const deleteCrew = () => change((a) => a.deleteCrew());
export const setCrewRules = (patch: Partial<CrewRules>) => change((a) => a.setRules(patch).then(() => undefined));
