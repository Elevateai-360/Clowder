import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Download, ExternalLink, Mail, MessageSquare, MoreHorizontal, RotateCw, Send, Square, Trash2 } from "lucide-react";
import { closeSheet, selectThread, stopThread } from "../../state/actions";
import { useApp } from "../../state/store";
import { clockTime, formatDuration, meetingNotes, meetingWho, transcriptProgress, type Meeting } from "../../lib/meetings";
import { stopMeetingCapture, useMeetingCapture } from "../../lib/meetingCapture";
import { askMeeting, followUpEmail, reconcileMeetingSummary, summarizeMeeting } from "../../state/meetings";
import { teachingReady } from "../../lib/teaching";
import { LOCAL_SPEECH_ID, type LocalSpeechStatus } from "../../lib/localSpeech";
import { confirmDialog } from "../ConfirmDialog";
import { SummaryTab } from "./SummaryTab";
import { TranscriptTab } from "./TranscriptTab";
import { button, field, hint, when } from "./ui";

type Tab = "summary" | "transcript" | "notes";
const TABS: { id: Tab; label: string }[] = [{ id: "summary", label: "Summary" }, { id: "transcript", label: "Transcript" }, { id: "notes", label: "Notes" }];

export function MeetingDocument({ meeting: m, onClose }: { meeting: Meeting; onClose: () => void }) {
  const api = window.desktop!.meetings!;
  const s = useApp((s) => s), capture = useMeetingCapture();
  const [tab, setTab] = useState<Tab>("summary"), [pasting, setPasting] = useState(false);
  const [botId, setBotId] = useState(s.bots.find((b) => b.chief)?.id ?? s.bots[0]?.id ?? "");
  const [provider, setProvider] = useState(LOCAL_SPEECH_ID), [language, setLanguage] = useState(m.transcript.language ?? "en");
  const [local, setLocal] = useState<LocalSpeechStatus>();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const refresh = () => { void api.localSpeechStatus().then((v) => { if (live) setLocal(v); }).catch(() => { if (live) setLocal({ phase: "error", message: "Couldn't check local speech. Restart Clowder and retry." }); }); };
    refresh(); const off = api.onChanged(refresh);
    return () => { live = false; off(); };
  }, [api]);
  const runBusy = !!(m.summaryRun && s.running[m.summaryRun.threadId]);
  const recording = capture.id === m.id && capture.phase !== "idle";
  useEffect(() => { if (m.summaryRun && !runBusy && !m.summaryError) void reconcileMeetingSummary(m).catch(() => undefined); }, [m, runBusy]);
  const act = async (fn: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(""); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "The operation failed."); } finally { setBusy(false); } };
  const openLink = () => void api.open(m.url!).catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't open the meeting."));
  const hasTranscript = !!m.transcript.segments.length;
  const meta = [when(m.createdAt), m.audio?.clips.length ? formatDuration(m.audio.durationMs) : null, meetingWho(m)].filter(Boolean).join(" · ");

  const exportNotes = () => {
    const blob = new Blob([meetingNotes(m)], { type: "text/markdown;charset=utf-8" }), url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = `${m.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "meeting"}.md`; a.click(); URL.revokeObjectURL(url);
  };
  const remove = async () => {
    if (!await confirmDialog({ title: `Delete "${m.title}"?`, body: "Its audio, transcript, notes and summary are removed from this computer. Conversations and tasks made from it stay.", confirmLabel: "Delete", danger: true })) return;
    await act(async () => { await api.remove(m.id); onClose(); });
  };

  return <div className="flex min-h-0 flex-1 flex-col">
    <header className="shrink-0 px-4 pt-4 sm:px-6">
      <div className="mx-auto flex w-full max-w-[760px] items-center gap-2">
        <button type="button" aria-label="Back to meetings" onClick={onClose} className="grid size-8 shrink-0 place-items-center rounded-[9px] text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink"><ArrowLeft size={16} /></button>
        <Title meeting={m} onError={setError} />
        <MoreMenu meeting={m} disabledDelete={recording || !!m.transcribing || busy} onOpenLink={openLink} onDelete={() => void remove()} />
        <button type="button" className={button} disabled={!hasTranscript} onClick={exportNotes}><Download size={13} /> Export</button>
      </div>
      <div className="mx-auto w-full max-w-[760px] pl-10">
        <p className={`${hint} truncate`}>{meta}</p>
        <Tabs value={tab} onChange={(t) => { setTab(t); if (t !== "transcript") setPasting(false); }} />
      </div>
    </header>

    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-3 sm:px-6"><div className="mx-auto w-full max-w-[760px] space-y-4">
      <StatusStrip meeting={m} provider={provider} language={language} recording={recording} runBusy={runBusy} busy={busy}
        onRetryTranscript={() => void act(() => api.transcribe(m.id, provider, language))} onRetrySummary={() => void act(() => summarizeMeeting(m.id, botId))} />
      {error && <p role="alert" className="px-1 text-[12px] text-danger">{error}</p>}
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label}>
        {tab === "summary" && <SummaryTab meeting={m} botId={botId} setBotId={setBotId} busy={busy} act={act} onOpenLink={openLink} onPaste={() => { setPasting(true); setTab("transcript"); }} onTranscript={() => setTab("transcript")} />}
        {tab === "transcript" && <TranscriptTab meeting={m} busy={busy} act={act} provider={provider} setProvider={setProvider} language={language} setLanguage={setLanguage} local={local} pasting={pasting} setPasting={setPasting} />}
        {tab === "notes" && <Notes key={m.id} meeting={m} />}
      </div>
    </div></div>

    {hasTranscript && <AskBar meeting={m} botId={botId} />}
  </div>;
}

