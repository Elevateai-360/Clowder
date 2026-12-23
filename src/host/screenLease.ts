/**
 * One agent on This PC at a time (the screen lease).
 *
 * The first run that uses a This PC tool holds the screen until its run ends or it has made no
 * screen action for 60 s. Other runs wait in line; the Chief's voice thread goes ahead of ordinary
 * waiters (never ahead of the holder). The user taking over still pauses whoever holds it
 * (takeover.ts), and a waiting run that is stopped leaves the line.
 */
import type { ToolOutcome } from "../lib/tools";
import type { ToolActivity } from "../types";

/** a holder that made no screen action for this long hands the screen on */
export const LEASE_IDLE_MS = 60_000;

export interface LeaseWait {
  /** how long the run waited; 0 when it got the screen straight away (or was stopped) */
  waitedMs: number;
  stopped: boolean;
}

interface Waiter {
  runId: string;
  name: string;
  priority: boolean;
  since: number;
  done: (w: LeaseWait) => void;
}

export class ScreenLease {
  private current: { runId: string; name: string } | null = null;
  private queue: Waiter[] = [];
  private timer: unknown;
  /** screen steps the holder has in progress (approval card, take-over wait, the action itself) */
  private busy = 0;
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(o: { now?: () => number; idleMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void } = {}) {
    this.now = o.now ?? Date.now;
    this.idleMs = o.idleMs ?? LEASE_IDLE_MS;
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  /** Get the screen for a run: at once when it's free or already this run's, otherwise wait in line. */
  acquire(runId: string, o: { name?: string; priority?: boolean; signal?: AbortSignal; onWait?: (holderName: string) => void } = {}): Promise<LeaseWait> {
    const name = o.name || "another agent";
    if (this.current?.runId === runId) return Promise.resolve({ waitedMs: 0, stopped: false });
    if (o.signal?.aborted) return Promise.resolve({ waitedMs: 0, stopped: true });
    if (!this.current && !this.queue.length) {
      this.grant(runId, name);
      return Promise.resolve({ waitedMs: 0, stopped: false });
    }
    const queued = this.queue.find((w) => w.runId === runId);
    if (queued) {
      // the same run asking again while it waits (two tools at once): share the one place in line
      return new Promise((resolve) => {
        const prev = queued.done;
        queued.done = (w) => {
          prev(w);
          resolve(w);
        };
      });
    }
    return new Promise((resolve) => {
      // ends every call sharing this place in line, not just the first
      const onAbort = () => {
        this.queue = this.queue.filter((w) => w !== waiter);
        waiter.done({ waitedMs: 0, stopped: true });
      };
      const waiter: Waiter = {
        runId,
        name,
        priority: !!o.priority,
        since: this.now(),
        done: (w) => {
          o.signal?.removeEventListener("abort", onAbort);
          resolve(w);
        },
      };
      // priority waiters go after the priority waiters already in line, ahead of everyone else
      const at = waiter.priority ? this.queue.findIndex((w) => !w.priority) : -1;
      if (at >= 0) this.queue.splice(at, 0, waiter);
      else this.queue.push(waiter);
      o.signal?.addEventListener("abort", onAbort, { once: true });
      o.onWait?.(this.current?.name ?? this.queue[0]?.name ?? "another agent");
    });
  }

  /** Take the screen only if it's free with nobody in line (or already this run's); never waits in line. */
  tryTake(runId: string, name?: string): boolean {
    if (this.current?.runId === runId) return true;
    if (this.current || this.queue.length) return false;
    this.grant(runId, name || "another agent");
    return true;
  }

  /** The holder started a screen step: its lease doesn't run out until the step ends. */
  begin(runId: string): void {
    if (this.current?.runId !== runId) return;
    this.busy += 1;
    this.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** The holder's screen step ended: the idle count starts again. */
  end(runId: string): void {
    if (this.current?.runId !== runId || this.busy === 0) return;
    this.busy -= 1;
    if (this.busy === 0) this.startIdle();
  }

  /** The holder made a screen action: restart its idle count. */
  touch(runId: string): void {
    if (this.current?.runId === runId && this.busy === 0) this.startIdle();
  }

  /** Give back a screen taken for one step (a held run's read): only if this run has it and no screen step of it is
   *  in progress; otherwise a no-op that returns false. */
  releaseIfIdle(runId: string): boolean {
    if (this.current?.runId !== runId || this.busy > 0) return false;
    this.release(runId);
    return true;
  }

  /** The run ended (or its lease ran out): hand the screen on, or leave the line. */
  release(runId: string): void {
    if (this.current?.runId === runId) {
      this.current = null;
      this.clearTimer(this.timer);
      this.timer = undefined;
      this.next();
      return;
    }
    const w = this.queue.find((q) => q.runId === runId);
    if (w) {
      this.queue = this.queue.filter((q) => q !== w);
      w.done({ waitedMs: 0, stopped: true });
    }
  }

  holder(): string | null {
    return this.current?.runId ?? null;
  }

  waiting(): string[] {
    return this.queue.map((w) => w.runId);
  }

  private next(): void {
    const w = this.queue.shift();
    if (!w) return;
    this.grant(w.runId, w.name);
    w.done({ waitedMs: Math.max(1, this.now() - w.since), stopped: false });
  }

  private grant(runId: string, name: string): void {
    this.current = { runId, name };
    this.busy = 0;
    this.startIdle();
  }

  private startIdle(): void {
    this.clearTimer(this.timer);
    const runId = this.current?.runId;
    this.timer = this.setTimer(() => {
      if (runId && this.current?.runId === runId) this.release(runId);
    }, this.idleMs);
  }
}

/**
 * The guard step before a This PC tool: wait for the screen, showing the wait in the run's reply.
 * After a wait a read goes ahead, but a click or typing is not run: the other agent may have changed
 * the windows, so the agent must read again first.
 */
export async function screenLeaseFor(
  lease: ScreenLease,
  o: { runId: string; key: string; name?: string; priority: boolean; signal: AbortSignal; emit: (a: ToolActivity) => void; seq: () => number },
): Promise<{ proceed: true } | { proceed: false; outcome: ToolOutcome }> {
  let id = "";
  const got = await lease.acquire(o.runId, {
    name: o.name,
    priority: o.priority,
    signal: o.signal,
    onWait: (holder) => {
      id = `screen-wait-${o.seq()}`;
      o.emit({ id, name: "screen_wait", detail: `${holder} is using it`, status: "running" });
    },
  });
  if (got.stopped) {
    if (id) o.emit({ id, name: "screen_wait", status: "stopped" });
    return { proceed: false, outcome: { text: "Stopped while waiting for the screen. Don't touch the screen again in this reply.", stopped: true } };
  }
  // decided by the wait itself: a second call sharing the place in line shows no pill but waited too
  if (got.waitedMs === 0) return { proceed: true };
  const secs = Math.max(1, Math.round(got.waitedMs / 1000));
  if (id) o.emit({ id, name: "screen_waited", detail: `${secs}s`, status: "done" });
  if (o.key !== "computer.act") return { proceed: true };
  return {
    proceed: false,
    outcome: {
      text: `Waited about ${secs}s for the screen while another agent used it, so this action was NOT run. Windows, focus and control numbers may have changed: list or read the window again (computer_windows / computer_read) before you act.`,
      held: true,
    },
  };
}

/**
 * Who last used the screen (an agent in a thread). The windows and the numbered controls are shared,
 * so a click or typing from anyone else may hit what the other agent read: read again first.
 */
export class ScreenOwner {
  private last: string | null = null;

  used(who: string): void {
    this.last = who;
  }

  /** someone else used the screen since `who` last did */
  stale(who: string): boolean {
    return this.last !== null && this.last !== who;
  }
}

/** the "Waiting for the screen" / "Waited for the screen" chips: status shown in a reply, not steps the agent took */
export const WAIT_CHIPS = new Set(["screen_wait", "screen_waited"]);

/** The steps an agent actually took (for learning): the wait chips left out. */
export function agentSteps(tools: ToolActivity[] | undefined): ToolActivity[] {
  return (tools ?? []).filter((t) => !WAIT_CHIPS.has(t.name));
}
