import type { Schedule } from "../types";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MINUTE = 60_000;
const DAY = 24 * 3_600_000;

function atTime(base: Date, time: string): Date {
  const [h, m] = time.split(":").map((n) => Number(n) || 0);
  const d = new Date(base);
  d.setHours(h ?? 9, m ?? 0, 0, 0);
  return d;
}

/** A local-time timestamp for a "YYYY-MM-DD" date and an "HH:MM" time. */
export function joinDateTime(date: string, time: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  const out = new Date(y ?? 1970, (mo ?? 1) - 1, d ?? 1);
  return atTime(out, time).getTime();
}

export function dateInput(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function timeInput(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * The first moment strictly after `after` that matches the schedule (local
 * time), never before its start. A "once" schedule returns its start; the
 * scheduler switches it off after it runs.
 */
export function nextRunAfter(schedule: Schedule, after: number): number {
  const start = schedule.start;
  if (schedule.kind === "once") return start ?? after + MINUTE;
  if (schedule.kind === "interval" || schedule.kind === "hourly") {
    const step = (schedule.kind === "hourly" ? 60 : Math.max(5, schedule.everyMinutes ?? 60)) * MINUTE;
    let anchor = start;
    if (anchor === undefined) {
      const d = new Date(after);
      d.setMinutes(0, 0, 0);
      anchor = d.getTime();
    }
    if (anchor > after) return anchor;
    return anchor + (Math.floor((after - anchor) / step) + 1) * step;
  }
  const from = Math.max(after, (start ?? 0) - 1);
  const base = new Date(from);
  for (let offset = 0; offset < 9; offset++) {
    const day = new Date(base);
    day.setDate(base.getDate() + offset);
    const candidate = atTime(day, schedule.time);
    if (candidate.getTime() <= from) continue;
    const dow = candidate.getDay();
    if (schedule.kind === "weekdays" && (dow === 0 || dow === 6)) continue;
    if (schedule.kind === "weekly" && dow !== (schedule.day ?? 1)) continue;
    return candidate.getTime();
  }
  return from + DAY;
}

/** Every run between `from` and `to`, capped at `limit`. */
export function occurrences(schedule: Schedule, from: number, to: number, limit = 400): number[] {
  if (schedule.kind === "once") {
    const at = schedule.start;
    return at !== undefined && at >= from && at < to ? [at] : [];
  }
  const out: number[] = [];
  let at = nextRunAfter(schedule, from - 1);
  while (at < to && out.length < limit) {
    out.push(at);
    const next = nextRunAfter(schedule, at);
    if (next <= at) break;
    at = next;
  }
  return out;
}

export function clock(time: string): string {
  return atTime(new Date(), time).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case "once":
      return schedule.start ? `Once, ${formatWhen(schedule.start)}` : "Once";
    case "interval": {
      const n = schedule.everyMinutes ?? 60;
      if (n % 60 === 0) return n === 60 ? "Every hour" : `Every ${n / 60} hours`;
      return `Every ${n} minutes`;
    }
    case "hourly":
      return "Every hour";
    case "weekdays":
      return `Weekdays at ${clock(schedule.time)}`;
    case "weekly":
      return `${DAYS[schedule.day ?? 1]}s at ${clock(schedule.time)}`;
    default:
      return `Every day at ${clock(schedule.time)}`;
  }
}

export function formatWhen(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
  return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

/** "just now", "12 min ago", "yesterday", "Mon, Nov 24" — for the status line. */
export function formatAgo(at: number, now = Date.now()): string {
  const diff = now - at;
  if (diff < MINUTE) return "just now";
  if (diff < 60 * MINUTE) return `${Math.round(diff / MINUTE)} min ago`;
  const d = new Date(at);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return `${Math.round(diff / 3_600_000)} h ago`;
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export const WEEKDAY_NAMES = DAYS;

/* ------------------------------------------------ plain-language set-up */

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, fifteen: 15, twenty: 20, thirty: 30 };
const PARTS: Record<string, string> = { morning: "09:00", noon: "12:00", afternoon: "14:00", evening: "18:00", night: "21:00", midnight: "00:00" };

export interface ParsedAutomation {
  name: string;
  prompt: string;
  schedule: Schedule;
  /** false when nothing in the text said when; the form then asks */
  understood: boolean;
}

/**
 * Turn "every morning at 9, send me a summary of my inbox" into a schedule and
 * the instructions. Purely local and deterministic; whatever it can't place
 * stays in the instructions for the user to check on the form.
 */
export function parseAutomation(text: string, now = Date.now()): ParsedAutomation {
  let rest = ` ${text.trim()} `;
  const take = (re: RegExp): RegExpMatchArray | null => {
    const m = rest.match(re);
    if (m) rest = rest.replace(m[0], " ");
    return m;
  };

  const interval = take(/\bevery\s+(\d+|one|two|three|four|five|six|ten|fifteen|twenty|thirty)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)\b/i);

  let time: string | null = null;
  const t = take(/\b(?:at|@)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i) ?? take(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (t) {
    let h = Number(t[1]);
    const m = Number(t[2] ?? 0);
    const mer = (t[3] ?? "").toLowerCase().replace(/\./g, "");
    if (mer === "pm" && h < 12) h += 12;
    if (mer === "am" && h === 12) h = 0;
    if (h < 24 && m < 60) time = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  let schedule: Schedule | null = null;
  if (interval) {
    const n = Number(interval[1]) || NUMBERS[interval[1]!.toLowerCase()] || 1;
    const minutes = /^h/i.test(interval[2]!) ? n * 60 : n;
    schedule = { kind: "interval", time: time ?? "09:00", everyMinutes: Math.max(5, minutes) };
  } else if (take(/\b(?:every|each)\s+hour\b|\bhourly\b/i)) {
    schedule = { kind: "interval", time: "09:00", everyMinutes: 60 };
  } else if (take(/\b(?:every|each|on)\s+week\s?days?\b|\bweekdays\b/i)) {
    const part = take(/\b(?:in the\s+)?(morning|noon|afternoon|evening|night)\b/i);
    schedule = { kind: "weekdays", time: time ?? (part ? PARTS[part[1]!.toLowerCase()]! : "09:00") };
  } else {
    const dayMatch = take(/\b(?:every|each|on)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/i);
    if (dayMatch) {
      const day = DAYS.findIndex((d) => d.toLowerCase() === dayMatch[1]!.toLowerCase());
      const part = take(/\b(?:in the\s+)?(morning|noon|afternoon|evening|night)\b/i);
      schedule = { kind: "weekly", time: time ?? (part ? PARTS[part[1]!.toLowerCase()]! : "09:00"), day };
    } else {
      const daily = take(/\b(?:every|each)\s+(day|morning|noon|afternoon|evening|night)\b|\bdaily\b/i);
      if (daily) {
        const part = daily[1] && daily[1].toLowerCase() !== "day" ? PARTS[daily[1].toLowerCase()] : undefined;
        schedule = { kind: "daily", time: time ?? part ?? "09:00" };
      } else {
        const once = take(/\b(today|tonight|tomorrow(?:\s+(?:morning|afternoon|evening|night))?)\b/i);
        if (once || time) {
          const word = (once?.[1] ?? "").toLowerCase();
          const d = new Date(now);
          if (word.startsWith("tomorrow")) d.setDate(d.getDate() + 1);
          const partWord = word.split(/\s+/)[1];
          const fallback = word === "tonight" ? "21:00" : partWord ? PARTS[partWord]! : "09:00";
          let start = atTime(d, time ?? fallback).getTime();
          if (!word.startsWith("tomorrow") && start <= now) start += DAY;
          schedule = { kind: "once", time: time ?? fallback, start };
        }
      }
    }
  }

  const understood = !!schedule;
  if (!schedule) schedule = { kind: "daily", time: "09:00" };

  let prompt = rest
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,;:.\-–—\s]+/, "")
    .replace(/^(?:please\s+)?(?:and\s+|then\s+)?/i, "")
    .replace(/[,;\s]+$/, "");
  if (!prompt) prompt = text.trim();
  prompt = prompt.charAt(0).toUpperCase() + prompt.slice(1);
  // a title is the first clause, at most seven words, never ending on a joining word
  const clause = prompt.replace(/[.!?].*$/, "").split(/,|;|\s+(?:and|then|but)\s+/i)[0] ?? prompt;
  const list = clause.split(/\s+/).slice(0, 7);
  while (list.length > 2 && /^(and|or|to|the|a|an|of|for|my|me|with|in|on|if|that)$/i.test(list.at(-1)!)) list.pop();
  const words = list.join(" ");
  const name = words.length > 48 ? `${words.slice(0, 47)}…` : words;
  return { name, prompt, schedule, understood };
}