function Title({ meeting: m, onError }: { meeting: Meeting; onError: (e: string) => void }) {
  const [value, setValue] = useState(m.title);
  useEffect(() => setValue(m.title), [m.title]);
  const save = () => {
    if (value.trim() === m.title) return;
    if (!value.trim()) { setValue(m.title); return; }
    void window.desktop!.meetings!.update(m.id, { title: value }).catch((e: unknown) => { setValue(m.title); onError(e instanceof Error ? e.message : "Couldn't rename the meeting."); });
  };
  return <input aria-label="Meeting title" value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setValue(m.title); requestAnimationFrame(() => (e.target as HTMLInputElement).blur()); } }}
    className="min-w-0 flex-1 truncate rounded-[8px] bg-transparent px-1.5 py-1 text-[17px] font-semibold tracking-[-0.01em] text-ink outline-none transition hover:bg-white/[0.04] focus:bg-white/[0.04] focus:ring-1 focus:ring-accent/40" />;
}

/** transitions.dev tabs-sliding: JS measures the active tab, CSS tweens the pill. */
function Tabs({ value, onChange }: { value: Tab; onChange: (t: Tab) => void }) {
  const bar = useRef<HTMLDivElement>(null), pill = useRef<HTMLSpanElement>(null), first = useRef(true);
  useLayoutEffect(() => {
    const move = (animate: boolean) => {
      const tab = bar.current?.querySelector<HTMLElement>('[aria-selected="true"]'), p = pill.current;
      if (!tab || !p) return;
      if (!animate) p.style.transition = "none";
      p.style.transform = `translateX(${tab.offsetLeft}px)`; p.style.width = `${tab.offsetWidth}px`;
      if (!animate) { void p.offsetWidth; p.style.transition = ""; }
    };
    move(!first.current); first.current = false;
    const onResize = () => move(false);
    window.addEventListener("resize", onResize); return () => window.removeEventListener("resize", onResize);
  }, [value]);
  const keys = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === value), next = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i + TABS.length - 1) % TABS.length : -1;
    if (next < 0) return;
    e.preventDefault(); onChange(TABS[next]!.id);
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  return <div ref={bar} role="tablist" aria-label="Meeting sections" className="t-tabs mt-3" onKeyDown={keys}>
    <span ref={pill} className="t-tabs-pill" aria-hidden />
    {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} className="t-tab" onClick={() => onChange(t.id)}>{t.label}</button>)}
  </div>;
}

