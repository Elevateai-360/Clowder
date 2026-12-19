import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, CalendarClock, Check, ChevronDown, Flag, ListChecks, Paperclip, Phone, Sparkles, Trash2, Webhook, X } from "lucide-react";
import { dateInput, describeSchedule, formatWhen, joinDateTime, nextRunAfter, parseAutomation, timeInput } from "../lib/schedule";
import { describeTrigger, isScheduled, isTaskStatus } from "../lib/taskTriggers";
import { saveAutomation } from "../state/automations";
import { defaultWatch, parseExternalWatch, watchApp } from "../lib/externalEvents";
import { ExternalWatchFields } from "./ExternalWatchFields";
export { saveAutomation } from "../state/automations";
import { STATUS_LABEL, STATUS_ORDER } from "../lib/tasks";
import { toast, uid } from "../state/actions";
import { setState, useApp } from "../state/store";
import type { Automation, Schedule } from "../types";
import { CatAvatar } from "./CatAvatar";
import { WebhookDetails } from "./VoiceAndApi";
import { RunOnPicker } from "./CloudDesktop";

import { Select } from "./Select";
import { CostEstimate } from "./CostEstimate";
import { forecastAutomation } from "../lib/costForecast";
import { useForecastState } from "../state/costForecast";
export type AutomationDraft = Omit<Automation, "nextRun">;

/** What opens the flow: nothing (start at "What should happen?"), or a draft to edit / prefill. */
export interface EditorRequest {
  draft?: AutomationDraft;
  /** true when the draft is an existing automation */
  existing?: boolean;
}

const MAX_ATTACHMENT = 200_000;

export function blankDraft(botId: string, start = defaultStart()): AutomationDraft {
  return {
    id: uid("auto"),
    name: "",
    botId,
    prompt: "",
    schedule: { kind: "daily", time: timeInput(start), start },
    enabled: true,
    type: "task",
    postTo: "run",
    maxMinutes: 180,
  };
}

function defaultStart(): number {
  const d = new Date();
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15, 0, 0);
  return d.getTime();
}

/* -------------------------------------------------------------- the flow */

export function AutomationFlow({ request, onClose }: { request: EditorRequest; onClose: () => void }) {
  const bots = useApp((s) => s.bots);
  const fallbackBot = bots.find((b) => b.chief && !b.hidden)?.id ?? bots.find((b) => !b.hidden)?.id ?? bots[0]?.id ?? "";
  const [step, setStep] = useState<"what" | "when" | "form">(request.draft ? "form" : "what");
  const [draft, setDraft] = useState<AutomationDraft>(() => request.draft ?? blankDraft(fallbackBot));
  const [text, setText] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const setUp = () => {
    const parsed = parseAutomation(text);
    const start =
      parsed.schedule.start ??
      (parsed.schedule.kind === "interval" ? defaultStart() : joinDateTime(dateInput(Date.now()), parsed.schedule.time));
    setDraft((d) => ({ ...d, name: parsed.name, prompt: parsed.prompt, schedule: { ...parsed.schedule, start } }));
    setStep("form");
    if (!parsed.understood) toast("Couldn't tell when from that — check the time below");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]" />
      {step === "what" && (
        <Card key="what" label="What should happen?" width="max-w-[560px]">
          <div className="p-6">
            <h2 className="text-[20px] font-semibold tracking-[-0.01em] text-ink">What should happen?</h2>
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && text.trim()) {
                  e.preventDefault();
                  setUp();
                }
              }}
              rows={4}
              placeholder="e.g. every morning at 9, send me a summary of my inbox"
              className="mt-4 w-full resize-none rounded-[12px] bg-field px-4 py-3 text-[14px] leading-6 text-ink outline-none ring-1 ring-white/[0.08] placeholder:text-ink-tertiary focus:ring-accent/50"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" onClick={() => setText(ex)} className="rounded-full bg-white/[0.05] px-2.5 py-1 text-[11.5px] text-ink-secondary transition hover:bg-white/[0.1] hover:text-ink">
                  {ex}
                </button>
              ))}
            </div>
            <div className="mt-6 flex items-center justify-end gap-2">
              <button type="button" onClick={() => setStep("when")} className="h-9 rounded-[10px] px-3.5 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink">
                Set it up yourself
              </button>
              <button type="button" disabled={!text.trim()} onClick={setUp} className={primary}>
                <Sparkles size={14} /> Set it up
              </button>
            </div>
          </div>
        </Card>
      )}

      {step === "when" && (
        <WhenStep
          onBack={() => setStep("what")}
          onContinue={(trigger) => {
            setDraft((d) => ({ ...d, trigger, taskStatus: trigger === "task-status" ? "in_review" : undefined }));
            setStep("form");
          }}
        />
      )}

      {step === "form" && (
        <AutomationForm
          key={draft.id + draft.name}
          draft={draft}
          existing={!!request.existing}
          onBack={request.draft ? undefined : () => setStep("what")}
          onCancel={onClose}
          onSaved={onClose}
        />
      )}
    </div>
  );
}

