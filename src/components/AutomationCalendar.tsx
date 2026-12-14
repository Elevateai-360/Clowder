import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { occurrences } from "../lib/schedule";
import { isScheduled } from "../lib/taskTriggers";
import { useApp } from "../state/store";
import type { Automation, Bot } from "../types";
import { blankDraft, type EditorRequest } from "./AutomationEditor";
import { CatAvatar } from "./CatAvatar";

const HOUR = 52; // px per hour row
const DAY_MS = 24 * 3_600_000;
const BOT_MIME = "application/x-clowder-bot";

function startOfDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek(at: number): number {
  const d = new Date(startOfDay(at));
  d.setDate(d.getDate() - d.getDay());
  return d.getTime();
}

function addDays(at: number, n: number): number {
  const d = new Date(at);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

interface Block {
  key: string;
  automation: Automation;
  bot?: Bot;
  at: number;
  /** a whole-day band for runs closer together than an hour */
  band?: string;
}

export function AutomationCalendar({ onOpen }: { onOpen: (req: EditorRequest) => void }) {
  const automations = useApp((s) => s.automations);
  const bots = useApp((s) => s.bots);
  const [mode, setMode] = useState<"week" | "day">("week");
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()));
  const [now, setNow] = useState(Date.now());
  const [query, setQuery] = useState("");
  const [dropAt, setDropAt] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    // open on the working part of the day, a little before now
    const h = Math.max(0, new Date().getHours() - 2);
    scroller.current?.scrollTo({ top: h * HOUR });
  }, []);

  const days = useMemo(() => {
    const first = mode === "week" ? startOfWeek(anchor) : anchor;
    return Array.from({ length: mode === "week" ? 7 : 1 }, (_, i) => addDays(first, i));
  }, [anchor, mode]);

  const blocks = useMemo(() => {
    const byDay = new Map<number, Block[]>();
    for (const a of automations) {
      if (!isScheduled(a)) continue;
      const bot = bots.find((b) => b.id === a.botId);
      for (const day of days) {
        const list = byDay.get(day) ?? [];
        const dense = a.schedule.kind === "interval" && (a.schedule.everyMinutes ?? 60) < 60;
        const runs = occurrences(a.schedule, day, addDays(day, 1), 100);
        if (dense) {
          if (runs.length) list.push({ key: `${a.id}-${day}`, automation: a, bot, at: runs[0]!, band: `every ${a.schedule.everyMinutes} min` });
        } else {
          for (const at of runs) list.push({ key: `${a.id}-${at}`, automation: a, bot, at });
        }
        byDay.set(day, list);
      }
    }
    return byDay;
  }, [automations, bots, days]);

  const step = mode === "week" ? 7 : 1;
  const title =
    mode === "week"
      ? `${new Date(days[0]!).toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${new Date(days[6]!).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
      : new Date(anchor).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  const timeFromEvent = (day: number, e: React.DragEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = Math.max(0, Math.min(23 * 60 + 45, Math.round(((e.clientY - rect.top) / HOUR) * 4) * 15));
    return day + minutes * 60_000;
  };

  const visibleBots = bots.filter((b) => !b.hidden && b.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <aside className="hidden w-[220px] shrink-0 flex-col gap-4 md:flex">
        <MiniMonth value={anchor} today={now} onPick={(d) => setAnchor(d)} />
        <div className="flex min-h-0 flex-1 flex-col">
          <p className="mb-2 px-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Agents</p>
          <label className="mb-2 flex h-8 items-center gap-1.5 rounded-[8px] bg-field px-2.5 ring-1 ring-white/[0.06]">
            <Search size={12.5} className="text-ink-tertiary" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search bots" className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-tertiary" />
          </label>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {visibleBots.map((b) => (
              <div
                key={b.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(BOT_MIME, b.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                title={`Drag ${b.name} onto a time`}
                className="flex cursor-grab items-center gap-2 rounded-[8px] px-1.5 py-1 transition hover:bg-white/[0.06] active:cursor-grabbing"
              >
                <CatAvatar bot={b} size={22} />
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{b.name}</span>
              </div>
            ))}
          </div>
          <p className="mt-2 px-1 text-[11px] leading-4 text-ink-tertiary">Drag an agent onto any time to schedule it.</p>
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px] bg-card ring-1 ring-white/[0.05]">
        <header className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-3 py-2">
          <button type="button" onClick={() => setAnchor(startOfDay(Date.now()))} className="h-7 rounded-[7px] px-2.5 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06]">
            Today
          </button>
          <button type="button" aria-label="Previous" onClick={() => setAnchor((a) => addDays(a, -step))} className="grid size-7 place-items-center rounded-md text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
            <ChevronLeft size={15} />
          </button>
          <button type="button" aria-label="Next" onClick={() => setAnchor((a) => addDays(a, step))} className="grid size-7 place-items-center rounded-md text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
            <ChevronRight size={15} />
          </button>
          <h3 className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">{title}</h3>
          <div className="inline-flex rounded-[8px] bg-white/[0.05] p-0.5">
            {(["day", "week"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`h-6 rounded-[6px] px-2.5 text-[12px] capitalize transition ${mode === m ? "bg-white/[0.12] text-ink" : "text-ink-secondary hover:text-ink"}`}>
                {m}
              </button>
            ))}
          </div>
        </header>

        <div className="flex overflow-hidden border-b border-white/[0.06] pl-12 [scrollbar-gutter:stable]">
          {days.map((day) => {
            const d = new Date(day);
            const today = day === startOfDay(now);
            return (
              <button key={day} type="button" onClick={() => { setAnchor(day); setMode("day"); }} className="flex flex-1 flex-col items-center py-1.5 transition hover:bg-white/[0.03]">
                <span className="text-[10.5px] uppercase tracking-[0.08em] text-ink-tertiary">{d.toLocaleDateString("en-US", { weekday: "short" })}</span>
                <span className={`mt-0.5 grid size-6 place-items-center rounded-full text-[12.5px] ${today ? "bg-accent text-accent-ink" : "text-ink"}`}>{d.getDate()}</span>
              </button>
            );
          })}
        </div>

        <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div className="relative flex" style={{ height: HOUR * 24 }}>
            <div className="w-12 shrink-0">
              {Array.from({ length: 24 }, (_, h) => (
                <div key={h} className="relative text-right" style={{ height: HOUR }}>
                  {h > 0 && (
                    <span className="absolute -top-[7px] right-2 text-[10px] text-ink-tertiary">
                      {new Date(2000, 0, 1, h).toLocaleTimeString("en-US", { hour: "numeric" })}
                    </span>
                  )}
                </div>
              ))}
            </div>
            {days.map((day) => {
              const list = blocks.get(day) ?? [];
              const isToday = day === startOfDay(now);
              const hovering = dropAt !== null && dropAt >= day && dropAt < day + DAY_MS;
              return (
                <div
                  key={day}
                  className="relative flex-1 border-l border-white/[0.05]"
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes(BOT_MIME)) return;
                    e.preventDefault();
                    setDropAt(timeFromEvent(day, e));
                  }}
                  onDragLeave={() => setDropAt(null)}
                  onDrop={(e) => {
                    const botId = e.dataTransfer.getData(BOT_MIME);
                    setDropAt(null);
                    if (!botId) return;
                    e.preventDefault();
                    const at = timeFromEvent(day, e);
                    const draft = blankDraft(botId, at);
                    onOpen({ draft: { ...draft, schedule: { ...draft.schedule, kind: "once" } } });
                  }}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <div key={h} className="border-t border-white/[0.04]" style={{ height: HOUR }} />
                  ))}
                  {hovering && (
                    <div className="pointer-events-none absolute inset-x-1 rounded-[6px] bg-accent/25 ring-1 ring-accent/60" style={{ top: ((dropAt! - day) / 3_600_000) * HOUR, height: HOUR / 2 }}>
                      <span className="px-1.5 text-[10.5px] text-ink">{new Date(dropAt!).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
                    </div>
                  )}
                  {list.map((b, _i, all) => {
                    const bands = all.filter((x) => x.band).length;
                    const top = ((b.at - day) / 3_600_000) * HOUR;
                    const color = b.bot?.from ?? "#1084fe";
                    if (b.band) {
                      const lane = list.filter((x) => x.band).indexOf(b);
                      const crowded = list.some((x) => !x.band && Math.abs(x.at - b.at) < 3_600_000);
                      return (
                        <button
                          key={b.key}
                          type="button"
                          onClick={() => onOpen({ draft: b.automation, existing: true })}
                          title={`${b.automation.name} · ${b.band}`}
                          className={`absolute z-[1] flex animate-fade-in flex-col items-end transition hover:brightness-125 ${b.automation.enabled ? "" : "opacity-40"}`}
                          style={{ top, bottom: 2, right: 4 + lane * 10, maxWidth: "80%" }}
                        >
                          {!crowded && (
                            <span className="max-w-full truncate rounded-[5px] px-1.5 py-px text-[10.5px] text-ink" style={{ background: `color-mix(in srgb, ${color} 35%, var(--color-card))` }}>
                              {b.automation.name} · {b.band}
                            </span>
                          )}
                          <span className="mr-[1px] w-[5px] flex-1 rounded-b-full" style={{ background: `color-mix(in srgb, ${color} 45%, transparent)` }} />
                        </button>
                      );
                    }
                    return (
                      <button
                        key={b.key}
                        type="button"
                        onClick={() => onOpen({ draft: b.automation, existing: true })}
                        title={`${b.automation.name} · ${b.bot?.name ?? ""} · ${new Date(b.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`}
                        className={`absolute left-1 z-[2] flex animate-fade-in items-center gap-1 overflow-hidden rounded-[6px] px-1.5 text-left text-[11px] text-ink transition hover:brightness-125 ${b.automation.enabled ? "" : "opacity-40"}`}
                        style={{
                          top: top + 1,
                          height: HOUR / 2 - 2,
                          right: 4 + bands * 10,
                          background: `color-mix(in srgb, ${color} 30%, var(--color-card))`,
                          borderLeft: `3px solid ${color}`,
                        }}
                      >
                        <span className="truncate font-medium">{b.automation.name}</span>
                        <span className="truncate text-ink-secondary">· {b.bot?.name}</span>
                      </button>
                    );
                  })}
                  {isToday && (
                    <div className="pointer-events-none absolute inset-x-0 z-10 flex items-center" style={{ top: ((now - day) / 3_600_000) * HOUR }}>
                      <span className="-ml-1 size-2 rounded-full bg-[#ff5f57]" />
                      <span className="h-px flex-1 bg-[#ff5f57]" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

function MiniMonth({ value, today, onPick }: { value: number; today: number; onPick: (day: number) => void }) {
  const [month, setMonth] = useState(() => {
    const d = new Date(value);
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  });
  useEffect(() => {
    const d = new Date(value);
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1).getTime());
  }, [value]);

  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const m = new Date(month).getMonth();
  const shift = (n: number) => {
    const d = new Date(month);
    setMonth(new Date(d.getFullYear(), d.getMonth() + n, 1).getTime());
  };
  const todayStart = startOfDay(today);

  return (
    <div className="rounded-[12px] bg-card p-2.5 ring-1 ring-white/[0.05]">
      <div className="mb-1.5 flex items-center">
        <p className="flex-1 pl-1 text-[12.5px] font-medium text-ink">{new Date(month).toLocaleDateString("en-US", { month: "long", year: "numeric" })}</p>
        <button type="button" aria-label="Previous month" onClick={() => shift(-1)} className="grid size-6 place-items-center rounded-md text-ink-secondary hover:bg-white/[0.08] hover:text-ink">
          <ChevronLeft size={13} />
        </button>
        <button type="button" aria-label="Next month" onClick={() => shift(1)} className="grid size-6 place-items-center rounded-md text-ink-secondary hover:bg-white/[0.08] hover:text-ink">
          <ChevronRight size={13} />
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-[10px] text-ink-tertiary">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <span key={i} className="py-0.5">{d}</span>
        ))}
        {cells.map((day) => {
          const d = new Date(day);
          const selected = day === startOfDay(value);
          const isToday = day === todayStart;
          return (
            <button
              key={day}
              type="button"
              onClick={() => onPick(day)}
              className={`mx-auto my-[1px] grid size-6 place-items-center rounded-full text-[11px] transition ${
                selected ? "bg-accent text-accent-ink" : isToday ? "text-accent ring-1 ring-accent/60" : d.getMonth() === m ? "text-ink hover:bg-white/[0.08]" : "text-ink-tertiary/60 hover:bg-white/[0.05]"
              }`}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
