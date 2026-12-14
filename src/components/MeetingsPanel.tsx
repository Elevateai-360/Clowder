import { useEffect, useState, type ReactNode } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { ArrowLeft, Check, ChevronRight, Download, ExternalLink, Mic, Plus, Square, Trash2, Video } from "lucide-react";
import { closeSheet, openSheet, selectThread, stopThread, toast } from "../state/actions";
import { useApp } from "../state/store";
import { clockTime, MAX_TRANSCRIPT, meetingNotes, transcriptText, type Meeting } from "../lib/meetings";
import { captureStatus, startMeetingCapture, stopMeetingCapture, useMeetingCapture } from "../lib/meetingCapture";
import { meetingActionTask, reconcileMeetingSummary, summarizeMeeting } from "../state/meetings";
import { teachingReady } from "../lib/teaching";
import { LOCAL_SPEECH_ID, type LocalSpeechStatus } from "../lib/localSpeech";
import { Switch } from "./Sheet";

import { Select as AppSelect, type SelectProps } from "./Select";
// Same vocabulary as the Automations page: 17px title, accent "New" in the
// header, a 760px column of cards (bg-card, ring white/5, rise-in stagger).
const field =
  "w-full rounded-[9px] bg-field px-3 py-2 text-[13px] leading-5 text-ink ring-1 ring-white/[0.08] outline-none transition placeholder:text-ink-tertiary focus:ring-accent/50 disabled:opacity-50";
