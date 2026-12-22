import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Brain,
  CircleCheck,
  ChevronDown,
  CircleX,
  Cpu,
  Globe,
  HardDrive,
  Lightbulb,
  Loader2,
  MessagesSquare,
  Network,
  Pause,
  Plug,
  Sparkles,
  Wrench,
} from "lucide-react";
import { closeSheet, openSheet, selectBot, selectThread } from "../state/actions";
import { useApp } from "../state/store";
import { prettyModelName, resolveModel } from "../lib/providers";
import type { Bot, Message } from "../types";
import type { LearnedView, MemoryInfo } from "../desktop";
import { CatAvatar } from "./CatAvatar";
import { Sheet } from "./Sheet";
import { ago } from "./ThreadTree";

type Range = "today" | "week" | "all";
const RANGES: { id: Range; label: string; since: () => number }[] = [
  { id: "today", label: "Today", since: () => new Date().setHours(0, 0, 0, 0) },
  { id: "week", label: "7 days", since: () => Date.now() - 7 * 86400000 },
  { id: "all", label: "All time", since: () => 0 },
];

/** One agent asking another, as it appears on the map and in the feed. */
interface Handoff {
  id: string;
  from: string;
  to: string;
  question: string;
  answer?: string;
  status: "asking" | "answered" | "failed";
  at: number;
  threadId: string;
}

interface Edge {
  from: string;
  to: string;
  count: number;
  live: boolean;
}

const card = "rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]";
const label = "mb-2 flex items-center gap-1.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-tertiary";
const chip = "inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-ink-secondary";
const btn = "h-7 rounded-[7px] px-2.5 text-[11.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06]";
const primaryBtn = "h-7 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink transition hover:brightness-110";
/** a section of the agent panel (one card, divided) */
const section = "p-3.5";

