/**
 * After a hand-off to the browser (checkout, change seats), Settings waits for the payment to land:
 * on window focus and every 5 s for up to 10 minutes it asks the host to pick up payments, re-reads the
 * plan and the credits, and stops once either changed from what they were when the wait began.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { CreditsStatus, CrewPlan } from "../lib/crew";
import { getCrewPlan, refreshCrewPlan } from "../state/crew";

const POLL_MS = 5000;
const GIVE_UP_MS = 10 * 60 * 1000;

const cleanError = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't load your credits.";

// ---- credits, shared by the crew and own-credits groups so one reload updates both ----

interface CreditsState {
  status: CreditsStatus | null;
  error: string | null;
  loading: boolean;
}
let credits: CreditsState = { status: null, error: null, loading: false };
let run = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Re-reads the credits. `quiet` keeps what is on screen (no "Loading…" flash) while it runs. */
export async function loadCredits(quiet = false): Promise<void> {
  const mine = ++run;
  const api = window.desktop?.credits;
  if (!api) {
    credits = { status: null, error: "Clowder credits work in the desktop app.", loading: false };
    emit();
    return;
  }
  if (!quiet) {
    credits = { ...credits, error: null, loading: true };
    emit();
  }
  try {
    const status = await api.status();
    if (mine === run) credits = { status, error: null, loading: false };
  } catch (e) {
    if (mine === run) credits = { ...credits, error: quiet ? credits.error : cleanError(e), loading: false };
  }
  if (mine === run) emit();
}

/**
 * The function's refusals that only mean "no credits here" (a free or lapsed crew, nothing bought).
 * Not a failure for the own-credits group: it shows its empty state instead.
 */
const NO_CREDITS = new Set(["Clowder credits are only for crews on the Crew plan.", "Buy Clowder credits to use them."]);
export const isNoCredits = (error: string | null) => !!error && NO_CREDITS.has(error);

export function useCredits(): CreditsState & { reload: () => void } {
  const state = useSyncExternalStore(subscribe, () => credits);
  // every open re-reads the balance; what is on screen stays until the answer comes
  useEffect(() => {
    void loadCredits(!!credits.status);
  }, []);
  return { ...state, reload: () => void loadCredits() };
}

/** Signed out or into another account: forget the last account's balances and any payment being awaited. */
export function resetPaymentState(): void {
  run++;
  credits = { status: null, error: null, loading: false };
  emit();
  cancelPayment();
  if (listeners.size > 0) void loadCredits(); // a group is on screen: show the new account's balance
}

// ---- the wait ----

type WaitKind = "payment" | "seats";
let waiting: { plan: string; credit: number[] | null; startedAt: number; kind: WaitKind } | null = null;
const waitListeners = new Set<() => void>();
const emitWait = () => waitListeners.forEach((l) => l());

/** What the wait watches in the plan: billing and seats. Any change counts. */
function planPart(plan: CrewPlan | null): string {
  const c = plan?.crew;
  return JSON.stringify([
    plan?.plan ?? null,
    plan?.ownCredits ?? null,
    c ? [c.seats, c.billing?.status ?? null, c.billing?.seats ?? null, c.billing?.currentPeriodEnd ?? null, c.billing?.cancelAtPeriodEnd ?? null] : null,
  ]);
}
/** The balances. Only an increase counts, so spending somewhere else doesn't end the wait. */
const creditPart = (s: CreditsStatus | null): number[] | null => (s ? [s.balanceCents ?? 0, s.remainingCents ?? 0, s.own?.balanceCents ?? 0, s.own?.remainingCents ?? 0] : null);

/** Call right after the browser was opened (or a seat change was sent). */
export function beginPayment(kind: WaitKind = "payment"): void {
  waiting = { plan: planPart(getCrewPlan()), credit: creditPart(credits.status), startedAt: Date.now(), kind };
  emitWait();
}
export function cancelPayment(): void {
  if (!waiting) return;
  waiting = null;
  emitWait();
}
export const usePaymentWaiting = () => useSyncExternalStore((l) => (waitListeners.add(l), () => waitListeners.delete(l)), () => waiting);

/** Rendered once in Plan & billing. Shows the waiting row and drives the polling while a payment is awaited. */
export function PaymentWaitingRow({ children }: { children?: (cancel: () => void, kind: WaitKind) => React.ReactNode }) {
  const w = usePaymentWaiting();
  const active = w !== null;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let busy = false;
    const tick = async () => {
      if (stopped || busy || !waiting) return;
      if (Date.now() - waiting.startedAt > GIVE_UP_MS) return cancelPayment();
      busy = true;
      try {
        await Promise.resolve(window.desktop?.billing?.recover?.()).catch(() => 0);
        await refreshCrewPlan();
        await loadCredits(true);
      } finally {
        busy = false;
      }
      if (stopped || !waiting) return;
      const after = creditPart(credits.status);
      const rose = !!after && !!waiting.credit && after.some((v, i) => v > (waiting?.credit?.[i] ?? 0));
      const changed = planPart(getCrewPlan()) !== waiting.plan || rose;
      if (changed) cancelPayment();
    };
    const timer = window.setInterval(() => void tick(), POLL_MS);
    const onFocus = () => void tick();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [active]);
  // Opening Plan & billing picks up a payment the webhook missed, even with no wait running.
  useEffect(() => {
    let live = true;
    void Promise.resolve(window.desktop?.billing?.recover?.())
      .catch(() => 0)
      .then(async (applied) => {
        if (!live || !(typeof applied === "number" && applied > 0)) return;
        await refreshCrewPlan();
        await loadCredits(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  // leaving Plan & billing ends the wait
  useEffect(() => cancelPayment, []);
  if (!active) return null;
  return <>{children?.(cancelPayment, w.kind)}</>;
}
