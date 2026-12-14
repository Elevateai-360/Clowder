import { useState } from "react";
import { Check, ExternalLink, Mic, Plus, RotateCw, TriangleAlert } from "lucide-react";
import { toast } from "../../state/actions";
import { useApp } from "../../state/store";
import type { Meeting, MeetingSummary } from "../../lib/meetings";
import { startMeetingCapture, useMeetingCapture } from "../../lib/meetingCapture";
import { meetingActionTask, summarizeMeeting } from "../../state/meetings";
import { teachingReady } from "../../lib/teaching";
import { Switch } from "../Sheet";
import { SpeakerText } from "./SpeakerText";
import { button, card, hint, primary, Select } from "./ui";

interface Props {
  meeting: Meeting; botId: string; setBotId: (id: string) => void;
  busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void>;
  onPaste: () => void; onTranscript: () => void; onOpenLink: () => void;
}

export function SummaryTab({ meeting: m, botId, setBotId, busy, act, onPaste, onTranscript, onOpenLink }: Props) {
  const s = useApp((s) => s), capture = useMeetingCapture();
  const recording = capture.id === m.id && capture.phase !== "idle";
  const runBusy = !!(m.summaryRun && s.running[m.summaryRun.threadId]);
  const hasAudio = !!m.audio?.clips.length, hasTranscript = !!m.transcript.segments.length;
  const stale = !!m.summary && m.summary.revision !== m.transcript.revision;
  const agentReady = teachingReady(s.bots.find((b) => b.id === botId), s);
  const canSummarize = !busy && !runBusy && !recording && !m.transcribing && hasTranscript && agentReady;

  if (!hasAudio && !hasTranscript && !recording) return <Setup meeting={m} busy={busy} act={act} onPaste={onPaste} onOpenLink={onOpenLink} />;
  if (!hasTranscript) return <section className={`${card} space-y-3 p-5`}>
    <h2 className="text-[14px] font-medium text-ink">{recording ? "Recording in progress" : "Ready to transcribe"}</h2>
    <p className={hint}>{recording ? "The summary appears here once the recording is transcribed. You can take notes in the Notes tab meanwhile." : "Turn the recording into a transcript first; the summary is written from it."}</p>
    {!recording && <button type="button" className={primary} onClick={onTranscript}>Go to transcript</button>}
  </section>;

  const generator = <div className="flex flex-wrap items-center gap-2">
    <Select aria-label="Summary agent" value={botId} disabled={runBusy} onChange={(e) => setBotId(e.target.value)}>
      {s.bots.filter((b) => !b.hidden).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </Select>
    <button type="button" className={m.summary && !stale ? button : primary} disabled={!canSummarize} onClick={() => void act(() => summarizeMeeting(m.id, botId))}>
      {runBusy ? "Writing summary…" : m.summary ? <><RotateCw size={12} /> Regenerate</> : "Generate summary"}
    </button>
  </div>;

  if (!m.summary) return <section className={`${card} space-y-3 p-5`}>
    <h2 className="text-[14px] font-medium text-ink">Summary</h2>
    {generator}
    <p className={hint}>{agentReady ? "Uses the saved transcript, your notes and this agent's AI provider, with tools off. Action items are never carried out automatically." : "Choose an agent with a connected AI provider to generate a summary."}</p>
  </section>;

  return <article className="animate-rise-in space-y-6 px-1 pb-2">
    {stale && <div role="status" className="flex flex-wrap items-center gap-3 rounded-[12px] bg-white/[0.03] px-4 py-3 ring-1 ring-white/[0.07]">
      <TriangleAlert size={14} className="shrink-0 text-ink-secondary" />
      <span className="min-w-0 flex-1 text-[12.5px] text-ink-secondary">The transcript changed after this summary.</span>
      {generator}
    </div>}
    <SummaryBody meeting={m} value={m.summary.value} stale={stale} onError={(e) => toast(e)} />
    {!stale && <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-4">{generator}</div>}
  </article>;
}

function SummaryBody({ meeting: m, value, stale, onError }: { meeting: Meeting; value: MeetingSummary; stale: boolean; onError: (e: string) => void }) {
  const tasks = useApp((s) => s.tasks), sp = m.speakers;
  const list = (title: string, items: string[]) => items.length ? <section className="space-y-2">
    <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
    <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-6 text-ink-secondary marker:text-ink-tertiary">{items.map((t, i) => <li key={i}><SpeakerText text={t} speakers={sp} /></li>)}</ul>
  </section> : null;
  return <>
    <p className="text-[14px] leading-7 text-ink"><SpeakerText text={value.overview} speakers={sp} /></p>
    {(value.sections ?? []).map((x, i) => <div key={i}>{list(x.heading, x.bullets)}</div>)}
    {list("Decisions", value.decisions)}
    {value.actions.length > 0 && <section className="space-y-2">
      <h3 className="text-[13.5px] font-semibold text-ink">Action items</h3>
      {value.actions.map((a, index) => {
        const task = tasks.find((t) => t.meetingSource?.meetingId === m.id && t.meetingSource.replyId === m.summary!.replyId && t.meetingSource.actionIndex === index);
        return <div key={index} className="flex items-start gap-3 rounded-[12px] bg-white/[0.02] px-3.5 py-3 ring-1 ring-white/[0.05]">
          <span aria-hidden className={`mt-[3px] grid size-4 shrink-0 place-items-center rounded-[5px] ring-1 ${task ? "bg-accent/15 text-accent ring-accent/40" : "ring-white/20"}`}>{task && <Check size={11} strokeWidth={2.6} />}</span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-[13px] leading-5 text-ink"><SpeakerText text={a.title} speakers={sp} /></p>
            <p className={hint}>
              {a.owner ? <SpeakerText text={a.owner} speakers={sp} /> : "No owner stated"}{a.due ? ` · ${a.due}` : ""}
              {a.verified === false && <span className="ml-2 rounded-full bg-white/[0.05] px-1.5 py-px text-[10.5px] text-ink-tertiary ring-1 ring-white/[0.08]" title="The quoted evidence wasn't found word for word in the transcript.">quote not found</span>}
            </p>
            {a.evidence && <blockquote className="border-l-2 border-accent/30 pl-2.5 text-[12px] leading-5 text-ink-tertiary">“{a.evidence}”</blockquote>}
          </div>
          <button type="button" disabled={!!task || stale} title={stale ? "Regenerate to add tasks" : undefined} className={`${button} shrink-0`} onClick={() => { try { meetingActionTask(m, index); toast("Added to your Tasks for review"); } catch (e) { onError(e instanceof Error ? e.message : "Couldn't add task."); } }}>
            {task ? <><Check size={12} /> In Tasks</> : <><Plus size={12} /> Add to Tasks</>}
          </button>
        </div>;
      })}
      {stale && <p className={hint}>Regenerate to add tasks.</p>}
    </section>}
    {list("Open questions", value.questions)}
  </>;
}

function Setup({ meeting: m, busy, act, onPaste, onOpenLink }: { meeting: Meeting; busy: boolean; act: Props["act"]; onPaste: () => void; onOpenLink: () => void }) {
  const capture = useMeetingCapture(), isWindows = window.desktop?.platform === "win32";
  const [computer, setComputer] = useState(isWindows), [microphone, setMicrophone] = useState(true);
  return <section className={`${card} space-y-4 p-5`}>
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="min-w-0 flex-1 text-[14px] font-medium text-ink">Record this meeting</h2>
      {m.url && <button type="button" className={button} onClick={onOpenLink}><ExternalLink size={13} /> Open meeting</button>}
    </div>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <label className="flex items-center gap-2.5 text-[12.5px] text-ink-secondary">
        <Switch label="Record computer audio" checked={computer} disabled={capture.phase !== "idle" || !isWindows} onChange={setComputer} />
        Computer audio <span className="text-ink-tertiary">(Others){!isWindows && " · Windows only"}</span>
      </label>
      <label className="flex items-center gap-2.5 text-[12.5px] text-ink-secondary">
        <Switch label="Record microphone" checked={microphone} disabled={capture.phase !== "idle"} onChange={setMicrophone} />
        Microphone <span className="text-ink-tertiary">(You)</span>
      </label>
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={primary} disabled={busy || capture.phase !== "idle" || !!m.transcribing || (!computer && !microphone)} onClick={() => void act(() => startMeetingCapture(m.id, computer, microphone))}><Mic size={13} /> Start recording</button>
      <button type="button" className="text-[12.5px] text-accent hover:underline" onClick={onPaste}>or paste a transcript</button>
    </div>
    <p className={hint}>Records your microphone and the computer's sound as separate tracks, so the transcript knows who spoke. Up to two hours, no video. Let participants know you're recording. Keep Clowder open; the meeting doesn't need to stay on screen.</p>
  </section>;
}
