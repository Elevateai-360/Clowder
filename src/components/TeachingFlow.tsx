import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Loader2, Play, Sparkles, X } from "lucide-react";
import { canAcceptTeachingTest, demonstrationFrom, teachingApprovalValid, teachingReady, teachingTestPhase, teachingTestReply, validTeachingSkill } from "../lib/teaching";
import { firstTaskPhase } from "../lib/firstTask";
import { dateInput, formatWhen, joinDateTime, nextRunAfter, timeInput } from "../lib/schedule";
import { closeSheet, openSheet, selectThread } from "../state/actions";
import { acceptTeachingTest, editTeaching, finishTeachingWithoutSchedule, generateTeachingDraft, reconcileTeachingDraft, scheduleTeachingWorkflow, startTeaching, stopTeachingRun, teachingStep, testTeachingWorkflow, writeTeachingDraft } from "../state/teaching";
import { useApp } from "../state/store";
import type { Schedule, TeachingSkill } from "../types";

import { Select } from "./Select";
const field = "mt-1 block w-full min-w-0 rounded-[9px] bg-field px-3 py-2 text-[13px] leading-5 text-ink outline-none ring-1 ring-white/[0.08] focus:ring-accent/50 disabled:opacity-50";
const button = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";
const primary = `${button} bg-accent text-accent-ink hover:brightness-110`;
const quiet = `${button} text-ink-secondary hover:bg-white/[0.06] hover:text-ink`;
const label = "block text-[12px] text-ink-secondary";

