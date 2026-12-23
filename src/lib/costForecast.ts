/**
 * What an automation will cost before it runs: per run from its own past runs (or a first-run guess), per month
 * from its schedule, and whether that takes its agent past a budget or its connection past a spend limit.
 * Spec: docs/superpowers/specs/2026-12-19-cost-forecast-design.md. Pure: everything comes from the state passed in.
 */
import type { Automation, Bot, Price, ProviderConnection, Thread, UsageRecord } from "../types";
import { costFor, formatUsd, priceFor, spendSince, startOfMonth } from "./pricing";
import { splitModelRef } from "./providers";
import { occurrences } from "./schedule";
import { isScheduled } from "./taskTriggers";
import { formatTokens } from "./usage";

export interface ForecastState {
  automations: Automation[];
  threads: Record<string, Thread>;
  usage: UsageRecord[];
  bots: Bot[];
  connections: ProviderConnection[];
  prefs: { prices: Record<string, Price>; spendLimits: Record<string, number> };
}

/** One finished run and the usage it caused. */
export interface RunUsage {
  at: number;
  records: UsageRecord[];
}

export interface Forecast {
  kind: "dollars" | "tokens" | "free" | "none";
  basis: "runs" | "other-automations" | "replies" | "none";
  /** finished runs the estimate is based on */
  runsCounted: number;
  /** median: $ for dollars, tokens for tokens */
  perRun?: number;
  /** the highest single run, when over twice the median */
  highest?: number;
  perMonth?: number;
  /** scheduled: the next 30 days; triggered: runs in the last 30 days, when there were any */
  runsPerMonth?: number;
  freeReason?: "plan" | "local";
  /** a goal automation with no runs yet: it can take many replies */
  goal?: boolean;
  warnings: { kind: "budget" | "limit"; name: string; cap: number; reachedAt: number | null }[];
}

const DAY = 86_400_000;
const MONTH = 30 * DAY;
const MAX_RUNS = 10;
/** legacy runs: the last record lands after the last message started streaming */
const LEGACY_SLACK = 10 * 60_000;
/** the usage log keeps the newest 5000 records (state/actions.ts); a full log has dropped older ones */
const USAGE_KEPT = 5000;
/** enough for the shortest interval (5 minutes) over 30 days */
const MAX_OCCURRENCES = 10_000;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const tokensOf = (r: UsageRecord) => r.input + r.output + (r.cacheRead ?? 0);
const finished = (t: Thread) => t.messages.some((m) => m.author === "bot") && !t.messages.some((m) => m.streaming);
const lastAt = (t: Thread) => t.messages.reduce((n, m) => Math.max(n, m.at), t.at);

/** An agent's current model and its (switched-on) connection. */
function modelOf(s: ForecastState, botId: string): { connection: ProviderConnection; model: string } | null {
  const bot = s.bots.find((b) => b.id === botId);
  if (!bot) return null;
  const { connectionId, modelId } = splitModelRef(bot.modelId);
  const connection = s.connections.find((c) => c.id === connectionId && c.enabled);
  return connection ? { connection, model: modelId } : null;
}

/** A record's cost at today's price of its agent's current model (or, for a gone agent, its own); null when unpriced. */
function recordCost(s: ForecastState, r: UsageRecord, asBot?: string): number | null {
  const now = modelOf(s, asBot ?? r.botId);
  const connection = now?.connection ?? s.connections.find((c) => c.id === r.connectionId);
  return costFor({ ...r, model: now?.model ?? r.model }, connection, s.prefs.prices);
}

/**
 * Lookups built once per state and shared by every row, the editor and the total: threads grouped by automation and
 * agent, usage sorted by time and grouped, and each automation's runs and run times once worked out.
 */
interface Index {
  threads: Thread[];
  tagged: Map<string, Thread[]>;
  agentThreadAts: Map<string, number[]>;
  byAutomation: Map<string, UsageRecord[]>;
  untaggedByBot: Map<string, UsageRecord[]>;
  /** when the log is full, runs that started before this lost records to trimming */
  oldestRecord: number;
  runs: Map<string, RunUsage[]>;
  times: Map<string, number[]>;
}
let cached: { automations: Automation[]; threads: Record<string, Thread>; usage: UsageRecord[]; counts: string; index: Index } | null = null;

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const xs = m.get(k);
  if (xs) xs.push(v);
  else m.set(k, [v]);
};

