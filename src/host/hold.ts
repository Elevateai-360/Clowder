// A held run (voice head start, spec 2026-12-22): the Chief starts on a partial transcript while the user still talks.
// Reads that need no approval card go ahead; every other step waits until the page releases the run or it is stopped.
import { HELD_READ_KEYS } from "../lib/headStart";
import { voiceDecision, type ThreadAccess } from "./protocol";
import type { ScreenLease } from "./screenLease";

export interface Hold {
  readonly open: boolean;
  /** "open" once released (at once if it already is); "aborted" when the run is stopped first */
  wait(signal: AbortSignal): Promise<"open" | "aborted">;
  /** the words are final: every waiting step goes on, and later steps don't wait */
  release(): void;
}

export function createHold(): Hold {
  let open = false;
  const waiters = new Set<() => void>();
  return {
    get open() {
      return open;
    },
    wait(signal) {
      if (open) return Promise.resolve("open");
      if (signal.aborted) return Promise.resolve("aborted");
      return new Promise((resolve) => {
        const onOpen = () => {
          signal.removeEventListener("abort", onAbort);
          resolve("open");
        };
        const onAbort = () => {
          waiters.delete(onOpen);
          resolve("aborted");
        };
        waiters.add(onOpen);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    release() {
      if (open) return;
      open = true;
      for (const go of [...waiters]) go();
      waiters.clear();
    },
  };
}

/**
 * Whether one step of a held run may go now. `go-brief`: a screen read while the screen is free or this run's; it takes
 * the screen for that one step only (gateStep), so a run waiting at the gate never holds it.
 */
export function holdStep(o: {
  open: boolean;
  key: string;
  verdict: "allow" | "ask" | "deny";
  level: ThreadAccess | undefined;
  chief: boolean;
  leaseHolder: string | null;
  runId: string;
}): "go" | "go-brief" | "wait" {
  if (o.open) return "go";
  if (!HELD_READ_KEYS.has(o.key) || o.verdict === "deny") return "wait";
  if (
    o.verdict !== "allow" &&
    voiceDecision(o.level, false, o.key, o.chief) !== "allow"
  )
    return "wait";
  if (o.key === "computer.read")
    return o.leaseHolder !== null && o.leaseHolder !== o.runId
      ? "wait"
      : "go-brief";
  return "go";
}

/**
 * The gate at the top of every step of a run (guardStep). `go`: today's path. `go-brief`: a held screen read took the
 * free screen without waiting in line; the caller runs the step as usual and then gives the screen back. `stopped`:
 * the run was stopped while the step waited. A step that may not go yet waits here for release, holding nothing.
 */
export async function gateStep(o: {
  hold: Hold | undefined;
  signal: AbortSignal;
  key: string;
  verdict: "allow" | "ask" | "deny";
  level: ThreadAccess | undefined;
  chief: boolean;
  /** a "Hey Chief" run: its always-confirm category (src/lib/voiceRisk.ts alwaysConfirm) would raise a card or the risk judge */
  voice: boolean;
  confirm: string | null;
  runId: string;
  name?: string;
  lease: Pick<ScreenLease, "holder" | "tryTake">;
}): Promise<"go" | "go-brief" | "stopped"> {
  const { hold } = o;
  if (!hold || hold.open) return "go";
  const step = holdStep({
    open: false,
    key: o.key,
    verdict: o.verdict,
    level: o.level,
    chief: o.chief,
    leaseHolder: o.lease.holder(),
    runId: o.runId,
  });
  if (step !== "wait" && !(o.voice && o.confirm !== null)) {
    if (step === "go") return "go";
    // the screen is already this run's: the step uses it as any step would
    if (o.lease.holder() === o.runId) return "go";
    if (o.lease.tryTake(o.runId, o.name)) return "go-brief";
  }
  return (await hold.wait(o.signal)) === "open" ? "go" : "stopped";
}

/** A held run can't be made for a CLI agent (its steps can't be held), so the request is refused, never run unheld. */
export function heldRefused(req: { held?: unknown; engine?: unknown }): boolean {
  return req.held === true && !!req.engine;
}
