import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { openSheet } from "../../state/actions";
import { useApp } from "../../state/store";
import { clockTime, MAX_TRANSCRIPT, meetingTurns, speakerName, type Meeting, type MeetingTurn } from "../../lib/meetings";
import { useMeetingCapture } from "../../lib/meetingCapture";
import { LOCAL_SPEECH_ID, type LocalSpeechStatus } from "../../lib/localSpeech";
import { button, card, field, ghost, hint, primary, Select, speakerColor, StatusPill } from "./ui";

interface Props {
  meeting: Meeting; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void>;
  provider: string; setProvider: (v: string) => void; language: string; setLanguage: (v: string) => void;
  local?: LocalSpeechStatus; pasting: boolean; setPasting: (v: boolean) => void;
}

export function TranscriptTab({ meeting: m, busy, act, provider, setProvider, language, setLanguage, local, pasting, setPasting }: Props) {
  const api = window.desktop!.meetings!;
  const s = useApp((s) => s), capture = useMeetingCapture();
  const speech = s.connections.filter((c) => c.enabled && c.hasKey && ["openrouter", "groq", "openai"].includes(c.kind));
  const recording = capture.id === m.id && capture.phase !== "idle";
  const runBusy = !!(m.summaryRun && s.running[m.summaryRun.threadId]);
  const locked = recording || !!m.transcribing || runBusy;
  const hasAudio = !!m.audio?.clips.length, hasTranscript = !!m.transcript.segments.length;
  const canTranscribe = !busy && !locked && hasAudio && (provider === LOCAL_SPEECH_ID ? local?.phase === "ready" : speech.some((c) => c.id === provider));
  const labelled = m.transcript.segments.some((x) => x.speaker);
  const [renaming, setRenaming] = useState(false), [editing, setEditing] = useState<string>();
  const turns = meetingTurns(m.transcript.segments);

  return <div className="space-y-4">
    {hasAudio && <section className={`${card} space-y-3 p-4`}>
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
        {labelled && <button type="button" className={ghost} aria-expanded={renaming} onClick={() => setRenaming((r) => !r)}><span className="inline-flex items-center gap-1.5"><Users size={13} /> Rename speakers</span></button>}
        {!m.transcribing && <button type="button" className={hasTranscript ? button : primary} disabled={!canTranscribe} onClick={() => void act(() => api.transcribe(m.id, provider, language))}>{hasTranscript ? "Transcribe again" : "Transcribe audio"}</button>}
      </div>
      {provider === LOCAL_SPEECH_ID && !m.transcribing && <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={local?.phase === "ready" ? "ok" : local?.phase === "error" ? "error" : local?.phase === "installing" ? "busy" : "idle"}>{local?.message ?? "Checking local speech…"}</StatusPill>
        {local && local.phase !== "ready" && <button type="button" className={button} disabled={busy && local.phase !== "installing"} onClick={() => local.phase === "installing" ? void api.cancelLocalSpeechSetup() : void act(() => api.setupLocalSpeech())}>{local.phase === "installing" ? "Cancel setup" : local.phase === "error" ? "Retry setup" : "Set up faster-whisper"}</button>}
        {!speech.length && <button type="button" className="text-[12px] text-accent hover:underline" onClick={() => openSheet("providers")}>Use a cloud provider instead</button>}
      </div>}
      <p className={hint}>{provider === LOCAL_SPEECH_ID ? "Runs on this computer: no credits, no uploads." : "Sends the saved audio to this provider and may use its credits."} Transcribing again replaces the transcript; the summary stays until you regenerate it.</p>
      {renaming && <RenameSpeakers meeting={m} onDone={() => setRenaming(false)} act={act} />}
    </section>}

    {(pasting || (!hasTranscript && !hasAudio)) ? <Paste meeting={m} locked={locked} busy={busy} act={act} onDone={() => setPasting(false)} />
      : !hasTranscript ? <p className={`${hint} px-1`}>{recording ? "Recording… transcribe the audio once you stop." : "No transcript yet. Transcribe the recording above."}</p>
      : <ol className="space-y-1" aria-label="Transcript">
        {turns.map((t) => <Turn key={t.ids[0]} turn={t} meeting={m} locked={locked || busy} editing={editing === t.ids[0]} onEdit={(on) => setEditing(on ? t.ids[0] : undefined)} act={act} />)}
      </ol>}
  </div>;
}