/** A reviewable draft, a real test, and a separately confirmed schedule. */
export function TeachingFlow({ onClose }: { onClose: () => void }) {
  const s = useApp((s) => s);
  const w = s.teaching;
  const [error, setError] = useState("");
  useEffect(() => { reconcileTeachingDraft(); }, [w?.id, w?.phase, w?.generationThreadId, s.threads, s.running]);
  if (!w) return null;
  const bot = s.bots.find((b) => b.id === w.botId);
  const ready = teachingReady(bot, s);
  const generation = w.generationThreadId ? firstTaskPhase({ threadId: w.generationThreadId }, s.threads[w.generationThreadId], !!s.running[w.generationThreadId], s.answers, s.dismissed) : "draft";
  const testPhase = teachingTestPhase(w, s);
  const busy = !!((w.generationThreadId && s.running[w.generationThreadId]) || (w.test && s.running[w.test.threadId]));
  const step = ["teach", "review", "test", "schedule", "done"].indexOf(w.phase);
  const approved = teachingApprovalValid(w, s);
  const reply = teachingTestReply(w, s);
  const routine = s.automations.find((a) => a.id === w.automationId);
  const next = nextRunAfter(w.schedule, Date.now() - 1);
  const scheduleValid = Number.isFinite(next) && next > Date.now();
  const act = (fn: () => unknown) => {
    setError("");
    try { void Promise.resolve(fn()).catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't complete that step.")); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't complete that step."); }
  };
  const openConversation = (id: string) => { selectThread(id); closeSheet(); };
  const connect = () => openSheet(bot?.paused || !bot ? "agent" : "providers", { botId: bot?.id });
  const draftField = (fields: Partial<TeachingSkill>) => { if (w.draft) act(() => editTeaching({ draft: { ...w.draft!, ...fields } })); };

  return (
    <section aria-label="Teach a workflow" className="space-y-4 rounded-[14px] bg-card p-4 ring-1 ring-white/[0.08]">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">Teach a workflow</h2>
          <p className="mt-1 text-[12px] leading-5 text-ink-secondary">Turn an example into reusable instructions, then test them before scheduling.</p>
        </div>
        <button type="button" aria-label="Close teaching guide" onClick={onClose} className={`${quiet} shrink-0 px-1.5`}><X size={15} /></button>
      </header>
      <ol aria-label="Teaching steps" className="flex gap-2 border-b border-white/[0.06] pb-3">
        {["Teach", "Review", "Test", "Schedule"].map((text, i) => (
          <li key={text} aria-current={i === step ? "step" : undefined} className={`flex min-w-0 flex-1 flex-col gap-1 text-[11.5px] sm:flex-row sm:items-center sm:gap-2 ${i === step ? "text-ink" : "text-ink-tertiary"}`}>
            <span className={`grid size-5 shrink-0 place-items-center rounded-full ${i <= step ? "bg-accent/15 text-accent" : "bg-white/[0.06]"}`}>{i < step ? <Check size={12} /> : i + 1}</span>{text}
          </li>
        ))}
      </ol>

      {w.phase === "teach" && <div className="space-y-3">
        <label className={label}>Workflow name<input aria-label="Workflow name" maxLength={80} value={w.name} disabled={busy} onChange={(e) => act(() => editTeaching({ name: e.target.value }))} placeholder="e.g. Prepare my weekly project update" className={field} /></label>
        <label className={label}>Agent
          <Select aria-label="Teaching agent" value={w.botId} disabled={busy} onChange={(e) => act(() => editTeaching({ botId: e.target.value }))} className={field}>
            {(!bot || bot.engine) && <option value={w.botId}>Choose an agent using an AI provider</option>}
            {s.bots.filter((b) => !b.hidden && !b.engine).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </label>
        <label className={label}>Use a completed conversation (optional)
          <Select aria-label="Example conversation" value={w.sourceThreadId ?? ""} disabled={busy} onChange={(e) => {
            const thread = s.threads[e.target.value];
            act(() => editTeaching(thread ? { sourceThreadId: thread.id, demonstration: demonstrationFrom(thread), name: w.name || thread.title.slice(0, 80) } : { sourceThreadId: undefined }));
          }} className={field}>
            <option value="">Describe the steps yourself</option>
            {Object.values(s.threads).filter((t) => t.botId === w.botId && !t.teaching && firstTaskPhase({ threadId: t.id }, t, !!s.running[t.id], s.answers, s.dismissed, s.apps.filter((a) => a.connected).map((a) => a.id)) === "review")
              .sort((a, b) => b.at - a.at).slice(0, 50).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </Select>
        </label>
        <label className={label}>Walkthrough<textarea aria-label="Walkthrough" maxLength={12000} value={w.demonstration} disabled={busy} onChange={(e) => act(() => editTeaching({ demonstration: e.target.value }))} rows={5} placeholder="Describe the inputs, the steps you follow, the result you expect, and anything the agent should check or ask you to approve." className={`${field} resize-y`} /></label>
        <p className="text-[11.5px] leading-5 text-ink-tertiary">Conversation examples use recent text only. Edit the walkthrough to include any missing steps. Your draft stays saved when you close this guide.</p>
        {w.generationThreadId && <p role="status" className="text-[12px] text-ink-secondary">{busy ? "Drafting the skill…" : generation === "waiting" ? "The agent needs your input in the draft conversation." : "Review the draft conversation if the proposed skill needs attention."}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {ready ? <button type="button" disabled={busy || w.name.trim().length < 3 || w.demonstration.trim().length < 20} onClick={() => act(generateTeachingDraft)} className={primary}>{busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} {busy ? "Drafting…" : w.generationThreadId ? "Draft again" : "Draft skill"}</button>
            : <button type="button" onClick={connect} className={primary}>{bot?.paused ? "Resume agent" : "Connect AI to draft"}</button>}
          <button type="button" disabled={busy || w.name.trim().length < 3} onClick={() => act(writeTeachingDraft)} className={quiet}>Write the skill myself</button>
          {w.generationThreadId && s.threads[w.generationThreadId] && <button type="button" onClick={() => openConversation(w.generationThreadId!)} className={quiet}>Open draft conversation</button>}
          {busy && <button type="button" onClick={() => act(stopTeachingRun)} className={quiet}>Stop drafting</button>}
        </div>
      </div>}

      {w.phase === "review" && w.draft && <div className="space-y-3">
        <p className="text-[12px] leading-5 text-ink-secondary">Review and edit the proposed skill. It won't be added to your skills until you approve a test.</p>
        <label className={label}>Skill name<input aria-label="Draft skill name" maxLength={80} value={w.draft.name} onChange={(e) => draftField({ name: e.target.value })} className={field} /></label>
        <label className={label}>Description<input aria-label="Draft description" maxLength={240} value={w.draft.description} onChange={(e) => draftField({ description: e.target.value })} className={field} /></label>
        <label className={label}>Instructions<textarea aria-label="Draft instructions" maxLength={8000} value={w.draft.instructions} onChange={(e) => draftField({ instructions: e.target.value })} rows={8} className={`${field} resize-y`} /></label>
        <p className="text-[11.5px] text-ink-tertiary">Use at least 3 characters for the name and 20 for the instructions.</p>
        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" onClick={() => act(() => teachingStep("teach"))} className={quiet}><ArrowLeft size={13} /> Back</button>
          <button type="button" disabled={!validTeachingSkill(w.draft)} onClick={() => act(() => teachingStep("test"))} className={primary}>Use this draft <ArrowRight size={13} /></button>
        </div>
      </div>}

      {w.phase === "test" && <div className="space-y-3">
        <p className="text-[12px] leading-5 text-ink-secondary">Test <strong className="font-medium text-ink">{w.draft?.name}</strong> with {bot?.name ?? "your agent"}. This is a real run using the agent's normal tools and permission settings.</p>
        <label className={label}>Request for this test and future runs<textarea aria-label="Test request" maxLength={8000} disabled={busy} value={w.testPrompt} onChange={(e) => act(() => editTeaching({ testPrompt: e.target.value }))} rows={3} placeholder="Give the agent a concrete request and any inputs it needs. The same request will be used when you schedule it." className={`${field} resize-y`} /></label>
        {w.test && <div className="space-y-2 rounded-[10px] bg-sunken p-3 ring-1 ring-white/[0.06]">
          <p role="status" className="text-[12px] font-medium text-ink">{testPhase === "working" ? "Test running…" : testPhase === "waiting" ? "Answer or approve in the test conversation" : testPhase === "review" && canAcceptTeachingTest(w, s) ? "Test result ready for your review" : "This test needs attention or a new run"}</p>
          {reply?.body.kind === "text" && <p className="whitespace-pre-wrap break-words text-[12px] leading-5 text-ink-secondary">{reply.body.text.slice(0, 1400)}{reply.body.text.length > 1400 ? "…" : ""}</p>}
          {s.threads[w.test.threadId] && <button type="button" onClick={() => openConversation(w.test!.threadId)} className={`${button} bg-accent/10 text-accent`}>Open full result and steps</button>}
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          {ready ? <button type="button" disabled={busy || !w.testPrompt.trim()} onClick={() => act(testTeachingWorkflow)} className={primary}>{busy ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} {busy ? "Testing…" : w.test ? "Run another test" : "Run test"}</button>
            : <button type="button" onClick={connect} className={primary}>{bot?.paused ? "Resume agent" : "Connect AI to test"}</button>}
          {canAcceptTeachingTest(w, s) && <button type="button" onClick={() => act(acceptTeachingTest)} className={primary}><Check size={13} /> This worked — save skill</button>}
          {busy && <button type="button" onClick={() => act(stopTeachingRun)} className={quiet}>Stop test</button>}
          <button type="button" disabled={busy} onClick={() => act(() => teachingStep("review"))} className={quiet}><ArrowLeft size={13} /> Edit the skill</button>
        </div>
        <p className="text-[11.5px] leading-5 text-ink-tertiary">An offline demo, unfinished run, or unresolved approval won't count as a successful test. Changing the request, skill, or agent settings requires a new test.</p>
      </div>}

      {w.phase === "schedule" && <div className="space-y-3">
        <p className="text-[13px] font-medium text-ink"><Check size={14} className="mr-1 inline text-accent" /> Tested skill saved</p>
        <p className="text-[12px] leading-5 text-ink-secondary">Schedule the same instructions and request with {bot?.name ?? "your agent"}. Each run uses a snapshot of the version you approved. You can also keep the skill without a schedule.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>Repeats<Select aria-label="Repeat workflow" value={w.schedule.kind} onChange={(e) => act(() => editTeaching({ schedule: { ...w.schedule, kind: e.target.value as Schedule["kind"], day: new Date(w.schedule.start ?? Date.now()).getDay() } }))} className={field}><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekly">Every week</option><option value="once">Once</option></Select></label>
          <label className={label}>Start date<input aria-label="Workflow start date" type="date" value={dateInput(w.schedule.start ?? Date.now())} onChange={(e) => { if (e.target.value) { const start = joinDateTime(e.target.value, w.schedule.time); act(() => editTeaching({ schedule: { ...w.schedule, start, day: new Date(start).getDay() } })); } }} className={field} /></label>
          <label className={label}>Time<input aria-label="Workflow run time" type="time" value={w.schedule.time || timeInput(Date.now())} onChange={(e) => { if (e.target.value) act(() => editTeaching({ schedule: { ...w.schedule, time: e.target.value, start: joinDateTime(dateInput(w.schedule.start ?? Date.now()), e.target.value) } })); }} className={field} /></label>
        </div>
        <p className="text-[11.5px] leading-5 text-ink-tertiary">{scheduleValid ? `First run: ${formatWhen(next)}.` : "Choose a future run time."} Keep Clowder open, or use your configured cloud desktop.</p>
        <details className="rounded-[10px] bg-sunken p-3 text-[12px] text-ink-secondary"><summary className="cursor-pointer">Request used for each run</summary><p className="mt-2 whitespace-pre-wrap break-words leading-5">{w.testPrompt}</p></details>
        {!approved && <p role="alert" className="text-[12px] text-danger">The test or agent settings changed. Return to Test and approve a new result before scheduling.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={!approved || !scheduleValid} onClick={() => act(scheduleTeachingWorkflow)} className={primary}>Create automation <ArrowRight size={13} /></button>
          <button type="button" disabled={!approved} onClick={() => act(finishTeachingWithoutSchedule)} className={quiet}>Keep skill without a schedule</button>
          <button type="button" onClick={() => act(() => teachingStep("test"))} className={quiet}><ArrowLeft size={13} /> Back to test</button>
        </div>
      </div>}

      {w.phase === "done" && <div className="space-y-3">
        <h3 className="text-[14px] font-semibold text-ink">{routine ? "Workflow saved and scheduled" : "Tested skill saved"}</h3>
        <p className="text-[12px] leading-5 text-ink-secondary">{w.draft?.name} is in your skill list. Give it to other agents there when you want them to use it.{routine ? ` Your automation's next run is ${formatWhen(routine.nextRun)}.` : ""}</p>
        <div className="flex flex-wrap gap-2">
          {routine && <button type="button" onClick={() => openSheet("automations")} className={primary}>View automations</button>}
          <button type="button" onClick={() => act(() => startTeaching(w.botId))} className={quiet}>Teach another workflow</button>
          <button type="button" onClick={onClose} className={quiet}>Back to skills</button>
        </div>
      </div>}
      {(error || w.error) && <p role="alert" className="text-[12px] leading-5 text-danger">{error || w.error}</p>}
    </section>
  );
}