const button =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";
const primary =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[9px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:text-ink-tertiary disabled:hover:brightness-100";
const ghost = "h-8 rounded-[9px] px-3 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink";
const hint = "text-[12px] leading-5 text-ink-tertiary";
const card = "animate-rise-in rounded-[14px] bg-card ring-1 ring-white/[0.05]";

export function MeetingCaptureBanner() {
  const capture = useMeetingCapture();
  if (capture.phase === "idle") return null;
  return <div role="status" className="flex shrink-0 flex-wrap items-center gap-3 bg-accent/10 px-4 py-2 text-[12px] text-ink ring-1 ring-accent/20">
    <span className="size-2 rounded-full bg-danger" /><span className="flex-1">{capture.phase === "recording" ? "Recording meeting" : capture.phase === "starting" ? "Starting meeting recording…" : "Saving meeting audio…"}</span>
    <span aria-hidden className="font-mono text-ink-secondary">{clockTime(capture.elapsedMs)}</span>
    <button type="button" onClick={() => openSheet("meetings")} className="text-accent">View meeting</button>
    <button type="button" disabled={capture.phase !== "recording"} onClick={() => void stopMeetingCapture()} className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-white/[0.06] disabled:opacity-40"><Square size={11} /> Stop</button>
  </div>;
}

/** The app's dropdown in the field style. */
function Select({ className = "", ...props }: SelectProps) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <AppSelect {...props} className={`${field} h-8 w-full !py-0`} />
    </span>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function MeetingsPanel() {
  const api = window.desktop?.meetings;
  const [rows, setRows] = useState<Meeting[]>([]), [selected, setSelected] = useState<string>();
  const [error, setError] = useState(""), [creating, setCreating] = useState(false);
  const [title, setTitle] = useState(""), [url, setUrl] = useState("");
  const [composing, setComposing] = useState(false);
  const capture = useMeetingCapture();
  useEffect(() => {
    let live = true;
    const refresh = () => { void api?.list().then((m) => { if (live) { setRows(m); setError(""); } }).catch((e) => { if (live) setError(e.message); }); };
    refresh(); const off = api?.onChanged(refresh); return () => { live = false; off?.(); };
  }, [api]);
  // opened while recording (e.g. from the banner): go straight to that meeting
  useEffect(() => { if (capture.id && capture.phase !== "idle") setSelected((s) => s ?? capture.id); }, [capture.id, capture.phase]);
  const meeting = rows.find((m) => m.id === selected);
  const available = !!api && !window.desktop?.worker;
  const showForm = available && !meeting && (composing || rows.length === 0);

  const create = async () => {
    if (!api) return;
    setCreating(true); setError("");
    try { const m = await api.create(title, url); setRows((r) => [m, ...r.filter((x) => x.id !== m.id)]); setSelected(m.id); setTitle(""); setUrl(""); setComposing(false); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't create meeting."); }
    finally { setCreating(false); }
  };

  return <main className="flex min-w-0 flex-1 animate-fade-in flex-col overflow-hidden bg-canvas">
    <header className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-4 sm:px-6">
      <button type="button" aria-label={meeting ? "Back to meetings" : "Back to chat"} onClick={() => (meeting ? setSelected(undefined) : closeSheet())} className="grid size-8 place-items-center rounded-[9px] text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
        <ArrowLeft size={16} />
      </button>
      <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.01em] text-ink">{meeting ? meeting.title : "Meetings"}</h1>
      {meeting?.url && <button type="button" className={button} onClick={() => void api?.open(meeting.url!).catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't open the meeting."))}><ExternalLink size={13} /> Open meeting</button>}
      {available && !meeting && rows.length > 0 && <button type="button" onClick={() => setComposing((c) => !c)} aria-expanded={composing} className="flex h-8 items-center gap-1.5 rounded-[9px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110"><Plus size={14} /> New</button>}
    </header>

    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 sm:px-6"><div className="mx-auto w-full max-w-[760px] space-y-3">
      {!available ? <p className={`${hint} px-1`}>Recording and locally saved meetings need the desktop app on your computer.</p> : meeting ? (
        <MeetingDetails key={meeting.id} meeting={meeting} onDelete={() => setSelected(undefined)} />
      ) : <>
        <p className={`${hint} px-1 pb-1`}>Record Google Meet, Zoom or Teams calls from your usual browser or app, then transcribe and summarize them when you choose. Everything stays on this computer unless you pick a cloud provider.</p>

        {showForm && <section className={`${card} space-y-3 p-4`}>
          <h2 className="text-[14px] font-medium text-ink">{rows.length ? "New meeting" : "Start your first meeting"}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5 text-[12px] text-ink-secondary">Title<input aria-label="Meeting title" autoFocus={composing} className={field} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && title.trim() && !creating) void create(); }} placeholder="Project catch-up" maxLength={200} /></label>
            <label className="space-y-1.5 text-[12px] text-ink-secondary">Meeting link <span className="text-ink-tertiary">(optional)</span><input aria-label="Meeting link" className={field} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Meet, Zoom or Teams URL" /></label>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={!title.trim() || creating} className={primary} onClick={() => void create()}><Plus size={14} />{creating ? "Saving…" : "Create meeting"}</button>
            {rows.length > 0 && <button type="button" className={ghost} onClick={() => setComposing(false)}>Cancel</button>}
          </div>
        </section>}

        {rows.map((m, i) => <MeetingRow key={m.id} meeting={m} index={i} live={capture.id === m.id && capture.phase !== "idle"} onOpen={() => setSelected(m.id)} />)}
      </>}
      {error && <p role="alert" className="px-1 text-[12px] text-danger">{error}</p>}
    </div></div>
  </main>;
}

function MeetingRow({ meeting: m, index, live, onOpen }: { meeting: Meeting; index: number; live: boolean; onOpen: () => void }) {
  const status = [
    when(m.createdAt),
    m.audio?.clips.length ? `${clockTime(m.audio.durationMs)} recorded` : "No audio yet",
    m.transcribing ? "transcribing…" : m.transcript.segments.length ? "transcript" : null,
    m.summary ? "summary" : null,
  ].filter(Boolean);
  return (
    <button type="button" onClick={onOpen} className={`${card} group flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:ring-white/[0.1]`} style={{ animationDelay: `${index * 35}ms` }}>
      <span className="relative grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-white/[0.06] text-ink-secondary">
        <Video size={14} />
        {live && <span aria-label="Recording" className="absolute -right-0.5 -top-0.5 size-2.5 animate-pulse rounded-full bg-danger ring-2 ring-card" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-ink">{m.title}</span>
        <span className="mt-0.5 block truncate text-[11.5px] text-ink-tertiary">{status.join(" · ")}</span>
      </span>
      <ChevronRight size={15} className="shrink-0 text-ink-tertiary transition group-hover:translate-x-0.5 group-hover:text-ink-secondary" />
    </button>
  );
}

/** One step card: a numbered badge that becomes a check once the step is done. */
function Step({ n, title, done, active, index, children }: { n: number; title: string; done: boolean; active: boolean; index: number; children: ReactNode }) {
  return (
    <section className={`${card} space-y-3 p-4`} style={{ animationDelay: `${index * 50}ms` }}>
      <div className="flex items-center gap-2.5">
        <span className={`grid size-6 shrink-0 place-items-center rounded-full text-[11.5px] font-semibold ${done ? "bg-[#3ecf8e]/15 text-[#3ecf8e]" : active ? "bg-accent/15 text-accent" : "bg-white/[0.06] text-ink-tertiary"}`}>
          {done ? <Check size={13} strokeWidth={2.6} /> : n}
        </span>
        <h3 className="min-w-0 flex-1 text-[14px] font-medium text-ink">{title}</h3>
      </div>
      <div className="space-y-3 sm:pl-[34px]">{children}</div>
    </section>
  );
}

function StatusPill({ tone, children }: { tone: "ok" | "busy" | "error" | "idle"; children: ReactNode }) {
  const dot = { ok: "bg-[#3ecf8e]", busy: "bg-accent animate-pulse", error: "bg-danger", idle: "bg-white/25" }[tone];
  return (
    <span role={tone === "error" ? "alert" : "status"} className={`inline-flex min-w-0 max-w-full items-center gap-2 rounded-full bg-white/[0.04] px-2.5 py-1 text-[11.5px] ring-1 ring-white/[0.06] ${tone === "error" ? "text-danger" : "text-ink-secondary"}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

function MeetingDetails({ meeting: m, onDelete }: { meeting: Meeting; onDelete: () => void }) {
  const api = window.desktop!.meetings!;
  const s = useApp((s) => s), capture = useMeetingCapture();
  const [botId, setBotId] = useState(s.bots.find((b) => b.chief)?.id ?? s.bots[0]?.id ?? "");
  const speech = s.connections.filter((c) => c.enabled && c.hasKey && ["openrouter", "groq", "openai"].includes(c.kind));
  const [provider, setProvider] = useState(LOCAL_SPEECH_ID);
  const [language, setLanguage] = useState(m.transcript.language ?? "en");
  const [local, setLocal] = useState<LocalSpeechStatus>();
  useEffect(() => {
    let live = true;
    const refresh = () => { void api.localSpeechStatus().then((value) => { if (live) setLocal(value); }).catch(() => { if (live) setLocal({ phase: "error", message: "Couldn't check local speech. Restart Clowder and retry." }); }); };
    refresh(); const off = api.onChanged(refresh);
    return () => { live = false; off(); };
  }, [api]);
  const [computer, setComputer] = useState(window.desktop?.platform === "win32"), [microphone, setMicrophone] = useState(true);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const original = m.transcript.source === "text" ? m.transcript.segments.map((x) => x.text).join("\n\n") : transcriptText(m.transcript.segments);
  const [text, setText] = useState(original);
  useEffect(() => { setText(original); }, [original, m.id]);
  const runBusy = !!(m.summaryRun && s.running[m.summaryRun.threadId]);
  const dirty = text !== original, recording = capture.id === m.id && capture.phase !== "idle";
  const summary = m.summary?.revision === m.transcript.revision ? m.summary.value : undefined;
  useEffect(() => { if (m.summaryRun && !runBusy && !m.summaryError) void reconcileMeetingSummary(m).catch(() => undefined); }, [m, runBusy]);
  const act = async (fn: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(""); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "The operation failed."); } finally { setBusy(false); } };

  const hasAudio = !!m.audio?.clips.length, hasTranscript = !!m.transcript.segments.length;
  const isWindows = window.desktop?.platform === "win32";
  const agentReady = teachingReady(s.bots.find((b) => b.id === botId), s);
  const canTranscribe = !(busy || recording || !hasAudio || (provider === LOCAL_SPEECH_ID ? local?.phase !== "ready" : !speech.some((c) => c.id === provider)) || runBusy || dirty);
  const savedCount = m.audio?.clips.filter((c) => c.text !== undefined && c.provider === provider && c.language === language).length ?? 0;

  return <div className="space-y-3">
    <p className={`${hint} px-1`}>Created {when(m.createdAt)}{hasAudio ? ` · ${clockTime(m.audio!.durationMs)} of audio` : ""}</p>

    <Step n={1} index={0} title="Record audio" done={hasAudio && !recording} active={!hasAudio || recording}>
      {recording ? (
        <div className="flex flex-wrap items-center gap-3 rounded-[10px] bg-sunken px-3 py-2.5 ring-1 ring-white/[0.06]">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-danger" aria-hidden />
          <span role="status" className="text-[12.5px] text-ink">{capture.phase === "recording" ? "Recording" : capture.phase === "starting" ? "Starting…" : "Saving audio…"}</span>
          <span className="font-mono text-[12.5px] text-ink-secondary">{clockTime(capture.elapsedMs)}</span>
          <span aria-hidden className="h-1.5 w-24 overflow-hidden rounded-full bg-white/10"><span className="block h-full rounded-full bg-accent transition-[width] duration-150" style={{ width: `${capture.level * 100}%` }} /></span>
          <span className="flex-1" />
          <button type="button" className={button} disabled={capture.phase !== "recording"} onClick={() => void stopMeetingCapture()}><Square size={11} /> Stop & save</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          {!hasAudio && <>
          <label className="flex items-center gap-2.5 text-[12.5px] text-ink-secondary">
            <Switch label="Record computer audio" checked={computer} disabled={capture.phase !== "idle" || !isWindows} onChange={setComputer} />
            Computer audio{!isWindows && <span className="text-ink-tertiary"> (Windows only)</span>}
          </label>
          <label className="flex items-center gap-2.5 text-[12.5px] text-ink-secondary">
            <Switch label="Record microphone" checked={microphone} disabled={capture.phase !== "idle"} onChange={setMicrophone} />
            Microphone
          </label>
          <span className="flex-1" />
          </>}
          {hasAudio
            ? <StatusPill tone="ok">{clockTime(m.audio!.durationMs)} saved · {m.audio!.clips.length} segment{m.audio!.clips.length === 1 ? "" : "s"}</StatusPill>
            : <button type="button" className={primary} disabled={busy || capture.phase !== "idle" || !!m.transcribing || (!computer && !microphone)} onClick={() => void act(() => startMeetingCapture(m.id, computer, microphone))}><Mic size={13} /> Start recording</button>}
        </div>
      )}
      {recording && capture.phase === "recording" && capture.elapsedMs > 10_000 && capture.level < 0.001 && <p className={hint}>No sound detected right now. Check the input while someone is speaking.</p>}
      {m.audio?.phase === "interrupted" && <p role="status" className="text-[12px] text-danger">Recording was interrupted. Saved segments are kept; the last unsaved minute may be missing.</p>}
      {capture.error && !recording && <p role="alert" className="text-[12px] text-danger">{capture.error}</p>}
      {!hasAudio && !recording && <p className={hint}>Records computer sound and your microphone, up to two hours, in one-minute segments. No video. Let participants know you're recording. Keep Clowder open; the meeting doesn't need to stay on screen.</p>}
    </Step>

    <Step n={2} index={1} title="Transcript" done={hasTranscript && !m.transcribing} active={hasAudio && !hasTranscript}>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Transcription provider" value={provider} onChange={(e) => setProvider(e.target.value)} disabled={m.transcribing}>
          <option value={LOCAL_SPEECH_ID}>faster-whisper · On this computer</option>
          {speech.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.kind === "openrouter" ? "Fish Audio" : "Whisper"}</option>)}
        </Select>
        <Select aria-label="Speech language" value={language} onChange={(e) => setLanguage(e.target.value)} disabled={m.transcribing}>
          <option value="en">English</option>
          <option value="">Auto-detect language</option>
        </Select>
        <span className="flex-1" />
        {m.transcribing
          ? <button type="button" className={button} onClick={() => void api.cancelTranscription(m.id)}>Stop transcription</button>
          : <button type="button" className={hasTranscript ? button : primary} disabled={!canTranscribe} onClick={() => void act(() => api.transcribe(m.id, provider, language))}>{hasTranscript ? "Transcribe again" : "Transcribe audio"}</button>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {m.transcribing
          ? <StatusPill tone="busy">Transcribing · {savedCount}/{m.audio?.clips.length ?? 0} segments done</StatusPill>
          : provider === LOCAL_SPEECH_ID && <StatusPill tone={local?.phase === "ready" ? "ok" : local?.phase === "error" ? "error" : local?.phase === "installing" ? "busy" : "idle"}>{local?.message ?? "Checking local speech…"}</StatusPill>}
        {provider === LOCAL_SPEECH_ID && local && local.phase !== "ready" && !m.transcribing && <button type="button" className={button} disabled={busy && local.phase !== "installing"} onClick={() => local.phase === "installing" ? void api.cancelLocalSpeechSetup() : void act(async () => { setLocal({ phase: "installing", message: "Starting local speech setup…" }); setLocal(await api.setupLocalSpeech()); })}>{local.phase === "installing" ? "Cancel setup" : local.phase === "error" ? "Retry setup" : "Set up faster-whisper"}</button>}
        {!speech.length && <button type="button" className="text-[12px] text-accent hover:underline" onClick={() => openSheet("providers")}>Use a cloud provider instead</button>}
      </div>
      {m.transcriptionError && <p role="alert" className="text-[12px] text-danger">{m.transcriptionError}</p>}

      <textarea aria-label="Meeting transcript" rows={8} value={text} maxLength={MAX_TRANSCRIPT} disabled={recording || m.transcribing || runBusy} onChange={(e) => setText(e.target.value)} placeholder="Transcribe your recording, or paste a transcript here." className={`${field} resize-y`} />
      {dirty
        ? <div className="flex flex-wrap items-center gap-2"><button type="button" className={primary} disabled={busy || recording || m.transcribing || runBusy} onClick={() => void act(() => api.setTranscript(m.id, text))}>Save transcript</button><button type="button" className={ghost} onClick={() => setText(original)}>Discard</button><span role="status" className={hint}>Save your edits before summarizing.</span></div>
        : <p className={hint}>{provider === LOCAL_SPEECH_ID ? "Runs on this computer: no credits, no uploads." : "Sends the saved audio to this provider and may use its credits."} Timestamps per segment; add speaker names by editing. Transcribing again replaces your edits.</p>}
    </Step>

    <Step n={3} index={2} title="Summary & action items" done={!!summary} active={hasTranscript && !summary}>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Summary agent" value={botId} disabled={runBusy} onChange={(e) => setBotId(e.target.value)}>
          {s.bots.filter((b) => !b.hidden).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
        <span className="flex-1" />
        {runBusy && <button type="button" className={button} onClick={() => stopThread(m.summaryRun!.threadId)}>Stop</button>}
        <button type="button" className={summary ? button : primary} disabled={busy || runBusy || recording || m.transcribing || dirty || !hasTranscript || !agentReady} onClick={() => void act(() => summarizeMeeting(m.id, botId))}>{runBusy ? "Summarizing…" : summary ? "Regenerate" : "Generate summary"}</button>
      </div>
      <p className={hint}>{agentReady ? "Uses the saved transcript and this agent's AI provider, with tools off. Action items are never carried out automatically." : "Choose an agent with a connected AI provider to generate a summary."}</p>
      {m.summaryError && <p role="alert" className="text-[12px] text-danger">{m.summaryError}</p>}
      {m.summary && !summary && <p role="status" className="text-[12px] text-ink-secondary">The transcript changed. Generate a fresh summary.</p>}
      {summary && <div className="space-y-4 rounded-[10px] bg-sunken p-4 ring-1 ring-white/[0.06]">
        <p className="whitespace-pre-wrap text-[13px] leading-6 text-ink">{summary.overview}</p>
        <SummaryList title="Decisions" items={summary.decisions} />
        <div className="space-y-2">
          <h4 className="text-[13px] font-medium text-ink">Action items</h4>
          {!summary.actions.length && <p className={hint}>None explicitly recorded.</p>}
          {summary.actions.map((a, index) => {
            const task = s.tasks.find((t) => t.meetingSource?.meetingId === m.id && t.meetingSource.replyId === m.summary!.replyId && t.meetingSource.actionIndex === index);
            return <div key={index} className="space-y-1.5 rounded-[10px] bg-white/[0.02] p-3 ring-1 ring-white/[0.05]">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1"><p className="text-[13px] text-ink">{a.title}</p><p className={hint}>{a.owner ? `Owner: ${a.owner}` : "Owner not specified"}{a.due ? ` · Due: ${a.due}` : ""}</p></div>
                <button type="button" disabled={!!task} className={`${button} shrink-0`} onClick={() => { try { meetingActionTask(m, index); toast("Added to your Tasks for review"); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't add task."); } }}>{task ? <><Check size={12} /> {task.key}</> : <><Plus size={12} /> Add to Tasks</>}</button>
              </div>
              <blockquote className="border-l-2 border-accent/30 pl-3 text-[12px] leading-5 text-ink-secondary">{a.evidence}</blockquote>
            </div>;
          })}
        </div>
        <SummaryList title="Open questions" items={summary.questions} />
      </div>}
      {m.summaryRun && <button type="button" className="text-[12px] text-accent hover:underline" onClick={() => { closeSheet(); selectThread(m.summaryRun!.threadId); }}>Open summary conversation</button>}
    </Step>

    {error && <p role="alert" className="px-1 text-[12px] text-danger">{error}</p>}
    <footer className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1">
      <button type="button" className={button} disabled={!hasTranscript || dirty} onClick={() => { const blob = new Blob([meetingNotes(m)], { type: "text/markdown;charset=utf-8" }); const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = `${m.title.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80)}.md`; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 30_000); }}><Download size={13} /> Export notes</button>
      <button type="button" disabled={busy || recording || m.transcribing || runBusy} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-danger transition hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent" onClick={async () => { if (await confirmDialog({ title: `Delete "${m.title}"?`, body: "Its recording, transcript and summary are erased from this computer. The summary conversation and any Tasks you added stay.", confirmLabel: "Delete meeting", danger: true })) void act(async () => { await api.remove(m.id); onDelete(); }); }}><Trash2 size={13} /> Delete meeting</button>
    </footer>
  </div>;
}
function SummaryList({ title, items }: { title: string; items: string[] }) { return <div className="space-y-1"><h4 className="text-[13px] font-medium text-ink">{title}</h4>{items.length ? <ul className="list-disc space-y-1 pl-5 text-[12px] leading-5 text-ink-secondary">{items.map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className={hint}>None explicitly recorded.</p>}</div>; }

export function recoverMeetingCapture() { return window.desktop?.meetings?.recover(captureStatus().id).catch(() => undefined); }