function Turn({ turn: t, meeting: m, locked, editing, onEdit, act }: { turn: MeetingTurn; meeting: Meeting; locked: boolean; editing: boolean; onEdit: (on: boolean) => void; act: Props["act"] }) {
  const [text, setText] = useState(t.text), ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing) { setText(t.text); ref.current?.focus(); } }, [editing, t.text]);
  const name = speakerName(m, t.speaker);
  const save = () => void act(async () => { if (text.trim() !== t.text.trim()) await window.desktop!.meetings!.editTurn(m.id, m.transcript.revision, t.ids, text); onEdit(false); });
  return <li className="group rounded-[10px] px-3 py-2.5 transition hover:bg-white/[0.025]">
    <div className="mb-0.5 flex items-baseline gap-2 text-[11.5px]">
      {name && <span className={`font-semibold ${speakerColor(t.speaker === "You")}`}>{name}</span>}
      <span className="font-mono text-ink-tertiary">{clockTime(t.startMs)}</span>
    </div>
    {editing ? <div className="space-y-2">
      <textarea ref={ref} aria-label="Edit this part of the transcript" rows={Math.min(10, Math.max(2, Math.ceil(text.length / 90)))} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onEdit(false); } if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); }} className={`${field} resize-y`} />
      <div className="flex items-center gap-2"><button type="button" className={primary} onClick={save}>Save</button><button type="button" className={ghost} onClick={() => onEdit(false)}>Cancel</button><span className={hint}>Empty text removes this part.</span></div>
    </div> : <button type="button" disabled={locked} onClick={() => onEdit(true)} title={locked ? undefined : "Click to edit"} className="block w-full cursor-text whitespace-pre-wrap text-left text-[13px] leading-6 text-ink-secondary transition group-hover:text-ink disabled:cursor-default">{t.text}</button>}
  </li>;
}

function RenameSpeakers({ meeting: m, onDone, act }: { meeting: Meeting; onDone: () => void; act: Props["act"] }) {
  const [you, setYou] = useState(m.speakers?.You ?? ""), [others, setOthers] = useState(m.speakers?.Others ?? "");
  return <div className="animate-pop-in grid gap-3 rounded-[10px] bg-sunken p-3 ring-1 ring-white/[0.06] sm:grid-cols-[1fr_1fr_auto] sm:items-end">
    <label className="space-y-1.5 text-[12px] text-ink-secondary"><span className={speakerColor(true)}>You</span> appear as<input className={field} value={you} maxLength={40} placeholder="You" onChange={(e) => setYou(e.target.value)} /></label>
    <label className="space-y-1.5 text-[12px] text-ink-secondary"><span className={speakerColor(false)}>Others</span> appear as<input className={field} value={others} maxLength={40} placeholder="Others" onChange={(e) => setOthers(e.target.value)} /></label>
    <button type="button" className={primary} onClick={() => void act(async () => { await window.desktop!.meetings!.update(m.id, { speakers: { You: you, Others: others } }); onDone(); })}>Save names</button>
  </div>;
}

function Paste({ meeting: m, locked, busy, act, onDone }: { meeting: Meeting; locked: boolean; busy: boolean; act: Props["act"]; onDone: () => void }) {
  const [text, setText] = useState("");
  return <section className={`${card} space-y-3 p-4`}>
    <h2 className="text-[14px] font-medium text-ink">Paste a transcript</h2>
    <textarea aria-label="Meeting transcript" autoFocus rows={10} value={text} maxLength={MAX_TRANSCRIPT} disabled={locked} onChange={(e) => setText(e.target.value)} placeholder="Paste the meeting transcript here." className={`${field} resize-y font-mono text-[12.5px]`} />
    <div className="flex items-center gap-2">
      <button type="button" className={primary} disabled={busy || locked || !text.trim()} onClick={() => void act(async () => { await window.desktop!.meetings!.setTranscript(m.id, text); onDone(); })}>Save transcript</button>
      {m.transcript.segments.length > 0 && <button type="button" className={ghost} onClick={onDone}>Cancel</button>}
      {m.transcript.segments.length > 0 && <span className={hint}>Replaces the current transcript.</span>}
    </div>
  </section>;
}
