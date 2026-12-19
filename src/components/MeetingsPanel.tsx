import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, Plus, Square, Video } from "lucide-react";
import { closeSheet, openSheet } from "../state/actions";
import { clockTime, formatDuration, type Meeting } from "../lib/meetings";
import { captureStatus, stopMeetingCapture, useMeetingCapture } from "../lib/meetingCapture";
import { MeetingDocument } from "./meetings/MeetingDocument";
import { SpeakerText } from "./meetings/SpeakerText";
import { card, field, ghost, hint, primary, when } from "./meetings/ui";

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

  if (available && meeting) return <main className="workspace-page flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
    <MeetingDocument key={meeting.id} meeting={meeting} onClose={() => setSelected(undefined)} />
  </main>;

  return <main className="workspace-page flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
    <header className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-4 sm:px-6">
      <button type="button" aria-label="Back to chat" onClick={() => closeSheet()} className="grid size-8 place-items-center rounded-[9px] text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
        <ArrowLeft size={16} />
      </button>
      <h1 className="min-w-0 flex-1 truncate text-[21px] font-semibold tracking-[-0.035em] text-ink">Meetings</h1>
      {available && rows.length > 0 && <button type="button" onClick={() => setComposing((c) => !c)} aria-expanded={composing} className="flex h-8 items-center gap-1.5 rounded-[9px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110"><Plus size={14} /> New</button>}
    </header>

    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 sm:px-6"><div className="mx-auto w-full max-w-[760px] space-y-3">
      {!available ? <p className={`${hint} px-1`}>Recording and locally saved meetings need the desktop app on your computer.</p> : <>
        <p className={`${hint} px-1 pb-1`}>Record Google Meet, Zoom or Teams calls from your usual browser or app, then transcribe and summarize them when you choose. Everything stays on this computer unless you pick a cloud provider.</p>

        {showForm && <section className={`${card} panel-feature space-y-5 p-5 sm:p-6`}>
          <h2 className="flex items-center gap-3 text-[18px] font-semibold tracking-tight text-ink"><span className="panel-icon"><Video size={19} /></span>{rows.length ? "New meeting" : "Create your first meeting"}</h2>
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
  const overview = m.summary?.value.overview.split(/\n/)[0];
  const status = [
    when(m.createdAt),
    m.audio?.clips.length ? formatDuration(m.audio.durationMs) : "No audio yet",
    m.transcribing ? "transcribing…" : !overview && m.transcript.segments.length ? "transcript ready" : null,
  ].filter(Boolean);
  return (
    <button type="button" onClick={onOpen} className={`${card} group flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:ring-white/[0.1]`} style={{ animationDelay: `${Math.min(index, 6) * 40}ms` }}>
      <span className="relative grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-white/[0.06] text-ink-secondary">
        <Video size={14} />
        {live && <span aria-label="Recording" className="absolute -right-0.5 -top-0.5 size-2.5 animate-pulse rounded-full bg-danger ring-2 ring-card" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-ink">{m.title}</span>
        <span className="mt-0.5 block truncate text-[11.5px] text-ink-tertiary">{status.join(" · ")}</span>
        {overview && <span className="mt-1 block truncate text-[12px] text-ink-secondary"><SpeakerText text={overview} speakers={m.speakers} /></span>}
      </span>
      <ChevronRight size={15} className="shrink-0 text-ink-tertiary transition group-hover:translate-x-0.5 group-hover:text-ink-secondary" />
    </button>
  );
}

export function recoverMeetingCapture() { return window.desktop?.meetings?.recover(captureStatus().id).catch(() => undefined); }
