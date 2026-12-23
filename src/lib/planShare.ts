/**
 * How much of the user's ChatGPT plan background work may use
 * (docs/superpowers/specs/2026-12-23-background-reliability-design.md, goal 3).
 *
 * Background work (automations, the nightly review, Bot API and Slack runs while nobody is at the PC) stays under a
 * share of the plan, so the user can still chat. Where the plan's use comes from, in order of trust:
 * 1. a usage-limit reply: background work waits until the reset it gives (or an hour);
 * 2. plan-window headers on ChatGPT responses (Codex-style `x-codex-primary-used-percent` and friends), when sent;
 * 3. otherwise a count: at most share% × 40 background runs per rolling 5 hours.
 * Chats the user starts are never held back.
 */

export const PLAN_SHARE_CHOICES = [0, 50, 70, 80, 90] as const;
export const DEFAULT_PLAN_SHARE = 80;
/** background runs per 5 hours that stand for a whole plan, when nothing better is readable */
export const RUNS_PER_PLAN = 40;
export const COUNT_WINDOW = 5 * 3_600_000;
/** how long a limit reply without a reset time holds background work */
export const LIMIT_PAUSE = 3_600_000;
/** a header reading without a reset time is trusted this long */
const READING_LIFE = 3_600_000;

/** One plan window as the headers describe it. */
export interface PlanWindow {
  /** "5-hour", "weekly", … */
  window: string;
  percent: number;
  resetsAt?: number;
}

/** What a ChatGPT response said about the plan: its windows, or that the limit was reached. */
export type PlanSignal = { kind: "reading"; windows: PlanWindow[] } | { kind: "limit"; until?: number };

export interface PlanShareState {
  /** the latest header reading per connection */
  readings: Record<string, { at: number; windows: PlanWindow[] }>;
  /** a usage-limit reply per connection: background work waits until `until` */
  limits: Record<string, { at: number; until: number }>;
  /** when background runs started, per connection, for the count */
  runs: Record<string, number[]>;
}

export const EMPTY_PLAN_SHARE: PlanShareState = { readings: {}, limits: {}, runs: {} };

/** The setting, read safely: 0 is off. */
export function shareSetting(pref: number | undefined): number {
  return pref === undefined || !(PLAN_SHARE_CHOICES as readonly number[]).includes(pref) ? DEFAULT_PLAN_SHARE : pref;
}

