import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { costFor, formatUsd } from "../lib/pricing";
import { useApp } from "../state/store";

import { Select } from "./Select";
const DAY = 86_400_000;
type Range = 7 | 30 | 90;
type Measure = "spend" | "tokens";

function startOfDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)));

/** Spend over time: daily bars, turns, cost per turn, the split by agent and model, and a CSV export. */
export function SpendDashboard() {
  const usage = useApp((s) => s.usage);
  const connections = useApp((s) => s.connections);
  const bots = useApp((s) => s.bots);
  const prices = useApp((s) => s.prefs.prices);
  // new list prices change what past usage cost
  const listPricesEpoch = useApp((s) => s.listPricesEpoch);
  const [range, setRange] = useState<Range>(30);
  const [measure, setMeasure] = useState<Measure>("spend");

  const data = useMemo(() => {
    const from = startOfDay(Date.now()) - (range - 1) * DAY;
    const rows = usage
      .filter((u) => u.at >= from)
      .map((u) => {
        const connection = connections.find((c) => c.id === u.connectionId);
        const cost = costFor(u, connection, prices) ?? 0;
        return { ...u, cost, tokens: u.input + u.output + (u.cacheRead ?? 0), provider: connection?.name ?? u.connectionId };
      });
    const days = Array.from({ length: range }, (_, i) => ({ at: from + i * DAY, spend: 0, tokens: 0 }));
    for (const r of rows) {
      const d = days[Math.floor((startOfDay(r.at) - from) / DAY)];
      if (d) {
        d.spend += r.cost;
        d.tokens += r.tokens;
      }
    }
    const group = (key: (r: (typeof rows)[number]) => string) => {
      const map = new Map<string, { spend: number; tokens: number; turns: number }>();
      for (const r of rows) {
        const k = key(r);
        const g = map.get(k) ?? { spend: 0, tokens: 0, turns: 0 };
        g.spend += r.cost;
        g.tokens += r.tokens;
        g.turns++;
        map.set(k, g);
      }
      return [...map.entries()].sort((a, b) => b[1][measure] - a[1][measure]).slice(0, 8);
    };
    const total = rows.reduce((n, r) => n + r.cost, 0);
    const tokens = rows.reduce((n, r) => n + r.tokens, 0);
    return {
      rows,
      days,
      total,
      tokens,
      turns: rows.length,
      byAgent: group((r) => bots.find((b) => b.id === r.botId)?.name ?? "Removed agent"),
      byModel: group((r) => r.model),
    };
  }, [usage, connections, bots, prices, range, measure, listPricesEpoch]);

  const peak = Math.max(...data.days.map((d) => d[measure]), measure === "spend" ? 0.0001 : 1);
  const value = (n: number) => (measure === "spend" ? formatUsd(n) : `${compact(n)} tok`);

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      "date,time,agent,provider,model,input_tokens,output_tokens,cached_tokens,cost_usd",
      ...data.rows.map((r) => {
        const d = new Date(r.at);
        return [d.toISOString().slice(0, 10), d.toTimeString().slice(0, 8), bots.find((b) => b.id === r.botId)?.name ?? r.botId, r.provider, r.model, r.input, r.output, r.cacheRead ?? 0, r.cost.toFixed(6)].map(esc).join(",");
      }),
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = `clowder-usage-last-${range}-days.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  return (
    <div className="mb-5 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={range} onChange={(e) => setRange(Number(e.target.value) as Range)} aria-label="Range" className="h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </Select>
        <div className="inline-flex rounded-[8px] bg-white/[0.05] p-0.5">
          {(["spend", "tokens"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={measure === m} onClick={() => setMeasure(m)} className={`h-7 rounded-[6px] px-2.5 text-[12px] capitalize transition ${measure === m ? "bg-white/[0.12] text-ink" : "text-ink-secondary hover:text-ink"}`}>
              {m}
            </button>
          ))}
        </div>
        <button type="button" onClick={exportCsv} disabled={!data.rows.length} className="ml-auto flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40">
          <Download size={13} /> Export CSV
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {[
          ["Total", measure === "spend" ? formatUsd(data.total) : `${compact(data.tokens)} tok`],
          ["Turns", String(data.turns)],
          [measure === "spend" ? "Cost per turn" : "Tokens per turn", data.turns ? (measure === "spend" ? formatUsd(data.total / data.turns) : compact(data.tokens / data.turns)) : "—"],
        ].map(([label, v]) => (
          <div key={label} className="rounded-[12px] bg-card px-3.5 py-3 ring-1 ring-white/[0.05]">
            <p className="text-[11px] text-ink-tertiary">{label}</p>
            <p className="mt-0.5 text-[17px] font-semibold tabular-nums text-ink">{v}</p>
          </div>
        ))}
      </div>

      <div className="rounded-[12px] bg-card px-3.5 py-3 ring-1 ring-white/[0.05]">
        <p className="mb-2 text-[11px] text-ink-tertiary">Daily {measure}</p>
        {data.rows.length === 0 ? (
          <p className="py-8 text-center text-[12px] text-ink-tertiary">Nothing ran in this period.</p>
        ) : (
          <div className="flex h-[120px] items-end gap-[2px]" role="img" aria-label={`Daily ${measure} for the last ${range} days`}>
            {data.days.map((d) => (
              <div key={d.at} className="group relative flex h-full flex-1 items-end" title={`${new Date(d.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}: ${value(d[measure])}`}>
                <span className="w-full rounded-t-[2px] bg-accent/70 transition-colors group-hover:bg-accent" style={{ height: `${Math.max(d[measure] > 0 ? 3 : 0, (d[measure] / peak) * 100)}%` }} />
              </div>
            ))}
          </div>
        )}
        <div className="mt-1 flex justify-between text-[10.5px] text-ink-tertiary">
          <span>{new Date(data.days[0]!.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
          <span>Today</span>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {([
          ["By agent", data.byAgent],
          ["By model", data.byModel],
        ] as const).map(([title, list]) => (
          <div key={title} className="rounded-[12px] bg-card px-3.5 py-3 ring-1 ring-white/[0.05]">
            <p className="mb-1.5 text-[11px] text-ink-tertiary">{title}</p>
            {list.length === 0 && <p className="text-[12px] text-ink-tertiary">—</p>}
            {list.map(([name, g]) => (
              <div key={name} className="flex items-center gap-2 py-0.5 text-[12px]">
                <span className="min-w-0 flex-1 truncate text-ink">{name}</span>
                <span className="text-ink-tertiary">{g.turns} turns</span>
                <span className="w-[70px] text-right tabular-nums text-ink-secondary">{value(g[measure])}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
