import { useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Lightbulb, Search, Settings2 } from "lucide-react";
import { useDismiss } from "../hooks";
import { allConnections, brandOf, modelRef, resolveModel, splitModelRef } from "../lib/providers";
import { formatReset, formatTokens, usageWindows } from "../lib/usage";
import { formatUsd, spendSince, startOfMonth } from "../lib/pricing";
import { openSheet, setModel, setPrefs, toast, updateBot } from "../state/actions";
import { useApp } from "../state/store";
import { creditsAvailable } from "../lib/crew";
import { useCrewPlan } from "../state/crew";
import { EDIT_REFUSED_NOTE, useCrewAgentRights } from "./CrewAgentBits";
import type { Bot, ProviderConnection, ThinkingLevel } from "../types";

export function BrandMark({ connection, size = 16 }: { connection: ProviderConnection; size?: number }) {
  const { color, glyph } = brandOf(connection);
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: size * (glyph.length > 1 ? 0.5 : 0.78), color }}
      className="grid shrink-0 place-items-center font-semibold leading-none"
    >
      {glyph}
    </span>
  );
}

const THINKING: { id: ThinkingLevel; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "The model's default" },
  { id: "low", label: "Low", hint: "Fast, light reasoning" },
  { id: "medium", label: "Medium", hint: "Balanced" },
  { id: "high", label: "High", hint: "Careful" },
  { id: "xhigh", label: "Extra high", hint: "Best for agentic work" },
  { id: "max", label: "Max", hint: "Slowest, most thorough" },
];

export function thinkingLabel(level: ThinkingLevel): string {
  return THINKING.find((t) => t.id === level)?.label ?? "Auto";
}