function windowName(minutes: number | undefined, fallback: string): string {
  if (!minutes || !Number.isFinite(minutes) || minutes <= 0) return fallback;
  if (minutes === 300) return "5-hour";
  if (minutes === 10_080) return "weekly";
  if (minutes === 1_440) return "daily";
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

/** A time the server gave as epoch seconds or ms, an ISO date, or seconds from now. */
function resetTime(at: string | number | null | undefined, after: string | number | null | undefined, now: number): number | undefined {
  if (at !== null && at !== undefined && `${at}`.trim()) {
    const n = Number(at);
    if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    const parsed = Date.parse(String(at));
    if (Number.isFinite(parsed)) return parsed;
  }
  if (after !== null && after !== undefined && `${after}`.trim()) {
    const s = Number(after);
    if (Number.isFinite(s) && s >= 0) return now + s * 1000;
  }
  return undefined;
}

/**
 * The plan windows in a response's headers, if it sent any: Codex-style
 * `x-codex-{primary,secondary}-used-percent`, `-window-minutes`, `-reset-at` / `-reset-after-seconds`.
 */
export function readPlanHeaders(get: (name: string) => string | null, now: number): PlanWindow[] | undefined {
  const windows: PlanWindow[] = [];
  for (const [slot, fallback] of [["primary", "5-hour"], ["secondary", "weekly"]] as const) {
    const raw = get(`x-codex-${slot}-used-percent`);
    if (raw === null || !raw.trim()) continue;
    const percent = Number(raw);
    if (!Number.isFinite(percent)) continue;
    const minutes = Number(get(`x-codex-${slot}-window-minutes`) ?? "");
    const resetsAt = resetTime(get(`x-codex-${slot}-reset-at`), get(`x-codex-${slot}-reset-after-seconds`), now);
    windows.push({ window: windowName(minutes, fallback), percent: Math.max(0, Math.min(100, percent)), ...(resetsAt ? { resetsAt } : {}) });
  }
  return windows.length ? windows : undefined;
}

/** When a usage-limit reply says the limit resets: from its body (`resets_at`, `resets_in_seconds`) or headers. */
export function limitResetFrom(body: { resets_at?: unknown; resets_in_seconds?: unknown } | undefined, get: (name: string) => string | null, now: number): number | undefined {
  const num = (v: unknown) => (typeof v === "number" || typeof v === "string" ? v : undefined);
  return (
    resetTime(num(body?.resets_at), num(body?.resets_in_seconds), now) ??
    resetTime(get("x-codex-primary-reset-at"), get("x-codex-primary-reset-after-seconds"), now) ??
    resetTime(null, get("retry-after"), now)
  );
}

/** Is this error code the plan's usage limit? */
export function isPlanLimitCode(code: string | undefined): boolean {
  return code === "usage_limit_reached" || code === "subscription_sharing_usage_limit_exceeded";
}

/** Fold a signal from a ChatGPT response into the state. */
export function applySignal(s: PlanShareState, connectionId: string, signal: PlanSignal, now: number): PlanShareState {
  if (signal.kind === "limit") {
    const until = signal.until && signal.until > now ? signal.until : now + LIMIT_PAUSE;
    return { ...s, limits: { ...s.limits, [connectionId]: { at: now, until } } };
  }
  return { ...s, readings: { ...s.readings, [connectionId]: { at: now, windows: signal.windows } } };
}

/** A background run started on this connection (for the count). */
export function noteRun(s: PlanShareState, connectionId: string, now: number): PlanShareState {
  const recent = (s.runs[connectionId] ?? []).filter((t) => now - t < COUNT_WINDOW);
  return { ...s, runs: { ...s.runs, [connectionId]: [...recent, now].slice(-500) } };
}

/** How full the plan looks right now, and from what. */
export interface PlanLook {
  source: "limit" | "headers" | "count";
  percent: number;
  /** the window the percent is for (headers), or "5-hour" for the count */
  window?: string;
  resetsAt?: number;
  /** the count: background runs in the last 5 hours, and how many the share allows */
  runs?: number;
  allowed?: number;
}

function liveReading(s: PlanShareState, connectionId: string, now: number): PlanWindow[] | undefined {
  const r = s.readings[connectionId];
  if (!r || now - r.at > COUNT_WINDOW) return undefined;
  // a window whose reset has passed is empty again; one without a reset time is trusted for an hour
  return r.windows.map((w) => (w.resetsAt ? (w.resetsAt <= now ? { ...w, percent: 0 } : w) : now - r.at > READING_LIFE ? { ...w, percent: 0 } : w));
}

/** The current reading for one connection (for Settings → Spending). `share` only sizes the count. */
export function planLook(s: PlanShareState, connectionId: string, share: number, now: number): PlanLook {
  const limit = s.limits[connectionId];
  if (limit && limit.until > now) return { source: "limit", percent: 100, resetsAt: limit.until };
  const windows = liveReading(s, connectionId, now);
  if (windows?.length) {
    const worst = [...windows].sort((a, b) => b.percent - a.percent || (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0]!;
    return { source: "headers", percent: worst.percent, window: worst.window, ...(worst.resetsAt ? { resetsAt: worst.resetsAt } : {}) };
  }
  const recent = (s.runs[connectionId] ?? []).filter((t) => now - t < COUNT_WINDOW).sort((a, b) => a - b);
  const allowed = Math.max(1, Math.round((share || DEFAULT_PLAN_SHARE) / 100 * RUNS_PER_PLAN));
  return { source: "count", percent: Math.round((recent.length / RUNS_PER_PLAN) * 100), window: "5-hour", runs: recent.length, allowed, ...(recent[0] ? { resetsAt: recent[0] + COUNT_WINDOW } : {}) };
}

/** Why background work waits on a connection, and until when. */
export interface PlanWait {
  until: number;
  look: PlanLook;
}

/** Should a background run on this connection wait? null when it may go (or the setting is off). */
export function planWait(s: PlanShareState, connectionId: string, share: number, now: number): PlanWait | null {
  if (!share) return null;
  const limit = s.limits[connectionId];
  if (limit && limit.until > now) return { until: limit.until, look: planLook(s, connectionId, share, now) };
  const windows = liveReading(s, connectionId, now);
  if (windows?.length) {
    const over = windows.filter((w) => w.percent >= share);
    if (!over.length) return null;
    const r = s.readings[connectionId]!;
    // every window over the share has to reset first; one without a reset time is read again in an hour
    const until = Math.max(...over.map((w) => w.resetsAt ?? r.at + READING_LIFE));
    return { until, look: planLook(s, connectionId, share, now) };
  }
  const recent = (s.runs[connectionId] ?? []).filter((t) => now - t < COUNT_WINDOW).sort((a, b) => a - b);
  const allowed = Math.max(1, Math.round((share / 100) * RUNS_PER_PLAN));
  if (recent.length < allowed) return null;
  // it may go again once enough runs have left the window to be under the allowance
  return { until: recent[recent.length - allowed]! + COUNT_WINDOW, look: planLook(s, connectionId, share, now) };
}

/** "3:40 pm", or "Tue 3:40 pm" when it isn't today. */
export function clockTime(at: number, now: number): string {
  const d = new Date(at);
  const h = d.getHours();
  const time = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
  if (new Date(now).toDateString() === d.toDateString()) return time;
  return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
}

/** The routine's last outcome while it waits: what the plan is at, the share, and when it tries again. */
export function waitSummary(w: PlanWait, share: number, now: number): string {
  return `Waiting: ${waitReason(w, share)}. Tries again after ${clockTime(w.until, now)}`;
}

/** What the plan is at and the share, e.g. "your ChatGPT plan is at 84% (5-hour window), background work is kept under 80%". */
export function waitReason(w: PlanWait, share: number): string {
  const { look } = w;
  const at =
    look.source === "limit"
      ? "your ChatGPT plan reached its usage limit"
      : look.source === "headers"
        ? `your ChatGPT plan is at ${Math.round(look.percent)}%${look.window ? ` (${look.window} window)` : ""}`
        : `background work made ${look.runs} runs on your ChatGPT plan in the last 5 hours (about ${look.percent}%)`;
  return `${at}, background work is kept under ${share}%`;
}

/** The reply to someone asking from Slack while background work waits. */
export function holdingOffText(w: PlanWait, share: number, now: number): string {
  return `Holding off: ${waitReason(w, share)}. Ask again after ${clockTime(w.until, now)}.`;
}

/** One line for Settings → Spending. `share` 0 (no limit): the count has no allowance to show. */
export function lookLine(look: PlanLook, now: number, share = DEFAULT_PLAN_SHARE): string {
  const reset = look.resetsAt ? `, resets ${clockTime(look.resetsAt, now)}` : "";
  if (look.source === "limit") return `Usage limit reached${reset}`;
  if (look.source === "headers") return `${Math.round(look.percent)}% used${look.window ? ` (${look.window} window)` : ""}${reset} · from ChatGPT's replies`;
  if (!share) return `${look.runs} background run${look.runs === 1 ? "" : "s"} in the last 5 hours · not limited`;
  return `${look.runs} of ${look.allowed} background runs in the last 5 hours${look.runs ? `, the oldest leaves the count ${clockTime(look.resetsAt!, now)}` : ""} · counted here (ChatGPT sends no usage figures)`;
}

/** A model a background run could use: the agent's own first, then its backups in order. */
export interface Candidate {
  ref: string;
  connectionId: string;
  /** a ChatGPT plan connection (only those are held back) */
  plan: boolean;
  /** the offline demo (also what a backup on a removed connection resolves to) */
  demo?: boolean;
  /** the agent's own model (not a backup) */
  own?: boolean;
}

/**
 * The model a background run uses: the agent's own unless its ChatGPT connection is over the share, else the first
 * backup whose connection isn't. `wait` when every one is held back (the first one's reason is what the user sees).
 */
export function pickBackgroundModel(cands: Candidate[], s: PlanShareState, share: number, now: number): { ref: string; connectionId: string } | { wait: PlanWait; connectionId: string } {
  let first: { wait: PlanWait; connectionId: string } | undefined;
  // a demo backup would "answer" offline: only the agent's own model may be the demo
  for (const c of cands.filter((c) => c.own || !c.demo)) {
    const w = c.plan ? planWait(s, c.connectionId, share, now) : null;
    if (!w) return { ref: c.ref, connectionId: c.connectionId };
    first ??= { wait: w, connectionId: c.connectionId };
  }
  // nothing usable but demo backups: the agent's own model as it is (an empty one is the demo anyway)
  const own = cands.find((c) => c.own);
  return first ?? { ref: own?.ref ?? "", connectionId: own?.connectionId ?? "" };
}
