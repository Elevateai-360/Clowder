/**
 * The cloud desktop's own loop: once a minute, pick up tasks that are waiting
 * on an agent while no desktop is awake (or that are cloud-only). Routines
 * need nothing extra — the scheduler already asks where each one runs.
 */
import { isCloud, shouldRunHere } from "../lib/devices";
import { openBlockers } from "../lib/tasks";
import { getState } from "./store";
import { isTaskWorking, wakeTask } from "./tasks";

const EVERY_MS = 60_000;
/** a task someone else may be working on is left alone this long */
const QUIET_MS = 3 * 60_000;

async function pickUp(): Promise<void> {
  const s = getState();
  const now = Date.now();
  for (const t of s.tasks) {
    if (t.ownerId === "user" || (t.status !== "todo" && t.status !== "in_progress" && !(t.status === "in_review" && t.reviewStage === "agent"))) continue;
    if (isTaskWorking(t.id) || openBlockers(t, s.tasks).length) continue;
    const runOn = t.runOn ?? "any";
    if (runOn === "pc") continue;
    const last = Math.max(t.updatedAt ?? 0, t.activity.at(-1)?.at ?? 0);
    if (runOn === "any" && now - last < QUIET_MS) continue;
    if (!(await shouldRunHere(runOn))) continue;
    wakeTask(t.id, runOn === "cloud" ? undefined : "The main computer is offline, so the cloud desktop is carrying on with this.");
  }
}

export function startCloudLoop(): () => void {
  if (!isCloud()) return () => undefined;
  const timer = window.setInterval(() => void pickUp(), EVERY_MS);
  window.setTimeout(() => void pickUp(), 20_000);
  return () => window.clearInterval(timer);
}
