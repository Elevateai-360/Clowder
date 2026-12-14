import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { CrewEvent, CrewMember } from "../lib/crew";
import { describeEvent } from "../lib/crewActivity";
import { ago } from "./ThreadTree";

import { Select } from "./Select";
const PAGE = 50;
// Electron wraps a main-process error as "Error invoking remote method '…': Error: …".
const cleanError = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't load the crew activity.";
const btn = "h-8 rounded-full px-3 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink disabled:opacity-50";

function dayLabel(at: number): string {
  const d = new Date(at);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date()) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

function when(at: number): string {
  const t = ago(at);
  return t === "now" ? "just now" : `${t} ago`;
}

/** The captain's log of what happened in the crew. Pages 50 at a time, newest first. */
export function CrewActivity({ members, onBack }: { members: CrewMember[]; onBack: () => void }) {
  const [member, setMember] = useState("");
  const [events, setEvents] = useState<CrewEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // Bumped on every filter change and reload; a response from an older run is dropped.
  const run = useRef(0);
  // Paging follows the server's id order (which matches the order of `at`).
  const cursor = useRef<number | undefined>(undefined);
  // True while a "Show older" request is out, so a fast double-click sends one request.
  const paging = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const ids = useId();

  // Opening the panel moves focus to its heading, so a keyboard or screen reader user lands in it.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const load = useCallback(
    async (reset: boolean) => {
      if (!reset && paging.current) return;
      const mine = ++run.current;
      paging.current = !reset;
      if (reset) {
        cursor.current = undefined;
        setEvents([]);
        setMore(false);
      }
      setLoading(true);
      setError(null);
      try {
        const rows = (await window.desktop?.crew?.activity?.({ before: cursor.current, member: member || undefined, page: PAGE })) ?? [];
        if (mine !== run.current) return;
        if (rows.length) cursor.current = rows[rows.length - 1].id;
        setEvents((prev) => (reset ? rows : [...prev, ...rows]));
        setMore(rows.length >= PAGE);
      } catch (e) {
        if (mine !== run.current) return;
        setError(cleanError(e));
      } finally {
        if (mine === run.current) {
          setLoading(false);
          paging.current = false;
        }
      }
    },
    [member],
  );

  useEffect(() => {
    void load(true);
    return () => {
      run.current++;
    };
  }, [load]);

  // Newest first by each row's own time, so a coalesced edit sits under the day it last happened.
  const days = useMemo(() => {
    const sorted = events.map((e) => ({ e, at: Date.parse(e.at) })).sort((a, b) => b.at - a.at);
    const out: { label: string; items: typeof sorted }[] = [];
    for (const it of sorted) {
      const label = dayLabel(it.at);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(it);
      else out.push({ label, items: [it] });
    }
    return out;
  }, [events]);

  const who = (m: CrewMember) => m.name || m.email;

  const errorBox = (
    <div className="flex items-center justify-between gap-4 rounded-[12px] bg-card px-3.5 py-3 ring-1 ring-white/[0.05]">
      <p role="alert" className="min-w-0 text-[12.5px] text-ink-secondary">
        {error}
      </p>
      <button type="button" className={btn} disabled={loading} onClick={() => void load(events.length === 0)}>
        Try again
      </button>
    </div>
  );

  return (
    <section className="mb-5">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <button type="button" className={`${btn} flex items-center gap-1 pl-2`} onClick={onBack} aria-label="Back to the crew">
            <ChevronLeft size={14} /> Back
          </button>
          <h3 ref={heading} tabIndex={-1} className="text-[13px] font-medium text-ink outline-none">
            Crew activity
          </h3>
        </div>
        <Select
          value={member}
          onChange={(e) => setMember(e.target.value)}
          aria-label="Filter by crewmate"
          className="h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]"
        >
          <option value="">Everyone</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {who(m)}
            </option>
          ))}
        </Select>
      </div>

      {error && events.length === 0 ? (
        errorBox
      ) : loading && events.length === 0 ? (
        <p className="rounded-[12px] bg-card px-3.5 py-3 text-[12.5px] text-ink-tertiary ring-1 ring-white/[0.05]" role="status">
          Loading…
        </p>
      ) : events.length === 0 ? (
        <p className="rounded-[12px] bg-card px-3.5 py-3 text-[12.5px] text-ink-tertiary ring-1 ring-white/[0.05]">
          Nothing yet. Shares, edits and rule changes will show here.
        </p>
      ) : (
        <div className="space-y-3">
          {days.map((d, i) => (
            <div key={d.label}>
              <h4 id={`${ids}-day-${i}`} className="mb-1 text-[11.5px] font-normal text-ink-tertiary">
                {d.label}
              </h4>
              <ul aria-labelledby={`${ids}-day-${i}`} className="divide-y divide-white/[0.05] overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.05]">
                {d.items.map(({ e, at }) => (
                  <li key={e.id} className="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
                    <span className="min-w-0 break-words text-[13px] text-ink">{describeEvent(e)}</span>
                    <time dateTime={e.at} className="shrink-0 text-[11.5px] text-ink-tertiary">
                      {when(at)}
                    </time>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {/* A failed "Show older" keeps the loaded list; the error and a retry sit under it. */}
      {error && events.length > 0 && <div className="mt-3">{errorBox}</div>}

      {!error && more && events.length > 0 && (
        <div className="mt-3 flex justify-center">
          <button type="button" className={btn} disabled={loading} onClick={() => void load(false)}>
            {loading ? "Loading…" : "Show older"}
          </button>
        </div>
      )}
    </section>
  );
}
