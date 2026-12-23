/**
 * Time limits that hold up across sleep (docs/superpowers/specs/2026-12-23-background-reliability-design.md).
 *
 * Nothing here waits on one long timer: a limit is counted on a short tick (the scheduler's 30 s), and each tick adds
 * at most MAX_STEP of time, so hours spent asleep between two ticks count as one minute, not as hours of work.
 */

/** the most one tick may add: a longer gap is the computer sleeping, not the run working */
export const MAX_STEP = 60_000;
/**
 * How long a run may ignore Stop before the page forces it off: two minutes of awake time. A tick after a sleep adds
 * at most a minute, so a Stop sent just before the PC slept isn't forced on the first tick after it wakes.
 */
export const FORCE_AFTER = 120_000;

export interface WorkClock {
  /** how long the run may work, in ms */
  budget: number;
  /** awake time counted so far */
  used: number;
  /** when it was last counted */
  last: number;
}

export function startWork(budget: number, now: number): WorkClock {
  return { budget, used: 0, last: now };
}

/** Count the time since the last tick (at most MAX_STEP). True once the budget is used up. */
export function countWork(w: WorkClock, now: number): boolean {
  const step = Math.max(0, now - w.last);
  w.used += Math.min(step, MAX_STEP);
  w.last = now;
  return w.used >= w.budget;
}

/**
 * Runs that were told to stop, and when. `check` forces off the ones still going FORCE_AFTER later (awake time,
 * counted like a WorkClock). The page calls it on a short timer after each Stop and on every scheduler tick.
 */
export function createStopWatch(deps: { now: () => number; isLive: (runId: string) => boolean; force: (runId: string) => void }) {
  const stopping = new Map<string, WorkClock>();
  return {
    /** a Stop was sent to this run (a second Stop doesn't restart the count) */
    stopped(runId: string): void {
      if (!stopping.has(runId)) stopping.set(runId, startWork(FORCE_AFTER, deps.now()));
    },
    /** force off every run that still hasn't ended FORCE_AFTER after its Stop */
    check(): string[] {
      const forced: string[] = [];
      const now = deps.now();
      for (const [runId, clock] of [...stopping]) {
        if (!deps.isLive(runId)) {
          stopping.delete(runId);
          continue;
        }
        if (!countWork(clock, now)) continue;
        stopping.delete(runId);
        forced.push(runId);
        deps.force(runId);
      }
      return forced;
    },
    pending(): number {
      return stopping.size;
    },
    /** still waiting to see whether this run ends */
    isPending(runId: string): boolean {
      return stopping.has(runId);
    },
  };
}