export function ModelPicker({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const canEditShared = useCrewAgentRights(bot).canEdit;
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  const connections = useApp((s) => s.connections);
  const usage = useApp((s) => s.usage);
  const budgets = useApp((s) => s.prefs.budgets);
  const defaultModel = useApp((s) => s.prefs.defaultModel);

  // Clowder credits can be picked only while the crew is paid; an agent already on them keeps its model
  const credits = creditsAvailable(useCrewPlan());
  const all = useMemo(() => allConnections(connections).filter((c) => c.enabled && (credits || c.kind !== "credits")), [connections, credits]);
  const current = resolveModel(bot.modelId, connections);
  const [tab, setTab] = useState(current.connection.id);
  const [query, setQuery] = useState("");
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const tabConnection = all.find((c) => c.id === tab) ?? all[0]!;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const source = q ? all : [tabConnection];
    return source
      .map((c) => ({
        connection: c,
        models: c.models.filter((m) => !q || `${m.label} ${m.id}`.toLowerCase().includes(q)),
      }))
      .filter((g) => g.models.length);
  }, [all, tabConnection, query]);

  const windows = usageWindows(usage, tabConnection.id);
  const prices = useApp((s) => s.prefs.prices);
  useApp((s) => s.listPricesEpoch); // redraw when list prices arrive
  const monthSpend = spendSince(usage, connections, prices, startOfMonth(), (r) => r.connectionId === tabConnection.id).total;
  const budget = budgets[tabConnection.id] ?? {};

  return (
    <div
      ref={ref}
      role="dialog"
      id="model-picker"
      aria-label="Choose a model"
      className="fixed right-3 top-[54px] z-40 w-[min(340px,calc(100vw-24px))] sm:absolute sm:right-0 sm:top-[calc(100%+8px)] animate-pop-in overflow-hidden rounded-[14px] border border-white/[0.08] bg-card shadow-[0_28px_70px_-18px_rgba(0,0,0,0.95)]"
    >
      {/* accounts */}
      <div className="flex gap-1 overflow-x-auto border-b border-white/[0.06] p-2 no-scrollbar">
        {all.map((c) => {
          const ok = c.kind === "demo" || c.lastTest?.ok;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => setTab(c.id)}
              aria-pressed={tab === c.id}
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[12.5px] transition ${
                tab === c.id ? "bg-white/[0.1] text-ink" : "text-ink-secondary hover:bg-white/[0.05] hover:text-ink"
              }`}
            >
              <span className={`size-[11px] rounded-full border-2 ${ok ? "border-[#4ade80]" : "border-[#f5a524]"}`} />
              {c.name}
            </button>
          );
        })}
      </div>

      {/* usage */}
      {tabConnection.kind !== "demo" && (
        <div className="border-b border-white/[0.06] px-3.5 py-3">
          <div className="flex items-baseline justify-between">
            <p className="text-[13px] font-semibold text-ink">{tabConnection.name} usage</p>
            <p className="text-[11px] text-ink-tertiary">{formatUsd(monthSpend)} this month</p>
          </div>
          <Meter label="5-hour" used={windows.fiveHour.used} limit={budget.fiveHour} reset={formatReset(windows.fiveHour.resetsAt)} />
          <Meter label="Weekly" used={windows.weekly.used} limit={budget.weekly} reset={formatReset(windows.weekly.resetsAt, true)} />
        </div>
      )}

      <div className="px-2 pt-2">
        <label className="flex h-8 items-center gap-2 rounded-[8px] px-2 text-ink-tertiary focus-within:bg-white/[0.04]">
          <Search size={13.5} strokeWidth={2} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models"
            aria-label="Search models"
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-tertiary"
          />
        </label>
      </div>

      <div className="mx-2 mt-1 flex items-start gap-2.5 rounded-[10px] bg-white/[0.05] px-2.5 py-2">
        <BrandMark connection={current.connection} size={16} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium text-ink">{current.model.label}</p>
          <p className="truncate text-[11.5px] text-ink-tertiary">{bot.name}'s model, used in all its chats</p>
        </div>
        <Check size={15} strokeWidth={2.4} className="mt-0.5 shrink-0 text-ink" />
      </div>

      <div className="mt-1 max-h-[240px] overflow-y-auto px-2 pb-1">
        {groups.length === 0 && (
          <p className="px-2 py-4 text-center text-[12.5px] text-ink-tertiary">
            {query ? `No models match “${query}”.` : "This account has no models yet — fetch them in Manage AI accounts."}
          </p>
        )}
        {groups.map((g) => (
          <div key={g.connection.id} className="pt-1.5">
            <p className="flex items-center gap-1.5 px-2 pb-1 text-[11.5px] font-medium text-ink-tertiary">
              <BrandMark connection={g.connection} size={12} />
              {g.connection.name}
            </p>
            {g.models.map((m) => {
              const ref = modelRef(g.connection.id, m.id);
              const selected = ref === bot.modelId || (current.connection.id === g.connection.id && current.model.id === m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setModel(bot.id, ref);
                    toast(`${m.label} · ${bot.name}`);
                    onClose();
                  }}
                  className={`flex w-full items-center gap-2 rounded-[8px] px-2.5 py-[7px] text-left text-[13px] transition-colors ${
                    selected ? "bg-white/[0.07] text-ink" : "text-ink hover:bg-white/[0.06]"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{m.label}</span>
                  {ref === defaultModel && (
                    <span className="rounded-[5px] bg-white/[0.1] px-1.5 text-[10px] text-ink-secondary">default</span>
                  )}
                  {selected && <Check size={14} strokeWidth={2.4} className="text-accent" />}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="border-t border-white/[0.06] p-1.5">
        <div className="relative">
          <button
            type="button"
            onClick={() => setThinkingOpen((v) => !v)}
            aria-expanded={thinkingOpen}
            className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[13px] text-ink transition hover:bg-white/[0.06]"
          >
            <Lightbulb size={14.5} strokeWidth={1.9} className="text-ink-tertiary" />
            <span className="flex-1">Thinking</span>
            <span className="text-ink-secondary">{thinkingLabel(bot.thinking)}</span>
            <ChevronDown size={13} className={`text-ink-tertiary transition-transform ${thinkingOpen ? "rotate-180" : ""}`} />
          </button>
          <div className="collapsible" data-open={thinkingOpen}>
            <div>
              <div className="grid grid-cols-3 gap-1 px-1.5 pb-1.5 pt-0.5">
                {THINKING.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    title={canEditShared ? t.hint : EDIT_REFUSED_NOTE}
                    disabled={!canEditShared}
                    onClick={() => updateBot(bot.id, { thinking: t.id })}
                    aria-pressed={bot.thinking === t.id}
                    className={`rounded-[7px] px-2 py-1.5 text-[12px] transition disabled:opacity-50 ${
                      bot.thinking === t.id ? "bg-accent text-accent-ink" : "bg-white/[0.05] text-ink-secondary hover:bg-white/[0.09] hover:text-ink"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <p className="px-3 pb-2 text-[11px] leading-4 text-ink-tertiary">
                Sets effort on Claude models. Other providers use their own default.
              </p>
            </div>
          </div>
        </div>
        {splitModelRef(bot.modelId).connectionId !== "demo" && bot.modelId !== defaultModel && (
          <button
            type="button"
            onClick={() => {
              setPrefs({ defaultModel: bot.modelId });
              toast("Default model for new agents updated");
            }}
            className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink"
          >
            <Check size={14.5} strokeWidth={1.9} className="text-ink-tertiary" />
            Use this model for new agents
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            openSheet("providers");
          }}
          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[13px] text-ink transition hover:bg-white/[0.06]"
        >
          <Settings2 size={14.5} strokeWidth={1.9} className="text-ink-tertiary" />
          <span className="flex-1">Manage AI accounts</span>
          <ChevronRight size={14} className="text-ink-tertiary" />
        </button>
      </div>
    </div>
  );
}

function Meter({ label, used, limit, reset }: { label: string; used: number; limit?: number; reset: string }) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div className="mt-2.5">
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-ink-secondary">{label}</span>
        <span className="text-ink-secondary">
          {limit ? (
            <>
              <b className="font-semibold text-ink">{Math.max(0, Math.round(100 - pct))}% left</b>
              {reset && ` · resets ${reset}`}
            </>
          ) : (
            <>
              <b className="font-semibold text-ink">{formatTokens(used)} tokens</b>
              {reset ? ` · rolls off ${reset}` : " · no budget set"}
            </>
          )}
        </span>
      </div>
      <div className="mt-1.5 h-[5px] overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className={`h-full rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            pct > 85 ? "bg-[#ff6b62]" : "bg-ink-secondary"
          }`}
          style={{ width: `${limit ? pct : Math.min(100, used ? 6 + Math.log10(used + 1) * 8 : 0)}%` }}
        />
      </div>
    </div>
  );
}
