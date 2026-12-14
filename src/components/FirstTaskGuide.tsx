import { useState } from "react";
import { ArrowRight, Check, Loader2, X } from "lucide-react";
import { firstTaskPhase, firstTaskReady } from "../lib/firstTask";
import { openSheet, selectThread, setPrefs } from "../state/actions";
import { startFirstTask } from "../state/onboarding";
import { useApp } from "../state/store";

import { Select } from "./Select";
const button = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";

/** Stays with the user's first real request through provider setup, running, and review. */
export function FirstTaskGuide() {
  const task = useApp((s) => s.prefs.firstTask);
  const bots = useApp((s) => s.bots);
  const connections = useApp((s) => s.connections);
  const apps = useApp((s) => s.apps);
  const threads = useApp((s) => s.threads);
  const running = useApp((s) => s.running);
  const answers = useApp((s) => s.answers);
  const dismissed = useApp((s) => s.dismissed);
  const ui = useApp((s) => s.ui);
  const activeBotId = useApp((s) => s.activeBotId);
  const activeThreads = useApp((s) => s.activeThreadByBot);
  const [error, setError] = useState("");
  if (!task || ui.welcome) return null;
  const bot = bots.find((b) => b.id === task.botId);
  const thread = task.threadId ? threads[task.threadId] : undefined;
  const phase = firstTaskPhase(task, thread, !!(task.threadId && running[task.threadId]), answers, dismissed, apps.filter((a) => a.connected).map((a) => a.id));
  const ready = firstTaskReady(bot, connections);
  const here = !!thread && activeBotId === thread.botId && activeThreads[thread.botId] === thread.id;
  const choices = task.choices.filter((c) => bots.some((b) => b.id === c.botId && !b.hidden));
  const selected = choices.findIndex((c) => task.botId === c.botId && task.prompt === c.prompt);
  const patch = (fields: Partial<typeof task>) => { setError(""); setPrefs({ firstTask: { ...task, ...fields } }); };
  const reset = () => patch({ threadId: undefined });
  return (
    <section aria-label="Your first task" className="mx-3 my-2 shrink-0 rounded-[14px] bg-card p-3.5 ring-1 ring-white/[0.08] sm:mx-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-ink">{phase === "draft" ? "Let's finish your first task" : "Your first task"}</h2>
          <p role="status" className="mt-1 text-[12px] leading-5 text-ink-secondary">
            {phase === "draft" ? "Choose a starter request or describe something useful. Add the details your agent needs."
              : phase === "working" ? "Your agent is working. Follow the progress in its conversation."
                : phase === "waiting" ? "Your agent needs your answer, approval, or an app connection. Continue in the conversation."
                  : phase === "review" ? "A result is ready. Review it and tell us whether it helped."
                    : phase === "missing" ? "This task's conversation was removed. You can choose a new task."
                      : "This task needs attention. Review the conversation, then continue or try another task."}
          </p>
        </div>
        <button type="button" aria-label="Dismiss first-task guide" onClick={() => setPrefs({ firstTask: null })} className="shrink-0 rounded-[7px] p-1 text-ink-tertiary hover:bg-white/[0.06] hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"><X size={14} /></button>
      </div>
      {phase === "draft" ? (
        <div className="mt-3 space-y-2.5">
          <label className="block text-[12px] text-ink-secondary">Starter request
            <Select aria-label="Starter request" value={selected < 0 ? "" : String(selected)} onChange={(e) => {
              const choice = choices[Number(e.target.value)];
              if (e.target.value !== "" && choice) patch({ botId: choice.botId, prompt: choice.prompt });
            }} className="mt-1 h-8 w-full min-w-0 rounded-[8px] bg-field px-2 text-ink ring-1 ring-white/[0.08]">
              <option value="">Your own request</option>
              {choices.map((choice, i) => <option key={i} value={i}>{choice.prompt}</option>)}
            </Select>
          </label>
          <label className="block text-[12px] text-ink-secondary">Your request
            <textarea aria-label="Your first task request" value={task.prompt} onChange={(e) => patch({ prompt: e.target.value.slice(0, 8000) })} rows={2} className="mt-1 block w-full resize-y rounded-[10px] bg-field px-3 py-2 text-[13px] leading-5 text-ink outline-none ring-1 ring-white/[0.08] focus:ring-accent/50" />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-[12px] text-ink-secondary">Agent
              <Select aria-label="First task agent" value={task.botId} onChange={(e) => patch({ botId: e.target.value })} className="h-8 max-w-48 rounded-[8px] bg-field px-2 text-ink ring-1 ring-white/[0.08]">
                {!bot && <option value={task.botId}>Choose an agent</option>}
                {bots.filter((b) => !b.hidden).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </label>
            {ready ? <button type="button" disabled={!task.prompt.trim()} onClick={() => { void startFirstTask().catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't start your task.")); }} className={`${button} bg-accent text-accent-ink hover:brightness-110`}>Start task <ArrowRight size={13} /></button>
              : <button type="button" onClick={() => openSheet(bot?.paused ? "agent" : "providers", { botId: bot?.id })} className={`${button} bg-accent text-accent-ink hover:brightness-110`}>{bot?.paused ? "Resume agent" : "Connect AI to start"}</button>}
          </div>
          {!ready && <p className="text-[11px] leading-4 text-ink-tertiary">Your request is saved while you set up an AI provider. The offline demo won't count as your first task.</p>}
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {phase === "working" && <Loader2 size={14} className="animate-spin text-accent" />}
          {thread && !here && <button type="button" onClick={() => selectThread(thread.id)} className={`${button} bg-accent/10 text-accent`}>Open task <ArrowRight size={13} /></button>}
          {phase === "review" && here && <button type="button" onClick={() => setPrefs({ firstTask: null })} className={`${button} bg-accent text-accent-ink hover:brightness-110`}><Check size={13} /> This helped</button>}
          {(phase === "attention" || phase === "missing" || phase === "review") && <button type="button" onClick={reset} className={`${button} text-ink-secondary hover:bg-white/[0.06] hover:text-ink`}>Choose another task</button>}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
    </section>
  );
}
