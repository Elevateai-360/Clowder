import type { UsageRecord } from "../types";

const FIVE_HOURS = 5 * 3_600_000;
const WEEK = 7 * 24 * 3_600_000;

export interface Window {
  used: number;
  /** when the oldest counted request ages out of the rolling window */
  resetsAt: number | null;
}

function windowFor(records: UsageRecord[], connectionId: string, span: number): Window {
  const since = Date.now() - span;
  let used = 0;
  let oldest: number | null = null;
  for (const r of records) {
    if (r.connectionId !== connectionId || r.at < since) continue;
    used += r.input + r.output;
    if (oldest === null || r.at < oldest) oldest = r.at;
  }
  return { used, resetsAt: oldest === null ? null : oldest + span };
}

export function usageWindows(records: UsageRecord[], connectionId: string) {
  return {
    fiveHour: windowFor(records, connectionId, FIVE_HOURS),
    weekly: windowFor(records, connectionId, WEEK),
  };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function formatReset(at: number | null, weekly = false): string {
  if (!at) return "";
  const d = new Date(at);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return weekly ? `${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}` : time;
}

export function totalsByConnection(records: UsageRecord[], since = 0) {
  const map = new Map<string, { input: number; output: number; requests: number }>();
  for (const r of records) {
    if (r.at < since) continue;
    const row = map.get(r.connectionId) ?? { input: 0, output: 0, requests: 0 };
    row.input += r.input;
    row.output += r.output;
    row.requests += 1;
    map.set(r.connectionId, row);
  }
  return map;
}
