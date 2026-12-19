import { useEffect, useMemo, useState } from "react";
import { externalSignature, parseExternalWatch } from "../lib/externalEvents";
import { useExternalStatus } from "../state/externalEvents";
import { AlertTriangle, ArrowLeft, ArrowUpRight, CalendarDays, List, Loader2, Play, Plus, Search, Timer, Zap } from "lucide-react";
import { dateInput, formatAgo, formatWhen, joinDateTime, parseAutomation } from "../lib/schedule";
import { describeTrigger, isScheduled, isTaskStatus, nextAutomationRun } from "../lib/taskTriggers";
import { closeSheet, runRoutine, selectThread, syncKeepAwake, toast } from "../state/actions";
import { getState, setState, setUi, useApp } from "../state/store";
import type { Automation } from "../types";
import { AutomationCalendar } from "./AutomationCalendar";
import { AutomationFlow, blankDraft, type EditorRequest } from "./AutomationEditor";
import { CatAvatar } from "./CatAvatar";
import { forecastAutomation } from "../lib/costForecast";
import { formatUsd } from "../lib/pricing";
import { useForecastState } from "../state/costForecast";
import { Switch } from "./Sheet";

/** The Automations page: list or calendar of routines, opened from the profile menu and the side panel. */
export function AutomationsPanel() {
  const automations = useApp((s) => s.automations);
  const prefs = useApp((s) => s.prefs);
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  // opened from a repeated request: start the editor filled in
  useEffect(() => {
    const draft = getState().ui.automationDraft;
    if (!draft) return;
    setUi({ automationDraft: null });
    if (draft.text) {
      // plain words from the chat: read the schedule the same way "Set it up" does
      const parsed = parseAutomation(draft.text);
      const start =
        parsed.schedule.start ?? (parsed.schedule.kind === "interval" ? Date.now() + 15 * 60_000 : joinDateTime(dateInput(Date.now()), parsed.schedule.time));
      setEditor({ draft: { ...blankDraft(draft.botId), name: parsed.name, prompt: parsed.prompt, schedule: { ...parsed.schedule, start } } });
      return;
    }
    setEditor({ draft: { ...blankDraft(draft.botId), name: draft.name, prompt: draft.prompt } });
  }, []);
  const view = prefs.automationView ?? "list";
  const setPrefs = (patch: Partial<typeof prefs>) => setState((s) => ({ prefs: { ...s.prefs, ...patch } }));
  const canKeepAwake = !!window.desktop?.power;

  const [query, setQuery] = useState("");
  const matching = automations.filter((a) =>
    [a.name, a.prompt, describeTrigger(a)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const limited = automations.filter((a) => a.lastOutcome?.limited);
  const providers = [...new Set(limited.map((a) => a.lastOutcome!.limited!))];

  return (
    <main className="workspace-page flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-4 sm:px-6">
        <button type="button" aria-label="Back to chat" onClick={closeSheet} className="grid size-8 place-items-center rounded-[9px] text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
          <ArrowLeft size={16} />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-[21px] font-semibold tracking-[-0.035em] text-ink">Automations</h1>
        <div className="view-control inline-flex rounded-[11px] bg-card p-1 ring-1 ring-white/[0.07]" role="group" aria-label="View">
          {(
            [
              ["list", <List key="l" size={13} />, "List"],
              ["calendar", <CalendarDays key="c" size={13} />, "Calendar"],
            ] as const
          ).map(([id, icon, label]) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={view === id}
              onClick={() => setPrefs({ automationView: id })}
              className={`flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] transition ${view === id ? "bg-white/[0.12] text-ink" : "text-ink-secondary hover:text-ink"}`}
            >
              {icon}
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setEditor({})} className="flex h-8 items-center gap-1.5 rounded-[9px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110">
          <Plus size={14} /> New
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4 sm:px-6">
        {providers.map((p) => {
          const hit = limited.filter((a) => a.lastOutcome?.limited === p);
          const latest = Math.max(...hit.map((a) => a.lastRun ?? 0));
          return (
            <div key={p} role="status" className="mx-auto flex w-full max-w-[760px] animate-rise-in items-center gap-2.5 rounded-[12px] bg-[#f5a524]/10 px-3.5 py-2.5 text-[12.5px] ring-1 ring-[#f5a524]/30">
              <AlertTriangle size={14} className="shrink-0 text-[#f5a524]" />
              <span className="min-w-0 flex-1 text-ink">
                <span className="font-medium">{p}: at its limit</span>
                <span className="text-ink-secondary">
                  {" "}
                  · {hit.length === 1 ? `“${hit[0]!.name}”` : `${hit.length} automations`} couldn't run · {formatAgo(latest)}
                </span>
              </span>
            </div>
          );
        })}

        {view === "calendar" ? (
          <AutomationCalendar onOpen={setEditor} />
        ) : (
          <div className="mx-auto min-h-0 w-full max-w-[840px] flex-1 space-y-3 overflow-y-auto p-1">
            <p className="px-1 pb-1 text-[12px] leading-5 text-ink-tertiary">
              Automations run while Clowder is open. Scheduled runs catch up within 12 hours; task triggers respond to new status changes while the app is open.
              {window.desktop?.device ? " To run them while this computer is off, set up a cloud desktop in Settings → Devices." : ""}
            </p>
            {automations.length === 0 && <Empty onNew={() => setEditor({})} />}
            {automations.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 py-1">
                <p className="text-[13px] font-medium tabular-nums">{automations.filter((a) => a.enabled).length} active <span className="text-ink-tertiary">&middot; {automations.length} total</span></p>
                <label className="flex h-9 items-center gap-2 rounded-xl bg-field px-3 text-ink-secondary ring-1 ring-line focus-within:ring-accent">
                  <Search size={14} />
                  <input type="search" aria-label="Search automations" placeholder="Search automations" className="min-w-0 text-[13px] text-ink outline-none" value={query} onChange={(e) => setQuery(e.target.value)} />
                </label>
              </div>
            )}
            {automations.length > 0 && !matching.length && <p role="status" className="py-6 text-center text-sm text-ink-secondary">No matching automations</p>}
            {matching.map((a, i) => (
              <Row key={a.id} automation={a} index={i} onEdit={() => setEditor({ draft: a, existing: true })} />
            ))}

            {canKeepAwake && (
              <div className="!mt-4 flex items-center gap-3 rounded-[12px] px-4 py-3 ring-1 ring-white/[0.06]">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] text-ink">Keep this computer awake for scheduled automations</p>
                  <p className="text-[11.5px] text-ink-tertiary">While Clowder is open and an automation is on. The screen can still turn off.</p>
                </div>
                <Switch
                  label="Keep this computer awake for scheduled automations"
                  checked={!!prefs.keepAwake}
                  onChange={(next) => {
                    setPrefs({ keepAwake: next });
                    syncKeepAwake();
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {editor && <AutomationFlow request={editor} onClose={() => setEditor(null)} />}
    </main>
  );
}

function Row({ automation: a, index, onEdit }: { automation: Automation; index: number; onEdit: () => void }) {
  const bot = useApp((s) => s.bots.find((b) => b.id === a.botId));
  const forecastState = useForecastState();
  const forecast = useMemo(() => forecastAutomation(a, forecastState, Date.now()), [a, forecastState]);
  const cost =
    forecast.kind === "free"
      ? "$0"
      : forecast.kind === "dollars" && forecast.perMonth !== undefined
        ? `≈ ${formatUsd(forecast.perMonth)}/mo`
        : forecast.kind === "dollars"
          ? `≈ ${formatUsd(forecast.perRun)}/run`
          : null;
  const costWarning = a.enabled && forecast.warnings.length ? (forecast.warnings.some((w) => w.kind === "budget") ? "may pass budget" : "may pass limit") : null;
  const live = useApp((s) => !!(a.lastThreadId && s.running[a.lastThreadId]));
  const hasLog = useApp((s) => !!(a.lastThreadId && s.threads[a.lastThreadId]));
  const watch = useExternalStatus(a.id);

  const failed = a.lastOutcome && !a.lastOutcome.ok;
  const dot = live ? "bg-accent animate-pulse" : !a.enabled ? "bg-white/25" : failed ? "bg-[#f5a524]" : "bg-[#3ecf8e]";
  const status = [
    a.enabled ? "On" : "Off",
    live
      ? "running now"
      : a.enabled && a.trigger === "external" && watch
        ? watch.error ?? (watch.phase === "watching" ? `watching${watch.lastCheck ? ` · checked ${formatAgo(watch.lastCheck)}` : ""}` : watch.phase)
      : a.lastRun
        ? `checked ${formatAgo(a.lastRun)}${a.lastOutcome ? `, ${a.lastOutcome.summary}` : ""}`
        : "hasn't run yet",
    a.enabled && !live ? isScheduled(a) ? `next: ${formatWhen(a.nextRun)}` : "waiting for an event" : null,
    a.type === "goal" ? "goal" : null,
    a.postTo === "main" ? "posts to main thread" : null,
    cost,
  ].filter(Boolean);

  return (
    <div
      className="group flex animate-rise-in items-center gap-3 rounded-[14px] bg-card px-4 py-3.5 ring-1 ring-white/[0.05] transition hover:ring-white/[0.1]"
      style={{ animationDelay: `${Math.min(index, 6) * 40}ms` }}
    >
      <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />
      <button type="button" onClick={onEdit} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        {bot ? (
          <CatAvatar bot={bot} size={30} />
        ) : (
          <span className="grid size-[30px] place-items-center rounded-[9px] bg-white/[0.06]">
            <Timer size={14} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-ink">{a.name}</span>
          <span className="block truncate text-[12.5px] text-ink-secondary">
            {describeTrigger(a)}, {bot?.name ?? "a missing bot"} — {a.prompt}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-ink-tertiary">
            {status.join(" · ")}
            {costWarning && <span className="text-[#f5a524]"> · {costWarning}</span>}
          </span>
          {a.enabled && watch?.error && <span role="status" className="mt-1 block whitespace-normal text-[11.5px] text-danger">{watch.error}</span>}
        </span>
      </button>
      <div className="flex items-center gap-1">
        {a.enabled && watch?.phase === "attention" && <button type="button" title="Keep watching without repeating the interrupted run" className="rounded-[8px] px-2 py-1 text-[12px] text-ink-secondary hover:bg-white/[0.06]" onClick={async () => {
          try { await window.desktop?.events?.resume(a.id, externalSignature(a)); } catch (e) { toast(e instanceof Error ? e.message : "Couldn't resume."); }
        }}>Resume new events</button>}
        {hasLog && (
          <button
            type="button"
            title="Open the last run"
            aria-label={`Open the last run of ${a.name}`}
            onClick={() => {
              closeSheet();
              selectThread(a.lastThreadId!);
            }}
            className="grid size-7 place-items-center rounded-md text-ink-tertiary opacity-0 transition hover:bg-white/[0.08] hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
          >
            <ArrowUpRight size={14} />
          </button>
        )}
        <button
          type="button"
          title="Run now"
          aria-label={`Run ${a.name} now`}
          disabled={live}
          onClick={() => {
            void runRoutine(a.id, { manual: true });
            toast(`${a.name} started`);
          }}
          className="grid size-7 place-items-center rounded-md text-ink-secondary opacity-0 transition hover:bg-white/[0.08] hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-100"
        >
          {live ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
        </button>
        <Switch
          label={`${a.name} on`}
          checked={a.enabled}
          onChange={(next) => {
            if (next && a.trigger === "external") {
              try { parseExternalWatch(a.externalWatch, true); } catch (e) { toast(e instanceof Error ? e.message : "Edit this watch first."); return; }
            }
            if (next && a.trigger === "task-status" && !isTaskStatus(a.taskStatus)) {
              toast("Edit this automation to choose a task status first");
              return;
            }
            const nextRun = nextAutomationRun(a, Date.now());
            if (next && isScheduled(a) && a.schedule.kind === "once" && nextRun <= Date.now()) {
              toast("That one-off time has passed — edit it to pick a new time");
              return;
            }
            setState((s) => ({ automations: s.automations.map((x) => (x.id === a.id ? { ...x, enabled: next, externalWatch: x.trigger === "external" && next && x.externalWatch ? { ...x.externalWatch, armedAt: Date.now() } : x.externalWatch, nextRun: next ? nextRun : x.nextRun } : x)) }));
            syncKeepAwake();
          }}
        />
      </div>
    </div>
  );
}

function Empty({ onNew }: { onNew: () => void }) {
  return (
    <div className="flex panel-feature animate-rise-in flex-col items-center rounded-[20px] bg-card px-4 py-14 text-center ring-1 ring-inset ring-white/[0.08]">
      <span className="panel-icon">
        <Zap size={20} />
      </span>
      <p className="mt-3 text-[20px] font-semibold tracking-tight text-ink">No automations yet</p>
      <p className="mt-1 max-w-[360px] text-[12.5px] leading-5 text-ink-secondary">
        Schedule a morning briefing, a regular check or a weekly recap with an agent.
      </p>
      <button type="button" onClick={onNew} className="mt-4 flex h-9 items-center gap-1.5 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110">
        <Plus size={14} /> New automation
      </button>
    </div>
  );
}