/** The store replaces these arrays on every change; the lengths also catch the in-place pushes checks make. */
function indexOf(s: ForecastState): Index {
  const counts = `${s.automations.length}|${s.usage.length}`;
  if (cached && cached.automations === s.automations && cached.threads === s.threads && cached.usage === s.usage && cached.counts === counts) return cached.index;
  const threads = Object.values(s.threads);
  const ordered = s.usage.every((r, i) => i === 0 || s.usage[i - 1]!.at <= r.at) ? s.usage : [...s.usage].sort((x, y) => x.at - y.at);
  const index: Index = { threads, tagged: new Map(), agentThreadAts: new Map(), byAutomation: new Map(), untaggedByBot: new Map(), oldestRecord: s.usage.length >= USAGE_KEPT ? (ordered[0]?.at ?? -Infinity) : -Infinity, runs: new Map(), times: new Map() };
  for (const t of [...threads].sort((x, y) => x.at - y.at)) {
    if (t.automationId) push(index.tagged, t.automationId, t);
    push(index.agentThreadAts, t.botId, t.at);
  }
  for (const r of ordered) {
    if (r.automationId) push(index.byAutomation, r.automationId, r);
    else push(index.untaggedByBot, r.botId, r);
  }
  cached = { automations: s.automations, threads: s.threads, usage: s.usage, counts, index };
  return index;
}