const EXAMPLES = ["Every morning at 9, summarise my inbox", "Every 30 minutes, check my calendar for changes", "Fridays at 4pm, draft a weekly recap"];

function Card({ children, label, width }: { children: ReactNode; label: string; width: string }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className={`relative flex max-h-[88vh] w-full ${width} animate-pop-in flex-col overflow-hidden rounded-[18px] border border-white/[0.08] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]`}
    >
      {children}
    </div>
  );
}

/* --------------------------------------------------------------- trigger */

type Trigger = NonNullable<Automation["trigger"]>;

function WhenStep({ onBack, onContinue }: { onBack: () => void; onContinue: (trigger: Trigger) => void }) {
  const [picked, setPicked] = useState<Trigger>("schedule");
  const choices = [
    { id: "external", icon: <Webhook size={18} />, title: "When something changes outside Clowder", sub: "Gmail, Google Calendar, GitHub, or a file", ready: !!window.desktop?.events },
    { id: "schedule", icon: <CalendarClock size={18} />, title: "On a schedule", sub: "At a time, or again and again", ready: true },
    { id: "task-status", icon: <ListChecks size={18} />, title: "When a task changes status", sub: "A Clowder task moves to In review, Done, or another status", ready: true },
    {
      id: "webhook",
      icon: <Webhook size={18} />,
      title: "When another app sends something",
      sub: window.desktop?.botApi ? "A program on this computer calls its webhook" : "In the desktop app",
      ready: !!window.desktop?.botApi,
    },
  ];
  return (
    <Card label="When should it run?" width="max-w-[520px]">
      <div className="p-6">
        <h2 className="text-[20px] font-semibold tracking-[-0.01em] text-ink">When</h2>
        <p className="mt-1 text-[13px] text-ink-secondary">What starts each run?</p>
        <div className="mt-4 space-y-2">
          {choices.map((c, i) => (
            <button
              key={c.id}
              type="button"
              disabled={!c.ready}
              onClick={c.ready ? () => setPicked(c.id as Trigger) : undefined}
              onDoubleClick={c.ready ? () => onContinue(c.id as Trigger) : undefined}
              aria-pressed={picked === c.id}
              className={`flex w-full animate-rise-in items-center gap-3 rounded-[12px] px-4 py-3 text-left ring-1 transition ${
                picked === c.id ? "bg-accent/10 ring-accent/50 hover:bg-accent/15" : c.ready ? "bg-white/[0.03] ring-white/[0.06] hover:bg-white/[0.06]" : "cursor-not-allowed bg-white/[0.03] opacity-60 ring-white/[0.06]"
              }`}
              style={{ animationDelay: `${i * 40}ms` }}
            >
              <span className={`grid size-9 place-items-center rounded-[10px] ${picked === c.id ? "bg-accent/20 text-accent" : "bg-white/[0.06] text-ink-tertiary"}`}>{c.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium text-ink">{c.title}</span>
                <span className="block text-[12px] text-ink-tertiary">{c.sub}</span>
              </span>
              {picked === c.id ? <Check size={16} className="text-accent" /> : c.ready ? null : <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[10.5px] text-ink-tertiary">{c.id === "webhook" ? "Desktop" : "Soon"}</span>}
            </button>
          ))}
        </div>
        <div className="mt-6 flex items-center justify-between">
          <button type="button" onClick={onBack} className="flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink">
            <ArrowLeft size={14} /> Back
          </button>
          <button type="button" onClick={() => onContinue(picked)} className={primary}>
            Continue
          </button>
        </div>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ form */

type Repeat = "once" | "15" | "30" | "60" | "daily" | "weekdays" | "weekly";

function repeatOf(s: Schedule): Repeat {
  if (s.kind === "interval") return s.everyMinutes === 15 ? "15" : s.everyMinutes === 30 ? "30" : "60";
  if (s.kind === "hourly") return "60";
  return s.kind;
}

const REPEAT_LABEL: Record<Repeat, string> = {
  once: "Does not repeat",
  "15": "Every 15 minutes",
  "30": "Every 30 minutes",
  "60": "Every hour",
  daily: "Every day",
  weekdays: "Weekdays",
  weekly: "Every week",
};

const CHIPS: { id: Repeat; label: string }[] = [
  { id: "once", label: "Once" },
  { id: "daily", label: "Every day" },
  { id: "weekdays", label: "Weekdays" },
  { id: "weekly", label: "Every week" },
];

const STOP_AFTER = [15, 30, 60, 180, 360];

function AutomationForm({
  draft: initial,
  existing,
  onBack,
  onCancel,
  onSaved,
}: {
  draft: AutomationDraft;
  existing: boolean;
  onBack?: () => void;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const bots = useApp((s) => s.bots);
  const goals = useApp((s) => s.goals);
  const [d, setD] = useState<AutomationDraft>(initial);
  const start = d.schedule.start ?? defaultStart();
  const [date, setDate] = useState(dateInput(start));
  const [time, setTime] = useState(d.schedule.kind === "interval" || d.schedule.kind === "hourly" ? timeInput(start) : d.schedule.time);
  const [repeat, setRepeat] = useState<Repeat>(repeatOf(d.schedule));
  const [more, setMore] = useState(existing && (d.type === "goal" || d.postTo === "main" || !!d.attachments?.length || !!d.goalId || (d.runOn ?? "any") !== "any"));
  const [picker, setPicker] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<AutomationDraft>) => setD((x) => ({ ...x, ...patch }));
  const webhook = d.trigger === "webhook";
  const taskEvent = d.trigger === "task-status";
  const external = d.trigger === "external";
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reveal, setReveal] = useState<{ url: string; secret: string; enabled: boolean; cloudUrl?: string } | null>(null);
  const makeHook = async () => {
    const api = window.desktop?.botApi;
    if (!api) return false;
    try {
      const hook = await api.newHook(d.id);
      const status = await api.status();
      // a cloud desktop with a public address takes the same hook from the internet
      const cloud = (await window.desktop?.device?.list().catch(() => []))?.find((x) => x.kind === "cloud" && !x.revoked && x.info.publicUrl);
      setReveal({ url: hook.url, secret: hook.secret, enabled: status.enabled, cloudUrl: cloud ? `${cloud.info.publicUrl}/v1/hooks/${hook.hookId}` : undefined });
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't make the webhook");
      return false;
    }
  };

  const schedule = useMemo<Schedule>(() => {
    const at = joinDateTime(date, time);
    switch (repeat) {
      case "once":
        return { kind: "once", time, start: at };
      case "15":
      case "30":
      case "60":
        return { kind: "interval", time, start: at, everyMinutes: Number(repeat) };
      case "weekly":
        return { kind: "weekly", time, start: at, day: new Date(at).getDay() };
      default:
        return { kind: repeat, time, start: at };
    }
  }, [date, time, repeat]);
  // what this automation would cost, as it would be saved (switched on)
  const forecastState = useForecastState();
  const forecast = useMemo(() => forecastAutomation({ ...d, schedule, enabled: true } as Automation, forecastState, Date.now()), [d, schedule, forecastState]);

  const next = nextRunAfter(schedule, Date.now() - 1);
  const inPast = isScheduled(d) && repeat === "once" && next < Date.now();
  const bot = bots.find((b) => b.id === d.botId);
  const missingField = !d.name.trim() ? "Add a title at the top to save." : !d.prompt.trim() ? "Add instructions for the agent to save." : !bot ? "Choose an agent to save." : inPast ? "Choose a future start time to save." : taskEvent && !isTaskStatus(d.taskStatus) ? "Choose a task status to save." : "";
  const ready = !missingField;

  const save = async () => {
    if (saving) return;
    setSaving(true); setSaveError("");
    try {
    let externalWatch = d.externalWatch;
    if (external) {
      if (!window.desktop?.events) throw Error("External watches require the updated desktop app.");
      externalWatch = parseExternalWatch(d.externalWatch ?? defaultWatch("gmail"));
      externalWatch.armedAt = Date.now();
      if (externalWatch.kind === "file") {
        const device = await window.desktop.device?.self();
        if (!device?.id) throw Error("Couldn't identify this computer.");
        await window.desktop.files?.read(externalWatch.path, d.botId);
        if (!await window.desktop.files?.root(d.botId)) throw Error("Choose this agent's working folder first.");
        externalWatch.deviceId = device.id;
      } else {
        const status = await window.desktop.apps?.refresh();
        const accounts = status?.accounts.filter((a) => a.appId === watchApp(externalWatch!) && a.status === "ACTIVE");
        if (!accounts?.length) throw Error("Connect this app before saving the watch.");
        if (accounts.length !== 1) throw Error("Use one active account for this app before saving a watch.");
        externalWatch.accountId = accounts[0].accountId;
      }
      parseExternalWatch(externalWatch, true);
    }
    const routine = saveAutomation({ ...d, externalWatch: external ? externalWatch : undefined, name: d.name.trim(), prompt: d.prompt.trim(), schedule, enabled: existing ? d.enabled : true });
    if (webhook) {
      const status = await window.desktop?.botApi?.status().catch(() => null);
      const hasHook = !!status?.hooks.some((h) => h.automationId === routine.id);
      toast(`${routine.name} saved · runs when its webhook is called`);
      if (!hasHook && (await makeHook())) return;
      onSaved();
      return;
    }
    void window.desktop?.botApi?.removeHooks(routine.id).catch(() => undefined);
    toast(taskEvent || external ? `${routine.name} · ${describeTrigger(routine)} · keep Clowder open` : `${routine.name} · next ${formatWhen(routine.nextRun)} · keep Clowder open`);
    onSaved();
    } catch (e) { setSaveError(e instanceof Error ? e.message : "Couldn't save this watch."); }
    finally { setSaving(false); }
  };

  const remove = () => {
    void window.desktop?.botApi?.removeHooks(d.id).catch(() => undefined);
    setState((s) => ({ automations: s.automations.filter((a) => a.id !== d.id) }));
    toast(`${d.name} deleted`);
    onSaved();
  };

  const attach = async (f: File) => {
    if (f.size > MAX_ATTACHMENT) {
      toast("That file is over 200 KB — attach a smaller text file");
      return;
    }
    const text = await f.text();
    set({ attachments: [...(d.attachments ?? []).filter((a) => a.name !== f.name), { name: f.name, text }] });
  };

  if (reveal) {
    return (
      <Card label="Webhook ready" width="max-w-[560px]">
        <WebhookDetails hook={reveal} enabled={reveal.enabled || !!reveal.cloudUrl} onDone={onSaved} />
      </Card>
    );
  }

  return (
    <Card label={existing ? "Edit automation" : "New automation"} width="max-w-[620px]">
      <header className="flex items-center gap-2 border-b border-white/[0.06] px-5 py-3.5">
        {onBack && (
          <button type="button" aria-label="Back" onClick={onBack} className="grid size-7 place-items-center rounded-md text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
            <ArrowLeft size={15} />
          </button>
        )}
        <p className="flex-1 text-[13px] font-medium text-ink-secondary">{existing ? "Edit automation" : "New automation"}</p>
        <button type="button" aria-label="Close" onClick={onCancel} className="grid size-7 place-items-center rounded-md text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
          <X size={15} />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        <input
          autoFocus={!d.name}
          value={d.name}
          onChange={(e) => set({ name: e.target.value })}
          placeholder="What should happen?"
          aria-label="Title"
          aria-required="true"
          className="w-full bg-transparent text-[21px] font-semibold tracking-[-0.01em] text-ink outline-none placeholder:text-ink-tertiary"
        />

        <Section title="When">
          <Select
            aria-label="Trigger"
            value={d.trigger ?? "schedule"}
            onChange={(e) => set({ trigger: e.target.value as Trigger, taskStatus: e.target.value === "task-status" ? d.taskStatus ?? "in_review" : undefined })}
            className={`${field} mb-3 w-full`}
          >
            <option value="schedule">On a schedule</option>
            <option value="task-status">When a task changes status</option>
            {(window.desktop?.events || external) && <option value="external">When something changes outside Clowder</option>}
            {(window.desktop?.botApi || webhook) && <option value="webhook">When another app calls its webhook</option>}
          </Select>
          {external ? <ExternalWatchFields value={d.externalWatch} botId={d.botId} onChange={(externalWatch) => set({ externalWatch })} /> : taskEvent ? (
            <div className="space-y-2">
              <label className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-secondary">
                When any task moves to
                <Select aria-label="Task status" value={d.taskStatus ?? ""} onChange={(e) => { if (isTaskStatus(e.target.value)) set({ taskStatus: e.target.value }); }} className={`${field} w-full sm:w-[190px]`}>
                  <option value="" disabled>Choose a status</option>
                  {STATUS_ORDER.map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
                </Select>
              </label>
              <p className="text-[11.5px] leading-5 text-ink-tertiary">Runs for new status changes while Clowder is open. Existing tasks do not trigger a run when you turn it on. The agent receives the task and its previous and new status.</p>
            </div>
          ) : webhook ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-2 text-[12.5px] text-ink-secondary">
                <Webhook size={14} className="text-accent" /> Runs each time a program on this computer calls its webhook.
              </span>
              {existing && window.desktop?.botApi && (
                <button type="button" onClick={() => void makeHook()} className="h-8 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06]">
                  New address & secret
                </button>
              )}
              <button type="button" onClick={() => set({ trigger: "schedule" })} className="text-[12px] text-ink-tertiary hover:text-ink">
                Use a schedule instead
              </button>
            </div>
          ) : (
          <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-14 text-[12.5px] text-ink-secondary">Starts</span>
            <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Start date" className={`${field} w-[150px]`} />
            <input type="time" value={time} onChange={(e) => e.target.value && setTime(e.target.value)} aria-label="Start time" className={`${field} w-[118px]`} />
          </div>
          <div className="mt-2.5 flex flex-wrap gap-1.5 sm:pl-16">
            {CHIPS.map((c) => (
              <Chip key={c.id} on={repeat === c.id} onClick={() => setRepeat(c.id)}>
                {c.label}
              </Chip>
            ))}
            {(repeat === "15" || repeat === "30" || repeat === "60") && (
              <Chip on onClick={() => setMore(true)}>
                {REPEAT_LABEL[repeat]}
              </Chip>
            )}
          </div>
          <p className={`mt-2 text-[11.5px] sm:pl-16 ${inPast ? "text-danger" : "text-ink-tertiary"}`}>
            {inPast ? "That time has already passed." : `${describeSchedule(schedule)} · first run ${formatWhen(next)}`}
          </p>
          {!inPast && <p className="mt-1 text-[11.5px] text-ink-tertiary sm:pl-16">Runs while Clowder is open. Keep it open (it can stay minimized) for this to happen on time.</p>}
          </>
          )}
        </Section>

        <Section title="Who does it">
          <div className="relative">
            <button
              type="button"
              onClick={() => setPicker((v) => !v)}
              aria-expanded={picker}
              className="flex h-11 w-full items-center gap-2.5 rounded-[10px] bg-field px-3 text-left ring-1 ring-white/[0.07] transition hover:ring-white/15"
            >
              {bot && <CatAvatar bot={bot} size={26} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-ink">{bot?.name ?? "Choose a bot"}</span>
                {bot && <span className="block truncate text-[11px] text-ink-tertiary">{bot.role}</span>}
              </span>
              <ChevronDown size={15} className={`text-ink-tertiary transition ${picker ? "rotate-180" : ""}`} />
            </button>
            {picker && (
              <div role="listbox" aria-label="Bots" className="absolute left-0 right-0 top-[calc(100%+6px)] z-10 max-h-[240px] animate-pop-in overflow-y-auto rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
                {bots
                  .filter((b) => !b.hidden)
                  .map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      role="option"
                      aria-selected={b.id === d.botId}
                      onClick={() => {
                        set({ botId: b.id });
                        setPicker(false);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left transition hover:bg-white/[0.07]"
                    >
                      <CatAvatar bot={b} size={24} />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{b.name}</span>
                      <span className="truncate text-[11.5px] text-ink-tertiary">{b.role}</span>
                      {b.id === d.botId && <Check size={14} className="text-accent" />}
                    </button>
                  ))}
              </div>
            )}
          </div>
          <p className="mt-1.5 text-[11.5px] text-ink-tertiary">This bot owns each run.</p>
        </Section>

        <textarea
          value={d.prompt}
          onChange={(e) => set({ prompt: e.target.value })}
          rows={4}
          placeholder="Tell the bot what to do each time"
          aria-label="Instructions"
          className="w-full resize-y rounded-[12px] bg-field px-4 py-3 text-[13.5px] leading-6 text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20"
        />

        <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="flex items-center gap-1 text-[12.5px] text-ink-secondary transition hover:text-ink">
          <ChevronDown size={14} className={`transition ${more ? "rotate-180" : ""}`} /> More options
        </button>

        {more && (
          <div className="animate-rise-in space-y-5">
            <div className="inline-flex rounded-[10px] bg-white/[0.05] p-0.5">
              <span className="rounded-[8px] bg-white/[0.1] px-3 py-1 text-[12.5px] text-ink">Routine</span>
              <span title="Coming soon" className="flex cursor-not-allowed items-center gap-1 px-3 py-1 text-[12.5px] text-ink-tertiary">
                <Phone size={12} /> Call
              </span>
            </div>

            <Section title="Routine type">
              <div className="grid gap-2 sm:grid-cols-2">
                <Option on={d.type !== "goal"} onClick={() => set({ type: "task" })} icon={<ListChecks size={16} />} title="Bot task" sub="One bot owns and completes each run." />
                <Option on={d.type === "goal"} onClick={() => set({ type: "goal" })} icon={<Flag size={16} />} title="Goal" sub="The bot keeps working until the goal is done, alone or leading a group." />
              </div>
            </Section>

            {isScheduled(d) && <Section title="Repeats">
              <Select value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)} aria-label="Repeats" className={`${field} w-full sm:w-[240px]`}>
                {(Object.keys(REPEAT_LABEL) as Repeat[]).map((r) => (
                  <option key={r} value={r}>
                    {REPEAT_LABEL[r]}
                  </option>
                ))}
              </Select>
              <p className="mt-1.5 text-[11.5px] leading-5 text-ink-tertiary">
                Runs while the app is open. A run missed by less than 12 hours happens when the app is back; older ones are skipped.
              </p>
            </Section>}

            <CostEstimate forecast={forecast} automation={d} botName={bots.find((b) => b.id === d.botId)?.name ?? "This agent"} />

            <Section title="Advanced">
              <label className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-secondary">
                Stops after
                <Select value={d.maxMinutes ?? 180} onChange={(e) => set({ maxMinutes: Number(e.target.value) })} className={`${field} w-[110px]`}>
                  {STOP_AFTER.map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? `${m} min` : `${m / 60} hr`}
                    </option>
                  ))}
                </Select>
                of work
              </label>
            </Section>

            <Section title="Post results to">
              <Select value={d.postTo ?? "run"} onChange={(e) => set({ postTo: e.target.value as "run" | "main" })} aria-label="Post results to" className={`${field} w-full sm:w-[280px]`}>
                <option value="run">Only the run log</option>
                <option value="main">The bot's main thread</option>
              </Select>
              <p className="mt-1.5 text-[11.5px] leading-5 text-ink-tertiary">
                Each run starts with fresh context in its own thread; full execution details stay in that run log.
              </p>
            </Section>

            <Section title="Serves goal">
              <Select value={d.goalId ?? ""} onChange={(e) => set({ goalId: e.target.value || undefined })} aria-label="Goal" className={`${field} w-full sm:w-[280px]`}>
                <option value="">No goal</option>
                {goals
                  .filter((g) => g.status === "active" || g.id === d.goalId)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
              </Select>
            </Section>

            <Section title="Attachments">
              <div className="flex flex-wrap items-center gap-1.5">
                {(d.attachments ?? []).map((a) => (
                  <span key={a.name} className="flex items-center gap-1 rounded-full bg-white/[0.06] py-1 pl-2.5 pr-1 text-[12px] text-ink">
                    {a.name}
                    <button type="button" aria-label={`Remove ${a.name}`} onClick={() => set({ attachments: d.attachments?.filter((x) => x.name !== a.name) })} className="grid size-5 place-items-center rounded-full text-ink-tertiary hover:bg-white/[0.1] hover:text-ink">
                      <X size={11} />
                    </button>
                  </span>
                ))}
                <button type="button" onClick={() => file.current?.click()} className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] text-ink-secondary ring-1 ring-white/[0.08] transition hover:bg-white/[0.06] hover:text-ink">
                  <Paperclip size={12} /> Add attachment
                </button>
                <input
                  ref={file}
                  type="file"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void attach(f);
                    e.target.value = "";
                  }}
                />
              </div>
            </Section>

            <Section title="Where it runs">
              <RunOnPicker value={d.runOn ?? "any"} onChange={(runOn) => set({ runOn })} />
            </Section>
          </div>
        )}
      </div>

      {saveError && <p role="alert" className="px-6 py-2 text-[12px] text-danger">{saveError}</p>}
      {missingField && <div id="automation-save-hint" role="status" className="flex shrink-0 flex-wrap items-center gap-2 px-6 pb-2 text-[12px] text-ink-secondary"><span>{missingField}</span>{!d.name.trim() && <button type="button" className="rounded-md px-2 py-1 text-accent hover:bg-white/[0.06]" onClick={() => { const title = document.querySelector<HTMLInputElement>('[role="dialog"] [aria-label="Title"]'); title?.scrollIntoView({ block: "center", behavior: "smooth" }); title?.focus({ preventScroll: true }); }}>Add title</button>}</div>}
      <footer className="flex items-center gap-2 border-t border-white/[0.06] px-5 py-3">
        {existing && (
          <button type="button" onClick={remove} className="flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] text-ink-tertiary transition hover:bg-danger/15 hover:text-danger">
            <Trash2 size={13} /> Delete
          </button>
        )}
        <span className="flex-1" />
        <button type="button" onClick={onCancel} className="h-9 rounded-[10px] px-3.5 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink">
          Cancel
        </button>
        <button type="button" disabled={!ready || saving} aria-describedby={missingField ? "automation-save-hint" : undefined} onClick={save} className={primary}>
          {saving ? "Saving…" : "Save"}
        </button>
      </footer>
    </Card>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">{title}</p>
      {children}
    </section>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-8 rounded-full px-3 text-[12.5px] transition ${on ? "bg-accent text-accent-ink" : "bg-white/[0.05] text-ink-secondary hover:bg-white/[0.1] hover:text-ink"}`}
    >
      {children}
    </button>
  );
}

function Option({ on, onClick, icon, title, sub, disabled }: { on: boolean; onClick?: () => void; icon: ReactNode; title: string; sub: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`flex items-start gap-2.5 rounded-[12px] px-3 py-2.5 text-left ring-1 transition ${
        on ? "bg-accent/10 ring-accent/50" : disabled ? "cursor-not-allowed bg-white/[0.02] opacity-55 ring-white/[0.06]" : "bg-white/[0.03] ring-white/[0.07] hover:bg-white/[0.06]"
      }`}
    >
      <span className={`mt-0.5 ${on ? "text-accent" : "text-ink-tertiary"}`}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-ink">{title}</span>
        <span className="block text-[11.5px] leading-[1.45] text-ink-tertiary">{sub}</span>
      </span>
    </button>
  );
}

const primary =
  "flex h-9 items-center gap-1.5 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary";
const field = "h-9 rounded-[9px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.07] focus:ring-white/20";