function MoreMenu({ meeting: m, disabledDelete, onOpenLink, onDelete }: { meeting: Meeting; disabledDelete: boolean; onOpenLink: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = "flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] transition disabled:cursor-not-allowed disabled:opacity-40";
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return <div ref={ref} className="relative">
    <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="grid size-8 place-items-center rounded-[9px] text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink"><MoreHorizontal size={16} /></button>
    {open && <div role="menu" className="animate-pop-in absolute right-0 top-9 z-30 w-56 origin-top-right rounded-menu bg-raised p-1 shadow-xl ring-1 ring-white/[0.08]">
      {m.url && <button type="button" role="menuitem" className={`${item} text-ink hover:bg-white/[0.06]`} onClick={pick(onOpenLink)}><ExternalLink size={13} /> Open meeting link</button>}
      {m.summaryRun && <button type="button" role="menuitem" className={`${item} text-ink hover:bg-white/[0.06]`} onClick={pick(() => { closeSheet(); selectThread(m.summaryRun!.threadId); })}><MessageSquare size={13} /> Open summary conversation</button>}
      <button type="button" role="menuitem" disabled={disabledDelete} className={`${item} text-danger hover:bg-danger/10`} onClick={pick(onDelete)}><Trash2 size={13} /> Delete meeting</button>
    </div>}
  </div>;
}

function StatusStrip({ meeting: m, provider, language, recording, runBusy, busy, onRetryTranscript, onRetrySummary }: {
  meeting: Meeting; provider: string; language: string; recording: boolean; runBusy: boolean; busy: boolean; onRetryTranscript: () => void; onRetrySummary: () => void;
}) {
  const capture = useMeetingCapture(), api = window.desktop!.meetings!;
  const row = "animate-rise-in flex flex-wrap items-center gap-3 rounded-[12px] px-3.5 py-2.5 text-[12.5px] ring-1";
  const stop = (fn: () => void, label = "Stop") => <button type="button" onClick={fn} className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink"><Square size={10} /> {label}</button>;
  const retry = (fn: () => void) => <button type="button" disabled={busy} onClick={fn} className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-ink transition hover:bg-white/[0.06] disabled:opacity-40"><RotateCw size={11} /> Retry</button>;
  const progress = transcriptProgress(m, provider, language);
  const errors = [
    !recording && capture.error && capture.id === undefined ? { text: capture.error } : null,
    m.audio?.phase === "interrupted" && !m.transcript.segments.length ? { text: "Recording was interrupted. Saved segments are kept; the last unsaved minute may be missing." } : null,
    !m.transcribing && m.transcriptionError ? { text: m.transcriptionError, retry: onRetryTranscript } : null,
    !runBusy && m.summaryError ? { text: m.summaryError, retry: onRetrySummary } : null,
  ].filter((x): x is { text: string; retry?: () => void } => !!x);
  return <>
    {recording && <div role="status" className={`${row} bg-danger/[0.06] ring-danger/20`}>
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-danger" aria-hidden />
      <span className="text-ink">{capture.phase === "recording" ? "Recording" : capture.phase === "starting" ? "Starting…" : "Saving audio…"}</span>
      <span className="font-mono text-ink-secondary">{clockTime(capture.elapsedMs)}</span>
      <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-white/10"><span className="block h-full rounded-full bg-accent transition-[width] duration-150" style={{ width: `${capture.level * 100}%` }} /></span>
      {capture.phase === "recording" && capture.elapsedMs > 10_000 && capture.level < 0.001 && <span className={hint}>No sound right now</span>}
      {capture.phase === "recording" && stop(() => void stopMeetingCapture(), "Stop & save")}
    </div>}
    {m.transcribing && <div role="status" className={`${row} bg-accent/[0.06] ring-accent/20`}>
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-accent" aria-hidden />
      <span className="text-ink">Transcribing {progress.done} of {progress.total} minute{progress.total === 1 ? "" : "s"}</span>
      {stop(() => void api.cancelTranscription(m.id))}
    </div>}
    {runBusy && <div role="status" className={`${row} bg-accent/[0.06] ring-accent/20`}>
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-accent" aria-hidden />
      <span className="text-ink">Writing summary…</span>
      {stop(() => stopThread(m.summaryRun!.threadId))}
    </div>}
    {errors.map((e, i) => <div key={i} role="alert" className={`${row} bg-danger/[0.05] ring-danger/20`}>
      <span className="min-w-0 flex-1 text-danger">{e.text}</span>{e.retry && retry(e.retry)}
    </div>)}
  </>;
}

function Notes({ meeting: m }: { meeting: Meeting }) {
  const [text, setText] = useState(m.notes ?? ""), [state, setState] = useState<"saved" | "saving" | "error">("saved");
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | undefined>(undefined), live = useRef(true);
  const flush = () => {
    window.clearTimeout(timer.current);
    const v = pending.current; if (v === undefined) return; pending.current = undefined;
    void window.desktop!.meetings!.update(m.id, { notes: v }).then(() => { if (live.current) setState("saved"); }, () => { if (live.current) setState("error"); });
  };
  // Leaving the tab (or the meeting) right after typing still saves the last words.
  useEffect(() => { live.current = true; return () => { live.current = false; flush(); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (v: string) => {
    setText(v); setState("saving"); pending.current = v; window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 600);
  };
  return <section className="space-y-2">
    <textarea aria-label="Your notes" rows={14} maxLength={20_000} value={text} onChange={(e) => change(e.target.value)}
      placeholder="Your own notes: points to raise, things to follow up. They're kept with the meeting and given to the summary as context."
      className={`${field} min-h-[240px] resize-y text-[13.5px] leading-6`} />
    <p className={`${hint} px-1`} aria-live="polite">{state === "saving" ? "Saving…" : state === "error" ? "Couldn't save your notes. Keep this page open and try again." : "Saved with the meeting"}</p>
  </section>;
}

function AskBar({ meeting: m, botId }: { meeting: Meeting; botId: string }) {
  const s = useApp((s) => s), [q, setQ] = useState(""), [error, setError] = useState(""), [sending, setSending] = useState(false);
  const bot = s.bots.find((b) => b.id === botId), ready = teachingReady(bot, s);
  const reason = ready ? undefined : "Choose an agent with a connected AI provider on the Summary tab.";
  const run = async (fn: () => Promise<unknown>) => { setSending(true); setError(""); try { await fn(); setQ(""); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't ask the agent."); } finally { setSending(false); } };
  return <footer className="shrink-0 border-t border-white/[0.06] bg-canvas px-4 py-3 sm:px-6">
    <div className="mx-auto w-full max-w-[760px] space-y-1.5">
      <div className="flex items-center gap-2">
        <form className="flex min-w-0 flex-1 items-center gap-1 rounded-full bg-field pl-4 pr-1 ring-1 ring-white/[0.08] transition focus-within:ring-accent/50" onSubmit={(e) => { e.preventDefault(); if (q.trim()) void run(() => askMeeting(m.id, botId, q)); }}>
          <input aria-label="Ask about this meeting" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about this meeting…" disabled={!ready || sending} title={reason} className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-tertiary disabled:opacity-60" />
          <button type="submit" aria-label="Ask" disabled={!ready || sending || !q.trim()} className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.06] disabled:text-ink-tertiary"><Send size={13} /></button>
        </form>
        <button type="button" className={`${button} shrink-0 rounded-full`} disabled={!ready || sending} title={reason} onClick={() => void run(() => followUpEmail(m.id, botId))}><Mail size={13} /> Write a follow-up email</button>
      </div>
      {error ? <p role="alert" className="px-1 text-[12px] text-danger">{error}</p> : <p className={`${hint} px-1`}>Answers come from {bot?.name ?? "the agent"} using this meeting only, with tools off.</p>}
    </div>
  </footer>;
}
