/**
 * Which device runs a job. Every routine and task has a "where it runs":
 *
 *   any    whichever is awake: this PC when it's on, the cloud desktop when it isn't (default)
 *   pc     only a desktop (needs this computer's screen, files or logins)
 *   cloud  only the cloud desktop
 *
 * Before running, a device also claims the job in the database, so two
 * devices never run the same one. Without a database (or in a browser) this
 * computer is the only device and simply runs everything except cloud-only jobs.
 */
import type { RunOn } from "../types";

export const RUN_ON_LABEL: Record<RunOn, string> = {
  any: "Whichever is awake",
  pc: "This PC",
  cloud: "Cloud desktop",
};

/** This copy of the app is a cloud desktop. */
export function isCloud(): boolean {
  return !!window.desktop?.worker;
}

export async function shouldRunHere(runOn: RunOn = "any"): Promise<boolean> {
  const api = window.desktop?.device;
  if (!api) return runOn !== "cloud";
  const me = await api.self().catch(() => null);
  if (me?.paused || me?.revoked) return false;
  const cloud = isCloud();
  if (runOn === "pc") return !cloud;
  if (runOn === "cloud") return cloud;
  // whichever is awake: a desktop always may; the cloud only while no desktop is online
  return cloud ? !(await api.desktopOnline().catch(() => true)) : true;
}

export async function claimJob(job: string, ttlSeconds: number): Promise<boolean> {
  const api = window.desktop?.device;
  if (!api) return true;
  return api.claim(job, ttlSeconds).catch(() => !isCloud());
}

export function releaseJob(job: string): void {
  void window.desktop?.device?.release(job).catch(() => undefined);
}
