// "Allow for this task in this window" (PC vision mode, spec 2026-12-19-pc-vision-mode-design): after the user presses
// it, a run's acting screen_* steps in that one window skip the approval card. The grant ends when the run ends or the
// working window changes; coming back to the window asks again. Paying and deleting still ask (engine.ts permitGranted).
import type { ConfirmCategory } from "../lib/voiceRisk";
import { relaxedCategory, relaxedOutcome, type RiskVerdict } from "./riskJudge";

export class WindowGrants {
  /** run id → the window handle it may act in without asking */
  private granted = new Map<string, number>();

  grant(runId: string, handle: number): void {
    if (handle) this.granted.set(runId, handle);
  }

  allows(runId: string, handle: number): boolean {
    return !!handle && this.granted.get(runId) === handle;
  }

  /** the run's working window is now `handle`: a grant for any other window ends */
  switched(runId: string, handle: number): void {
    const h = this.granted.get(runId);
    if (h !== undefined && h !== handle) this.granted.delete(runId);
  }

  clear(runId: string): void {
    this.granted.delete(runId);
  }

  /** the user tightened a rule: every run's grant ends (spec 2026-12-22-outbound-check-design, goal 3) */
  clearAll(): number {
    const n = this.granted.size;
    this.granted.clear();
    return n;
  }
}

/**
 * A screen_* step in a granted window: run without a card, show the normal card (about `confirm`, if any), or stop.
 * `category`: what its words always ask about (alwaysConfirm); `unclear`: a point with no telling name (unclearCase);
 * `verdict`: the fast check's (null when there was none: no judge, turned off, nothing to see, or not asked).
 */
export function grantedStep(o: { category: ConfirmCategory | null; unclear: boolean; verdict: RiskVerdict | null; aborted: boolean }): { step: "run" } | { step: "stop" } | { step: "card"; confirm?: ConfirmCategory } {
  if (o.category) return { step: "card", confirm: o.category };
  const next = relaxedOutcome(o.verdict, o.aborted);
  if (next === "stop") return { step: "stop" };
  if (next === "ask" && o.verdict) return { step: "card", confirm: relaxedCategory(o.verdict) };
  // an unclear point nobody could check isn't covered by the grant
  if (!o.verdict && o.unclear) return { step: "card" };
  return { step: "run" };
}

/** The window an approval card offers "Allow for this task in this window" for: never on access cards or a risky step's card. */
export function cardWindow(handle: number, access: boolean, confirm?: ConfirmCategory): number {
  return handle && !access && !confirm ? handle : 0;
}