/** The first position in `xs` (sorted ascending by `at`) at or after `at`. */
function firstAtOrAfter<T>(xs: T[], at: number, key: (x: T) => number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(xs[mid]!) < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const recordsIn = (xs: UsageRecord[] | undefined, from: number, to: number) =>
  xs ? xs.slice(firstAtOrAfter(xs, from, (r) => r.at), firstAtOrAfter(xs, to, (r) => r.at)) : [];

/** The legacy run threads (titled "⏱ name", untagged) that belong to `a`: same-named twins share them once. */
function legacyThreads(a: Automation, s: ForecastState, ix: Index): Thread[] {
  const title = `⏱ ${a.name}`;
  const twins = s.automations.filter((x) => x.botId === a.botId && x.name === a.name).sort((x, y) => (x.id < y.id ? -1 : 1));
  const owner = (t: Thread) => twins.find((x) => x.lastThreadId === t.id)?.id ?? twins[0]?.id ?? a.id;
  return ix.threads.filter((t) => t.botId === a.botId && t.title === title && !t.automationId && owner(t) === a.id);
}

/**
 * Every finished run of `a` that caused usage, newest first. A run with no records was refused or failed, and one
 * that started before the oldest kept record was trimmed: neither says what a run costs.
 */
function allRuns(a: Automation, s: ForecastState): RunUsage[] {
  const ix = indexOf(s);
  const key = `${a.id}|${a.botId}|${a.name}`;
  const known = ix.runs.get(key);
  if (known) return known;
  const tagged = ix.tagged.get(a.id) ?? [];
  const mine = ix.byAutomation.get(a.id);
  const runs: RunUsage[] = [];
  const add = (at: number, records: UsageRecord[]) => {
    if (records.length && at >= ix.oldestRecord) runs.push({ at, records });
  };
  tagged.forEach((t, i) => {
    if (finished(t)) add(t.at, recordsIn(mine, t.at, tagged[i + 1]?.at ?? Infinity));
  });
  if (runs.length < 5) {
    const agentThreads = ix.agentThreadAts.get(a.botId) ?? [];
    const untagged = ix.untaggedByBot.get(a.botId);
    for (const t of legacyThreads(a, s, ix)) {
      if (!finished(t)) continue;
      const next = agentThreads[firstAtOrAfter(agentThreads, t.at + 1, (x) => x)] ?? Infinity;
      add(t.at, recordsIn(untagged, t.at, Math.min(lastAt(t) + LEGACY_SLACK, next)));
    }
  }
  runs.sort((x, y) => y.at - x.at);
  ix.runs.set(key, runs);
  return runs;
}

/** Scheduled run times from `now` to `until`, worked out once per automation, schedule and minute. */
function scheduledTimes(x: Automation, s: ForecastState, now: number, until: number): number[] {
  const ix = indexOf(s);
  const key = `${x.id}|${JSON.stringify(x.schedule)}|${Math.floor(now / 60_000)}|${until}`;
  let times = ix.times.get(key);
  if (!times) {
    times = occurrences(x.schedule, now, until, MAX_OCCURRENCES);
    ix.times.set(key, times);
  }
  return times;
}

/** What the forecast reads from threads: which exist and when, how many messages each has, and whether it's streaming. Streamed words don't change it. */
export function forecastThreadsKey(threads: Record<string, Thread>): string {
  let key = "";
  for (const id in threads) {
    const t = threads[id]!;
    key += `${id}:${t.at}:${t.messages.length}:${t.messages[t.messages.length - 1]?.streaming ? 1 : 0};`;
  }
  return key;
}

export function pastRuns(a: Automation, s: ForecastState): RunUsage[] {
  return allRuns(a, s).slice(0, MAX_RUNS);
}

export function runsPerMonth(a: Automation, s: ForecastState, now: number): number | undefined {
  if (isScheduled(a)) return scheduledTimes(a, s, now, now + MONTH).length;
  const recent = allRuns(a, s).filter((r) => r.at >= now - MONTH).length;
  return recent || undefined;
}

/** A run's cost, counting only the records `keep` accepts; an unpriced teammate adds nothing (ruling). */
function runCost(s: ForecastState, run: RunUsage, keep: (r: UsageRecord) => boolean = () => true, asBot?: string): number {
  let total = 0;
  for (const r of run.records) if (keep(r)) total += recordCost(s, r, asBot) ?? 0;
  return total;
}

const runTokens = (run: RunUsage) => run.records.reduce((n, r) => n + tokensOf(r), 0);

function freeReason(kind: string): Forecast["freeReason"] {
  if (kind === "chatgpt") return "plan";
  if (kind === "ollama" || kind === "lmstudio") return "local";
  return undefined;
}

export function forecastAutomation(a: Automation, s: ForecastState, now: number, opts: { warnings?: boolean } = {}): Forecast {
  const none: Forecast = { kind: "none", basis: "none", runsCounted: 0, warnings: [] };
  const own = modelOf(s, a.botId);
  if (!own || own.connection.kind === "demo") return none;
  const free = freeReason(own.connection.kind);
  if (free) return { ...none, kind: "free", freeReason: free };
  const priced = !!priceFor(own.model, own.connection, s.prefs.prices);
  const monthRuns = runsPerMonth(a, s, now);

  const runs = pastRuns(a, s);
  let basis: Forecast["basis"] = "runs";
  let values: number[];
  if (runs.length) {
    values = runs.map((r) => (priced ? runCost(s, r) : runTokens(r)));
  } else {
    // first-run guess: this agent's runs of its other automations, then its recent replies, priced as this agent now
    const others = s.automations.filter((x) => x.id !== a.id && x.botId === a.botId).flatMap((x) => pastRuns(x, s));
    if (others.length) {
      basis = "other-automations";
      values = others.map((r) => (priced ? runCost(s, r, () => true, a.botId) : runTokens(r)));
    } else {
      const replies = s.usage.filter((r) => r.botId === a.botId).slice(-20);
      if (!replies.length) return { ...none, ...(a.type === "goal" ? { goal: true } : {}) };
      basis = "replies";
      values = replies.map((r) => (priced ? (recordCost(s, r, a.botId) ?? 0) : tokensOf(r)));
    }
  }
  const perRun = median(values);
  const top = Math.max(...values);
  const f: Forecast = {
    kind: priced ? "dollars" : "tokens",
    basis,
    runsCounted: basis === "runs" ? runs.length : 0,
    perRun,
    ...(top > perRun * 2 ? { highest: top } : {}),
    ...(monthRuns !== undefined ? { runsPerMonth: monthRuns, perMonth: perRun * monthRuns } : {}),
    warnings: [],
  };
  if (priced && opts.warnings !== false) f.warnings = warningsFor(a, s, now, perRun);
  return f;
}

/** The run times of `x` from now to `until`: scheduled ones exactly, triggered ones spread at their recent rate. */
function runTimes(x: Automation, s: ForecastState, now: number, until: number): number[] {
  if (isScheduled(x)) return scheduledTimes(x, s, now, until);
  const rate = runsPerMonth(x, s, now);
  if (!rate) return [];
  const n = Math.round((rate * (until - now)) / MONTH);
  return Array.from({ length: n }, (_, i) => now + ((i + 1) * (until - now)) / (n + 1));
}

function warningsFor(a: Automation, s: ForecastState, now: number, perRun: number): Forecast["warnings"] {
  const monthStart = startOfMonth(now);
  const d = new Date(monthStart);
  const monthEnd = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  const active = [...s.automations.filter((x) => x.enabled && x.id !== a.id), a];
  const out: Forecast["warnings"] = [];

  /** when the month's spend first passes `cap`; undefined when it doesn't */
  const project = (cap: number, spent: number, members: Automation[], keep: (r: UsageRecord) => boolean): number | undefined => {
    const events: { at: number; cost: number }[] = [];
    for (const x of members) {
      const runs = pastRuns(x, s);
      const cost = runs.length ? median(runs.map((r) => runCost(s, r, keep))) : x.id === a.id ? perRun : 0;
      if (!cost) continue;
      for (const at of runTimes(x, s, now, monthEnd)) events.push({ at, cost });
    }
    if (!events.length) return undefined;
    if (spent >= cap) return now;
    let sum = spent;
    for (const e of events.sort((p, q) => p.at - q.at)) {
      sum += e.cost;
      if (sum > cap) return e.at;
    }
    return undefined;
  };

  const bot = s.bots.find((b) => b.id === a.botId);
  if (bot?.budget && bot.budget > 0) {
    const spent = spendSince(s.usage, s.connections, s.prefs.prices, monthStart, (r) => r.botId === bot.id).total;
    const at = project(bot.budget, spent, active.filter((x) => x.botId === bot.id), (r) => r.botId === bot.id);
    if (at !== undefined) out.push({ kind: "budget", name: bot.name, cap: bot.budget, reachedAt: at });
  }
  const connection = modelOf(s, a.botId)?.connection;
  const limit = connection ? s.prefs.spendLimits[connection.id] : undefined;
  if (connection && limit && limit > 0) {
    const onIt = (botId: string) => modelOf(s, botId)?.connection.id === connection.id;
    const spent = spendSince(s.usage, s.connections, s.prefs.prices, monthStart, (r) => r.connectionId === connection.id).total;
    const at = project(limit, spent, active.filter((x) => onIt(x.botId)), (r) => onIt(r.botId));
    if (at !== undefined) out.push({ kind: "limit", name: connection.name, cap: limit, reachedAt: at });
  }
  return out;
}

/** All switched-on automations over the next 30 days. */
export function forecastAll(s: ForecastState, now: number): { perMonth: number; unpricedTokens: number } {
  let perMonth = 0;
  let unpricedTokens = 0;
  for (const a of s.automations) {
    if (!a.enabled) continue;
    const f = forecastAutomation(a, s, now, { warnings: false });
    if (f.kind === "dollars") perMonth += f.perMonth ?? 0;
    if (f.kind === "tokens") unpricedTokens += (f.perRun ?? 0) * (f.runsPerMonth ?? 0);
  }
  return { perMonth, unpricedTokens };
}

const shortDay = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function describeForecast(f: Forecast, a: Pick<Automation, "trigger" | "externalWatch">, botName: string): { line: string; note?: string; warnings: string[] } {
  const warnings = f.warnings.map((w) => {
    const when = w.reachedAt === null ? "this month" : `around ${shortDay(w.reachedAt)}`;
    return w.kind === "budget"
      ? `With this, ${w.name}'s ${formatUsd(w.cap)} monthly budget would run out ${when} (from automations alone).`
      : `With this, ${w.name}'s ${formatUsd(w.cap)} monthly limit would be reached ${when}.`;
  });
  if (f.kind === "free") return { line: f.freeReason === "plan" ? "$0, covered by your ChatGPT plan" : "$0, runs locally", warnings };
  if (f.kind === "none" || f.perRun === undefined) {
    return { line: "No estimate yet", note: f.goal ? "A goal can take several replies; the first run will show." : "The first run will show what it costs.", warnings };
  }
  if (f.kind === "tokens") return { line: `about ${formatTokens(Math.round(f.perRun))} tokens a run`, note: "Add a price in Settings → Spending to see dollars.", warnings };
  const note =
    f.basis === "runs"
      ? `from ${f.runsCounted} past run${f.runsCounted === 1 ? "" : "s"}`
      : f.basis === "other-automations"
        ? `first-run guess from ${botName}'s other automations`
        : `first-run guess from ${botName}'s recent replies`;
  const run = `≈ ${formatUsd(f.perRun)} a run${f.highest !== undefined ? ` (once ${formatUsd(f.highest)})` : ""}`;
  if (f.perMonth !== undefined) return { line: `${run} · ≈ ${formatUsd(f.perMonth)} a month`, note, warnings };
  const per = a.trigger === "external" && a.externalWatch?.kind === "gmail" ? "per new email" : "per event";
  return { line: `${run}, ${per}`, note, warnings };
}

/** What one chat reply from an agent is likely to cost, and how close that takes it to a budget or spend limit. */
export interface ReplyForecast {
  kind: "dollars" | "tokens" | "free" | "none";
  /** median of recent replies: $ for dollars, tokens for tokens */
  perReply?: number;
  /** replies the estimate is based on */
  replies: number;
  freeReason?: "plan" | "local";
  warnings: { kind: "budget" | "limit"; name: string; cap: number; spent: number }[];
}

/** how many recent replies the chat estimate reads */
const REPLIES_READ = 20;
/** warn when this many more replies would use up what's left */
const WARN_REPLIES = 3;

/**
 * The next chat reply of `botId`: the median of its recent chat replies, priced at its current model. Automation runs
 * and background calls (titles, summaries, risk checks) are left out; replies on its current model come first, which
 * also drops most background calls written before they were marked.
 */
export function forecastReply(botId: string, s: Pick<ForecastState, "usage" | "bots" | "connections" | "prefs">, now: number): ReplyForecast {
  const none: ReplyForecast = { kind: "none", replies: 0, warnings: [] };
  const fs = s as ForecastState;
  const bot = s.bots.find((b) => b.id === botId);
  const own = modelOf(fs, botId);
  if (!bot || bot.engine || !own || own.connection.kind === "demo") return none;
  const free = freeReason(own.connection.kind);
  if (free) return { ...none, kind: "free", freeReason: free };
  const chat = s.usage.filter((r) => r.botId === botId && !r.automationId && !r.side && tokensOf(r) > 0);
  const same = chat.filter((r) => r.model === own.model);
  const recent = (same.length >= WARN_REPLIES ? same : chat).slice(-REPLIES_READ);
  if (!recent.length) return none;
  const priced = !!priceFor(own.model, own.connection, s.prefs.prices);
  const perReply = median(recent.map((r) => (priced ? (recordCost(fs, r, botId) ?? 0) : tokensOf(r))));
  const f: ReplyForecast = { kind: priced ? "dollars" : "tokens", perReply, replies: recent.length, warnings: [] };
  if (!priced) return f;
  const monthStart = startOfMonth(now);
  const near = (cap: number, spent: number) => spent >= cap || cap - spent < perReply * WARN_REPLIES;
  if (bot.budget && bot.budget > 0) {
    const spent = spendSince(s.usage, s.connections, s.prefs.prices, monthStart, (r) => r.botId === botId).total;
    if (near(bot.budget, spent)) f.warnings.push({ kind: "budget", name: bot.name, cap: bot.budget, spent });
  }
  const limit = s.prefs.spendLimits[own.connection.id];
  if (limit && limit > 0) {
    const spent = spendSince(s.usage, s.connections, s.prefs.prices, monthStart, (r) => r.connectionId === own.connection.id).total;
    if (near(limit, spent)) f.warnings.push({ kind: "limit", name: own.connection.name, cap: limit, spent });
  }
  return f;
}

/** The composer's hint ("≈ $0.02 a reply") and any warning; an empty line when there's nothing to say. */
export function describeReply(f: ReplyForecast): { line: string; title?: string; warnings: string[] } {
  const warnings = f.warnings.map((w) => {
    const what = w.kind === "budget" ? `${w.name}'s ${formatUsd(w.cap)} monthly budget` : `${w.name}'s ${formatUsd(w.cap)} monthly limit`;
    if (w.spent >= w.cap) return w.kind === "budget" ? `${w.name} has used up its ${formatUsd(w.cap)} monthly budget.` : `${w.name} has reached its ${formatUsd(w.cap)} monthly limit.`;
    const left = Math.floor((w.cap - w.spent) / (f.perReply || Infinity));
    return left < 1 ? `This reply may go past ${what}.` : `${what} has room for about ${left} more repl${left === 1 ? "y" : "ies"}.`;
  });
  if (f.kind === "free") return { line: f.freeReason === "plan" ? "$0, covered by your ChatGPT plan" : "$0, runs locally", warnings };
  if (f.kind === "none" || f.perReply === undefined) return { line: "", warnings };
  const title = `Middle of the last ${f.replies} repl${f.replies === 1 ? "y" : "ies"}, at today's price. Long tasks with many steps cost more.`;
  if (f.kind === "tokens") return { line: `about ${formatTokens(Math.round(f.perReply))} tokens a reply`, title: `${title} Add a price in Settings → Spending to see dollars.`, warnings };
  return { line: `≈ ${formatUsd(f.perReply)} a reply`, title, warnings };
}