const BUSY = new Set(["working", "thinking", "review", "queued"]);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How the team works together: who asks whom, what each agent can use, and what it remembers. */
export function TeamMap() {
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  const avatar = useApp((s) => s.avatar);
  const [range, setRange] = useState<Range>("all");
  const [hover, setHover] = useState<string | null>(null);
  const visible = bots.filter((b) => !b.hidden);
  const chief = visible.find((b) => b.chief);
  const [selected, setSelected] = useState<string | null>(chief?.id ?? visible[0]?.id ?? null);
  const [pair, setPair] = useState<{ from: string; to: string } | null>(null);
  const [explain, setExplain] = useState(false);

  const since = RANGES.find((r) => r.id === range)!.since();

  const handoffs = useMemo(() => {
    const out: Handoff[] = [];
    for (const t of Object.values(threads)) {
      for (const m of t.messages) {
        if (m.body.kind !== "handoff" || m.body.fromBotId === "user" || m.at < since) continue;
        out.push({
          id: m.id,
          from: m.body.fromBotId,
          to: m.body.toBotId,
          question: m.body.question,
          answer: m.body.answer,
          status: m.body.status,
          at: m.at,
          threadId: m.body.targetThreadId || t.id,
        });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }, [threads, since]);

  const edges = useMemo(() => {
    const map = new Map<string, Edge>();
    for (const h of handoffs) {
      const key = `${h.from}>${h.to}`;
      const row = map.get(key) ?? { from: h.from, to: h.to, count: 0, live: false };
      row.count++;
      row.live ||= h.status === "asking";
      map.set(key, row);
    }
    return [...map.values()];
  }, [handoffs]);

  const busyCount = visible.filter((b) => BUSY.has(avatar[b.id] ?? "idle")).length;
  const answered = handoffs.filter((h) => h.status === "answered").length;
  const live = handoffs.filter((h) => h.status === "asking").length;
  const focusBot = visible.find((b) => b.id === selected);
  const rangeLabel = RANGES.find((r) => r.id === range)!.label.toLowerCase();
  const feed = pair ? handoffs.filter((h) => h.from === pair.from && h.to === pair.to) : handoffs;

  return (
    <Sheet
      title="Team"
      icon={Network}
      subtitle="See how agents collaborate, what they can use and what they remember."
      onClose={closeSheet}
      width="max-w-[1160px]"
    >
      <div className="space-y-4 p-4">
        {/* one compact strip: the numbers, and the how-it-works explainer folded away */}
        <div className={`${card} animate-rise-in !p-0`}>
          <div className="flex flex-wrap items-stretch">
            <Stat icon={<Network size={13} />} value={visible.length} label="agents" />
            <Stat icon={<Loader2 size={13} className={busyCount ? "animate-spin" : ""} />} value={busyCount} label="working now" live={busyCount > 0} />
            <Stat icon={<MessagesSquare size={13} />} value={handoffs.length} label={`hand-offs · ${rangeLabel}`} />
            <Stat
              icon={<CircleCheck size={13} />}
              value={handoffs.length ? `${Math.round((answered / handoffs.length) * 100)}%` : "–"}
              label={live ? `answered · ${live} in progress` : "answered"}
            />
            <button
              type="button"
              aria-expanded={explain}
              onClick={() => setExplain((v) => !v)}
              className="ml-auto flex items-center gap-1.5 px-4 py-3 text-[12px] text-ink-secondary transition hover:text-ink"
            >
              <Lightbulb size={13} /> How the team works
              <ChevronDown size={13} className={`transition-transform duration-200 ${explain ? "rotate-180" : ""}`} />
            </button>
          </div>
          {explain && <HowItWorks chief={chief} />}
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            <div className={`${card} relative p-0`}>
              <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
                <div className="flex rounded-[8px] bg-white/[0.04] p-0.5 ring-1 ring-white/[0.06]" role="group" aria-label="Time range">
                  {RANGES.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={range === r.id}
                      onClick={() => setRange(r.id)}
                      className={`h-6 rounded-[6px] px-2.5 text-[11.5px] transition ${range === r.id ? "bg-white/[0.1] text-ink" : "text-ink-tertiary hover:text-ink"}`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <Legend />
              </div>
              <TeamGraph
                bots={visible}
                chief={chief}
                edges={edges}
                hover={hover}
                selected={selected}
                pair={pair}
                onHover={setHover}
                onSelect={(id) => {
                  setSelected(id);
                  setPair(null);
                }}
                onPair={(p) => setPair((cur) => (cur && cur.from === p.from && cur.to === p.to ? null : p))}
              />
              <p className="mx-auto mb-3 w-fit max-w-[90%] rounded-[10px] bg-black/40 px-3 py-1.5 text-center text-[11.5px] text-ink-tertiary">
                {edges.length
                  ? "Click an agent to see its brain, tools and memory. Click a line to see those hand-offs."
                  : `No hand-offs ${range === "all" ? "yet" : "in this period"}. Ask the Chief of Staff for something a teammate owns, or @mention one.`}
              </p>
            </div>

            <ActivityFeed
              items={feed}
              bots={bots}
              pair={pair}
              onClearPair={() => setPair(null)}
              onOpen={(threadId) => {
                selectThread(threadId);
                closeSheet();
              }}
            />
          </div>

          {focusBot ? <Inspector key={focusBot.id} bot={focusBot} handoffs={handoffs} bots={visible} onSelect={setSelected} /> : <div className={card} />}
        </div>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------ how it works */

function HowItWorks({ chief }: { chief?: Bot }) {
  const steps = [
    { icon: <MessagesSquare size={13} />, title: "You ask", text: `Talk to ${chief?.name ?? "the Chief of Staff"} or any agent. An @mention pulls a teammate in.` },
    { icon: <Network size={13} />, title: "It hands off", text: "When a teammate owns the job, the agent sends it a hand-off with the question." },
    { icon: <Cpu size={13} />, title: "Teammate works", text: "The teammate answers in its own thread, with its own model, skills, tools and memory." },
    { icon: <ArrowRight size={13} />, title: "Answer returns", text: "The reply lands back on the hand-off card and the asker carries on with it." },
    { icon: <Sparkles size={13} />, title: "Team learns", text: "Every agent sees what the others are up to. Shared lessons and playbooks reach everyone." },
  ];
  return (
    <ol className="grid gap-x-4 gap-y-3 border-t border-white/[0.06] px-4 py-3.5 sm:grid-cols-5">
      {steps.map((s, i) => (
        <li key={s.title} className="relative animate-rise-in" style={{ animationDelay: `${i * 40}ms` }}>
          <span className="mb-1 flex items-center gap-2 text-[12.5px] font-medium text-ink">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent/15 text-[10.5px] font-semibold text-accent">{i + 1}</span>
            {s.title}
            {i < steps.length - 1 && <ArrowRight size={12} aria-hidden className="ml-auto hidden text-ink-tertiary/60 sm:block" />}
          </span>
          <span className="block text-[11.5px] leading-4 text-ink-tertiary">{s.text}</span>
        </li>
      ))}
    </ol>
  );
}

function Stat({ icon, value, label: text, live }: { icon: React.ReactNode; value: React.ReactNode; label: string; live?: boolean }) {
  return (
    <div className="flex min-w-[120px] items-center gap-2.5 border-r border-white/[0.06] px-4 py-3 last-of-type:border-r-0">
      <span className={live ? "text-emerald-400" : "text-ink-tertiary"}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-[16px] font-semibold leading-5 tabular-nums text-ink">{value}</span>
        <span className="block truncate text-[11px] text-ink-tertiary">{text}</span>
      </span>
    </div>
  );
}

function Legend() {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-3 text-[10.5px] text-ink-tertiary">
      <span className="flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" stroke="#fff" strokeOpacity="0.3" strokeDasharray="2 3" />
        </svg>
        shared context
      </span>
      <span className="flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" stroke="#8ab4ff" strokeWidth="2" />
        </svg>
        asked for help (thicker = more)
      </span>
      <span className="flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" stroke="#8ab4ff" strokeWidth="2" strokeDasharray="4 3" />
        </svg>
        waiting on an answer
      </span>
      <span className="flex items-center gap-1.5">
        <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" /> working
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ graph */

function TeamGraph({
  bots,
  chief,
  edges,
  hover,
  selected,
  pair,
  onHover,
  onSelect,
  onPair,
}: {
  bots: Bot[];
  chief?: Bot;
  edges: Edge[];
  hover: string | null;
  selected: string | null;
  pair: { from: string; to: string } | null;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
  onPair: (p: { from: string; to: string }) => void;
}) {
  const avatar = useApp((s) => s.avatar);
  const threads = useApp((s) => s.threads);
  const W = 680;
  const H = 470;
  const cx = W / 2;
  const cy = H / 2 - 12;
  const ring = chief ? bots.filter((b) => b !== chief) : bots;
  const pos = new Map<string, { x: number; y: number }>();
  if (chief) pos.set(chief.id, { x: cx, y: cy });
  ring.forEach((b, i) => {
    const a = (i / Math.max(ring.length, 1)) * Math.PI * 2 - Math.PI / 2;
    pos.set(b.id, { x: cx + Math.cos(a) * 250, y: cy + Math.sin(a) * 165 });
  });
  const focus = hover ?? selected;
  const linked = (id: string) => !focus || id === focus || edges.some((e) => (e.from === focus && e.to === id) || (e.to === focus && e.from === id));
  const openCount = useMemo(() => {
    const n: Record<string, number> = {};
    for (const t of Object.values(threads)) if (t.status === "active") n[t.botId] = (n[t.botId] ?? 0) + 1;
    return n;
  }, [threads]);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Agents and their hand-offs">
      <defs>
        {bots.map((b) => (
          <marker key={b.id} id={`arrow-${b.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill={b.from} />
          </marker>
        ))}
      </defs>

      {chief &&
        ring.map((b) => {
          const p = pos.get(b.id)!;
          return <line key={`ctx-${b.id}`} x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="#ffffff" strokeOpacity={0.08} strokeDasharray="2 5" />;
        })}

      {edges.map((e) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        const sender = bots.find((x) => x.id === e.from);
        if (!a || !b || !sender) return null;
        // stop short of both avatars so the arrowhead stays visible
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const start = { x: a.x + (dx / len) * 32, y: a.y + (dy / len) * 32 };
        const end = { x: b.x - (dx / len) * 38, y: b.y - (dy / len) * 38 };
        const mx = (start.x + end.x) / 2 + (end.y - start.y) * 0.2;
        const my = (start.y + end.y) / 2 - (end.x - start.x) * 0.2;
        const isPair = !!pair && pair.from === e.from && pair.to === e.to;
        const dim = (pair ? !isPair : false) || (!!focus && focus !== e.from && focus !== e.to);
        // midpoint of the quadratic curve, for the count badge
        const lx = 0.25 * start.x + 0.5 * mx + 0.25 * end.x;
        const ly = 0.25 * start.y + 0.5 * my + 0.25 * end.y;
        const d = `M${start.x} ${start.y} Q${mx} ${my} ${end.x} ${end.y}`;
        return (
          <g
            key={`${e.from}-${e.to}`}
            className="cursor-pointer"
            onClick={() => onPair({ from: e.from, to: e.to })}
            opacity={dim ? 0.15 : 1}
            style={{ transition: "opacity 300ms" }}
          >
            <title>{`${sender.name} asked ${bots.find((x) => x.id === e.to)?.name ?? "a teammate"} ${e.count}× (click to see these hand-offs)`}</title>
            <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
            <path
              d={d}
              fill="none"
              stroke={sender.from}
              strokeOpacity={isPair ? 1 : 0.75}
              strokeWidth={1.4 + Math.min(e.count, 8) * 0.5}
              strokeDasharray={e.live ? "6 6" : undefined}
              markerEnd={`url(#arrow-${e.from})`}
              style={e.live ? { animation: "dash-flow 1.2s linear infinite" } : undefined}
            />
            <g transform={`translate(${lx} ${ly})`}>
              <rect x={-14} y={-9} width={28} height={18} rx={9} fill="#0d0d0d" stroke={sender.from} strokeOpacity={0.6} />
              <text textAnchor="middle" dy="3.5" fontSize="10.5" fill="#efefef">
                {e.count}×
              </text>
            </g>
          </g>
        );
      })}

      {bots.map((b, i) => {
        const p = pos.get(b.id)!;
        const size = b.chief ? 64 : 50;
        const state = avatar[b.id] ?? "idle";
        const busy = BUSY.has(state);
        const open = openCount[b.id] ?? 0;
        return (
          <foreignObject key={b.id} x={p.x - 60} y={p.y - size / 2 - 6} width={120} height={size + 48} className="overflow-visible">
            <button
              type="button"
              aria-pressed={selected === b.id}
              aria-label={`${b.name}, ${b.role}${busy ? ", working" : ""}${b.paused ? ", paused" : ""}`}
              onMouseEnter={() => onHover(b.id)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(b.id)}
              onBlur={() => onHover(null)}
              onClick={() => onSelect(b.id)}
              style={{ animationDelay: `${i * 40}ms`, opacity: linked(b.id) ? 1 : 0.35 }}
              className="lift flex w-full animate-tile-in flex-col items-center gap-1 transition-opacity duration-300"
            >
              <span
                className={`relative rounded-full p-1 ${selected === b.id ? "ring-2 ring-white/40" : ""} ${b.paused ? "grayscale" : ""}`}
                style={busy ? ({ "--halo": b.from, animation: "halo 1.6s ease-in-out infinite" } as React.CSSProperties) : undefined}
              >
                <CatAvatar bot={b} size={size} state={state} />
                {busy && <span className="absolute right-0.5 top-0.5 size-2.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" />}
                {b.paused && (
                  <span className="absolute right-0 top-0 grid size-4 place-items-center rounded-full bg-black/80 text-ink-secondary">
                    <Pause size={9} />
                  </span>
                )}
              </span>
              <span className="rounded-full bg-black/60 px-2 text-[11.5px] text-ink">{b.name}</span>
              <span className="max-w-[118px] truncate text-[10px] leading-3 text-ink-tertiary">
                {b.chief ? "Chief of Staff" : b.role}
                {open ? ` · ${open} open` : ""}
              </span>
            </button>
          </foreignObject>
        );
      })}
    </svg>
  );
}

/* --------------------------------------------------------------- activity */

function ActivityFeed({
  items,
  bots,
  pair,
  onClearPair,
  onOpen,
}: {
  items: Handoff[];
  bots: Bot[];
  pair: { from: string; to: string } | null;
  onClearPair: () => void;
  onOpen: (threadId: string) => void;
}) {
  const byId = (id: string) => bots.find((b) => b.id === id);
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <div className={card}>
      <div className="mb-2 flex items-center gap-2">
        <p className={`${label} mb-0`}>
          <MessagesSquare size={12} /> Collaboration activity
        </p>
        {pair && (
          <button type="button" onClick={onClearPair} className={`${chip} ml-auto hover:text-ink`}>
            {byId(pair.from)?.name} → {byId(pair.to)?.name} · show all
          </button>
        )}
      </div>
      {!items.length ? (
        <p className="text-[11.5px] text-ink-tertiary">Hand-offs show up here as they happen: who asked whom, what for, and what came back.</p>
      ) : (
        <ul className="max-h-[320px] divide-y divide-white/[0.05] overflow-y-auto">
          {items.slice(0, 80).map((h) => {
            const from = byId(h.from);
            const to = byId(h.to);
            const open = expanded === h.id;
            return (
              <li key={h.id} className="py-2">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex shrink-0 items-center gap-1">
                    {from && <CatAvatar bot={from} size={20} state="idle" />}
                    <ArrowRight size={11} className="text-ink-tertiary" />
                    {to && <CatAvatar bot={to} size={20} state="idle" />}
                  </div>
                  <button type="button" onClick={() => setExpanded(open ? null : h.id)} aria-expanded={open} className="min-w-0 flex-1 text-left">
                    <span className="block text-[12px] text-ink-secondary">
                      <span className="text-ink">{from?.name ?? "Someone"}</span> asked <span className="text-ink">{to?.name ?? "a teammate"}</span>
                      <span className="text-ink-tertiary"> · {ago(h.at)}</span>
                    </span>
                    <span className={`block text-[12px] leading-5 text-ink-tertiary ${open ? "whitespace-pre-wrap" : "truncate"}`}>“{open ? h.question : clip(h.question, 160)}”</span>
                    {open && h.answer && (
                      <span className="mt-1.5 block whitespace-pre-wrap rounded-[8px] bg-white/[0.04] p-2 text-[12px] leading-5 text-ink-secondary">
                        <span className="text-ink">{to?.name}:</span> {clip(h.answer, 800)}
                      </span>
                    )}
                  </button>
                  <StatusChip status={h.status} />
                </div>
                {open && (
                  <div className="mt-1.5 flex justify-end">
                    <button type="button" className={btn} onClick={() => onOpen(h.threadId)}>
                      Open {to?.name ?? "the"} thread
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function StatusChip({ status }: { status: Handoff["status"] }) {
  if (status === "asking")
    return (
      <span className={`${chip} shrink-0 text-amber-300`}>
        <Loader2 size={11} className="animate-spin" /> working
      </span>
    );
  if (status === "failed")
    return (
      <span className={`${chip} shrink-0 text-danger`}>
        <CircleX size={11} /> failed
      </span>
    );
  return (
    <span className={`${chip} shrink-0 text-emerald-300`}>
      <CircleCheck size={11} /> answered
    </span>
  );
}

/* -------------------------------------------------------------- inspector */

function Inspector({ bot, handoffs, bots, onSelect }: { bot: Bot; handoffs: Handoff[]; bots: Bot[]; onSelect: (id: string) => void }) {
  const avatar = useApp((s) => s.avatar[bot.id] ?? "idle");
  const connections = useApp((s) => s.connections);
  const skills = useApp((s) => s.skills);
  const mcpServers = useApp((s) => s.mcpServers);
  const features = useApp((s) => s.prefs.features);
  const threads = useApp((s) => s.threads);
  const automations = useApp((s) => s.automations);
  const tasks = useApp((s) => s.tasks);

  const [memory, setMemory] = useState<MemoryInfo | null>(null);
  const [learned, setLearned] = useState<LearnedView | null>(null);
  const desktop = window.desktop;
  const memoryOn = bot.memory !== false;
  useEffect(() => {
    if (memoryOn) void desktop?.memory?.info(bot.id).then(setMemory).catch(() => undefined);
    void desktop?.learning?.view(bot.id).then(setLearned).catch(() => undefined);
  }, [desktop, bot.id, memoryOn]);

  const { connection, model } = resolveModel(bot.modelId, connections);
  const mySkills = skills.filter((s) => bot.skills.includes(s.id));
  const off = new Set(bot.disabledTools ?? []);
  const tools = [
    { id: "web", label: "Web", icon: <Globe size={11} />, on: features.webTools },
    { id: "files", label: "Files", icon: <HardDrive size={11} />, on: features.fileTools },
    { id: "browser", label: "Browser", icon: <Globe size={11} />, on: features.browser },
    { id: "data", label: "Workspace data", icon: <HardDrive size={11} />, on: true },
    { id: "computer", label: "This PC", icon: <Cpu size={11} />, on: bot.workplace === "pc" },
    ...mcpServers.map((s) => ({ id: s.id, label: s.name, icon: <Plug size={11} />, on: s.enabled })),
  ].filter((t) => t.on && !off.has(t.id));

  const busy = BUSY.has(avatar);
  const mine = Object.values(threads).filter((t) => t.botId === bot.id);
  const recent = [...mine].sort((a, b) => b.at - a.at).slice(0, 4);
  const asked = handoffs.filter((h) => h.from === bot.id);
  const helped = handoffs.filter((h) => h.to === bot.id);
  const partners = new Map<string, { out: number; in: number }>();
  const bump = (id: string, k: "out" | "in") => {
    const row = partners.get(id) ?? { out: 0, in: 0 };
    row[k]++;
    partners.set(id, row);
  };
  asked.forEach((h) => bump(h.to, "out"));
  helped.forEach((h) => bump(h.from, "in"));
  const topPartners = [...partners.entries()].sort((a, b) => b[1].out + b[1].in - (a[1].out + a[1].in)).slice(0, 5);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const spent = mine.reduce((n, t) => n + t.messages.reduce((m: number, x: Message) => m + (x.at >= monthStart ? (x.cost ?? 0) : 0), 0), 0);
  const routines = automations.filter((a) => a.botId === bot.id && a.enabled).length;
  const openTasks = tasks.filter((t) => t.ownerId === bot.id && t.status !== "done" && t.status !== "cancelled").length;
  const sharedByMe = learned ? learned.lessons.filter((l) => l.shared).length + learned.playbooks.filter((p) => p.shared).length : 0;

  return (
    <aside className={`${card} animate-rise-in divide-y divide-white/[0.06] !p-0 lg:sticky lg:top-0 lg:max-h-[calc(100vh-180px)] lg:self-start lg:overflow-y-auto`} aria-label={`${bot.name} details`}>
      <div className={section}>
        <div className="flex items-center gap-3">
          <CatAvatar bot={bot} size={52} state={avatar} full />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-ink">
              {bot.name}
              {bot.chief && !/chief of staff/i.test(bot.role) && <span className={`${chip} text-accent`}>Chief of Staff</span>}
            </p>
            <p className="truncate text-[12px] text-ink-secondary">{bot.role}</p>
          </div>
          <span className={`${chip} shrink-0 ${!bot.paused && busy ? "text-emerald-300" : ""}`}>
            <span className={`size-1.5 rounded-full ${bot.paused ? "bg-ink-tertiary" : busy ? "bg-emerald-400" : "bg-white/30"}`} />
            {bot.paused ? "Paused" : busy ? "Working" : "Idle"}
          </span>
        </div>
        <div className="mt-3 flex gap-1.5">
          <button
            type="button"
            className={primaryBtn}
            onClick={() => {
              selectBot(bot.id);
              closeSheet();
            }}
          >
            Open chat
          </button>
          <button type="button" className={btn} onClick={() => openSheet("agent", { botId: bot.id })}>
            Edit agent
          </button>
          <button type="button" className={btn} onClick={() => openSheet("share", { botId: bot.id })}>
            Share agent
          </button>
        </div>
      </div>

      <div className={section}>
        <p className={label}>
          <Cpu size={12} /> Brain
        </p>
        <Row k="Model" v={bot.engine ? `${bot.engine.preset} (external agent)` : `${model.label || prettyModelName(model.id)} · ${connection.name}`} />
        <Row k="Thinking" v={bot.thinking} />
        <Row k="Works on" v={bot.workplace === "off" ? "no computer" : bot.workplace} />
        {bot.budget ? (
          <Row k="Budget" v={`$${spent.toFixed(2)} of $${bot.budget} this month`} bar={Math.min(1, spent / bot.budget)} />
        ) : (
          <Row k="Spent" v={`$${spent.toFixed(2)} this month`} />
        )}
        <Row k="Workload" v={`${plural(openTasks, "open task")} · ${plural(routines, "routine")}`} />
      </div>

      <div className={section}>
        <p className={label}>
          <Wrench size={12} /> Skills & tools
        </p>
        <div className="flex flex-wrap gap-1">
          {mySkills.map((s) => (
            <span key={s.id} className={chip} title={s.description}>
              {s.emoji} {s.name}
            </span>
          ))}
          {!mySkills.length && <span className="text-[11.5px] text-ink-tertiary">No skills given yet.</span>}
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {tools.map((t) => (
            <span key={t.id} className={`${chip} text-ink-tertiary`}>
              {t.icon} {t.label}
            </span>
          ))}
          {!tools.length && <span className="text-[11.5px] text-ink-tertiary">No tools, so it can only talk.</span>}
        </div>
      </div>

      <div className={section}>
        <p className={label}>
          <Brain size={12} /> Memory & learning
        </p>
        {!memoryOn ? (
          <p className="text-[11.5px] text-ink-tertiary">Memory is off. It starts every conversation fresh.</p>
        ) : !desktop?.memory ? (
          <p className="text-[11.5px] text-ink-tertiary">Keeps notes between conversations. The details need the desktop app.</p>
        ) : memory ? (
          <>
            <Row k="Notes" v={`${memory.lines} lines (reads the first ${memory.loadLines})`} bar={Math.min(1, memory.lines / Math.max(memory.loadLines, 1))} neutral />
            {memory.topics.length > 0 && (
              <div className="my-1.5 flex flex-wrap gap-1">
                {memory.topics.slice(0, 10).map((t) => (
                  <span key={t} className={chip}>
                    {t}
                  </span>
                ))}
              </div>
            )}
            <Row k="Memory review" v={bot.memoryUpkeep === false ? "nightly review off" : bot.lastUpkeep ? `${ago(bot.lastUpkeep)} ago` : "not yet"} />
          </>
        ) : (
          <p className="text-[11.5px] text-ink-tertiary">Loading…</p>
        )}
        {learned && (
          <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
            <Mini icon={<Lightbulb size={11} />} n={learned.lessons.length} text="lessons" />
            <Mini icon={<BookOpen size={11} />} n={learned.playbooks.length} text="playbooks" />
            <Mini icon={<Sparkles size={11} />} n={sharedByMe} text="shared" />
          </div>
        )}
        {learned && (learned.team.lessons.length > 0 || learned.team.playbooks.length > 0) && (
          <p className="mt-2 text-[11px] text-ink-tertiary">
            Also draws on {plural(learned.team.lessons.length, "team lesson")} and {plural(learned.team.playbooks.length, "team playbook")}.
          </p>
        )}
      </div>

      <div className={section}>
        <p className={label}>
          <Network size={12} /> Works with
        </p>
        <p className="mb-2 text-[12px] text-ink-secondary">
          Asked others <span className="tabular-nums text-ink">{asked.length}×</span> · helped others <span className="tabular-nums text-ink">{helped.length}×</span>
        </p>
        {topPartners.length ? (
          <ul className="space-y-0.5">
            {topPartners.map(([id, n]) => {
              const p = bots.find((b) => b.id === id);
              if (!p) return null;
              return (
                <li key={id}>
                  <button type="button" onClick={() => onSelect(id)} className="flex w-full items-center gap-2 rounded-[8px] px-1.5 py-1 text-left transition hover:bg-white/[0.05]">
                    <CatAvatar bot={p} size={20} state="idle" />
                    <span className="flex-1 text-[12px] text-ink">{p.name}</span>
                    <span className="text-[11px] tabular-nums text-ink-tertiary">{[n.out ? `asked ${n.out}×` : "", n.in ? `helped ${n.in}×` : ""].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[11.5px] text-ink-tertiary">No hand-offs with teammates in this period.</p>
        )}
      </div>

      {recent.length > 0 && (
        <div className={section}>
          <p className={label}>
            <MessagesSquare size={12} /> Recent work
          </p>
          <ul className="space-y-0.5">
            {recent.map((t) => {
              const forBot = t.origin && t.origin.botId !== "user" ? bots.find((b) => b.id === t.origin!.botId) : undefined;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => {
                      selectThread(t.id);
                      closeSheet();
                    }}
                    className="flex w-full items-center gap-2 rounded-[8px] px-1.5 py-1 text-left transition hover:bg-white/[0.05]"
                  >
                    <span className={`size-1.5 shrink-0 rounded-full ${t.status === "active" ? "bg-accent" : "bg-white/20"}`} />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{t.title}</span>
                    {forBot && <span className="shrink-0 text-[10.5px] text-ink-tertiary">for {forBot.name}</span>}
                    <span className="shrink-0 text-[10.5px] text-ink-tertiary">{ago(t.at)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </aside>
  );
}

function Row({ k, v, bar, neutral }: { k: string; v: string; bar?: number; neutral?: boolean }) {
  return (
    <div className="py-1">
      <div className="flex items-baseline justify-between gap-3 text-[12px]">
        <span className="shrink-0 text-ink-tertiary">{k}</span>
        <span className="truncate text-right text-ink-secondary">{v}</span>
      </div>
      {bar !== undefined && (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.06]">
          <div className={`h-full rounded-full ${neutral ? "bg-white/35" : bar > 0.9 ? "bg-danger" : bar > 0.7 ? "bg-amber-400" : "bg-accent"}`} style={{ width: `${bar * 100}%` }} />
        </div>
      )}
    </div>
  );
}

function Mini({ icon, n, text }: { icon: React.ReactNode; n: number; text: string }) {
  return (
    <div className="rounded-[8px] bg-white/[0.03] py-1.5">
      <p className="flex items-center justify-center gap-1 text-[13px] tabular-nums text-ink">
        <span className="text-ink-tertiary">{icon}</span>
        {n}
      </p>
      <p className="text-[10.5px] text-ink-tertiary">{text}</p>
    </div>
  );
}
