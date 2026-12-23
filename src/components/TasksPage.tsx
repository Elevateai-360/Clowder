import { useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { AlertTriangle, ArrowLeft, Columns3, ChevronDown, Flag, List, Loader2, Pause, Play, Plus, Sparkles, Target, Trash2, Wallet } from "lucide-react";
import { formatUsd } from "../lib/pricing";
import { BOARD_COLUMNS, STATUS_LABEL, STATUS_ORDER, STATUS_TONE, goalOf, goalTasks, openBlockers, rollup, taskCost } from "../lib/tasks";
import { agentSpend, closeSheet } from "../state/actions";
import { useApp } from "../state/store";
import { acceptProposedTask, createGoal, deleteGoal, dismissProposedTask, setBudget, setPaused, setTaskStatus, updateGoal } from "../state/tasks";
import type { Bot, Task, TaskStatus } from "../types";
import { CatAvatar } from "./CatAvatar";
import { NewTaskDialog, PlanDialog, TaskDetail } from "./TaskDialogs";

type View = "list" | "board" | "goals";

/** Tasks: owned work, its review, the plans that create it and the goals it serves. */
export function TasksPage() {
  const allTasks = useApp((s) => s.tasks);
  // proposed tasks (from an outside agent) wait in their own strip until you accept them
  const proposed = allTasks.filter((t) => t.proposed);
  const tasks = proposed.length ? allTasks.filter((t) => !t.proposed) : allTasks;
  const goals = useApp((s) => s.goals);
  const [view, setView] = useState<View>("list");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ parentId?: string; goalId?: string } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [goalFilter, setGoalFilter] = useState<string | null>(null);

  const yours = tasks.filter((t) => t.status === "in_review" && t.reviewStage === "you");
  const blocked = tasks.filter((t) => t.status === "blocked");
  const shown = goalFilter ? goalTasks(goalFilter, tasks) : tasks;
  const filterGoal = goals.find((g) => g.id === goalFilter);

  return (
    <main className="workspace-page flex min-w-0 flex-1 flex-col bg-canvas">
      <header className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-3 pt-4 sm:px-6">
        <button type="button" aria-label="Back to chat" onClick={closeSheet} className="grid size-8 place-items-center rounded-[9px] text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
          <ArrowLeft size={16} />
        </button>
        <h1 className="min-w-[90px] flex-1 truncate text-[21px] font-semibold tracking-[-0.035em] text-ink">Tasks</h1>
        <div className="view-control inline-flex rounded-[11px] bg-card p-1 ring-1 ring-white/[0.07]" role="group" aria-label="View">
          {(
            [
              ["list", <List key="l" size={13} />, "List"],
              ["board", <Columns3 key="b" size={13} />, "Board"],
              ["goals", <Target key="g" size={13} />, "Goals"],
            ] as const
          ).map(([id, icon, label]) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={`flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] transition ${view === id ? "bg-white/[0.12] text-ink" : "text-ink-secondary hover:text-ink"}`}
            >
              {icon}
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setPlanning(true)} className="flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06]">
          <Sparkles size={13} /> Plan a goal
        </button>
        <button type="button" onClick={() => setCreating({ goalId: goalFilter ?? undefined })} className="flex h-8 items-center gap-1.5 rounded-[9px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110">
          <Plus size={14} /> New task
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4 sm:px-6">
        <details className="group shrink-0 rounded-[14px] bg-rail ring-1 ring-white/[0.07]">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[13px] font-medium">
            <Wallet size={15} className="text-accent" /> Agent budgets &amp; controls
            <span className="ml-auto text-xs font-normal text-ink-secondary">{tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").length} open</span>
            <ChevronDown size={15} className="text-ink-secondary transition-transform group-open:rotate-180" />
          </summary>
          <AgentStrip />
        </details>

        {proposed.length > 0 && <ProposedStrip tasks={proposed} />}

        {(yours.length > 0 || blocked.length > 0) && view !== "goals" && (
          <div className="flex flex-wrap gap-2">
            {yours.length > 0 && (
              <button type="button" onClick={() => setOpenId(yours[0]!.id)} className="flex animate-rise-in items-center gap-2 rounded-[10px] bg-[#a855f7]/12 px-3 py-2 text-[12.5px] text-ink ring-1 ring-[#a855f7]/35 transition hover:bg-[#a855f7]/20">
                <Flag size={13} className="text-[#c084fc]" /> {yours.length} waiting for your review
              </button>
            )}
            {blocked.length > 0 && (
              <button type="button" onClick={() => setOpenId(blocked[0]!.id)} className="flex animate-rise-in items-center gap-2 rounded-[10px] bg-[#f5a524]/10 px-3 py-2 text-[12.5px] text-ink ring-1 ring-[#f5a524]/30 transition hover:bg-[#f5a524]/18">
                <AlertTriangle size={13} className="text-[#f5a524]" /> {blocked.length} blocked
              </button>
            )}
          </div>
        )}

        {filterGoal && view !== "goals" && (
          <div className="flex items-center gap-2 text-[12.5px] text-ink-secondary">
            <Target size={13} /> Showing <span className="text-ink">{filterGoal.title}</span>
            <button type="button" onClick={() => setGoalFilter(null)} className="rounded-full px-2 py-0.5 text-ink-tertiary ring-1 ring-white/[0.1] hover:text-ink">
              Show all
            </button>
          </div>
        )}

        {view === "list" && <ListView tasks={shown} onOpen={setOpenId} onNew={() => setCreating({})} onPlan={() => setPlanning(true)} />}
        {view === "board" && <BoardView tasks={shown} onOpen={setOpenId} />}
        {view === "goals" && (
          <GoalsView
            onShow={(id) => {
              setGoalFilter(id);
              setView("list");
            }}
            onNewTask={(goalId) => setCreating({ goalId })}
          />
        )}
      </div>

      {openId && <TaskDetail taskId={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} onAddSubtask={(parentId) => setCreating({ parentId })} />}
      {creating && (
        <NewTaskDialog
          defaults={creating}
          onClose={() => setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            setOpenId(id);
          }}
        />
      )}
      {planning && (
        <PlanDialog
          onClose={() => setPlanning(false)}
          onApproved={(id) => {
            setPlanning(false);
            setOpenId(id);
          }}
        />
      )}
    </main>
  );
}

/* ------------------------------------------------------------- pieces */

/** Tasks an outside agent suggested: nothing happens to them until you accept. */
function ProposedStrip({ tasks }: { tasks: Task[] }) {
  return (
    <section aria-label="Proposed tasks" className="shrink-0 space-y-1.5 rounded-[14px] bg-rail p-3 ring-1 ring-white/[0.07]">
      <p className="text-[12.5px] font-medium text-ink">
        Proposed <span className="font-normal text-ink-tertiary">· suggested from outside Clowder, waiting for you</span>
      </p>
      {tasks.map((t) => (
        <div key={t.id} className="flex animate-rise-in items-center gap-3 rounded-[11px] bg-card px-3 py-2 ring-1 ring-white/[0.05]">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] text-ink">{t.title}</span>
            <span className="block truncate text-[11.5px] text-ink-tertiary">
              From {t.proposed!.by}
              {t.description ? ` · ${t.description}` : ""}
            </span>
          </span>
          <span className="hidden w-[110px] shrink-0 text-[12px] text-ink-secondary sm:block">
            <Owner id={t.proposed?.ownerId ?? "user"} />
          </span>
          <button type="button" onClick={() => acceptProposedTask(t.id)} className="h-7 rounded-[8px] bg-accent px-2.5 text-[12px] font-medium text-accent-ink transition hover:brightness-110">
            Accept
          </button>
          <button type="button" onClick={() => dismissProposedTask(t.id)} className="h-7 rounded-[8px] px-2.5 text-[12px] text-ink-secondary ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] hover:text-ink">
            Dismiss
          </button>
        </div>
      ))}
    </section>
  );
}

export function StatusPill({ status, stage }: { status: TaskStatus; stage?: Task["reviewStage"] }) {
  const tone = STATUS_TONE[status];
  const label = status === "in_review" ? (stage === "you" ? "Needs you" : "In review") : STATUS_LABEL[status];
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
      style={{ background: `color-mix(in srgb, ${tone} 16%, transparent)`, color: `color-mix(in srgb, ${tone} 80%, var(--color-ink))` }}
    >
      <span className="size-1.5 rounded-full" style={{ background: tone }} />
      {label}
    </span>
  );
}

export function Owner({ id, size = 20 }: { id: string; size?: number }) {
  const bot = useApp((s) => s.bots.find((b) => b.id === id));
  if (id === "user" || !bot)
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="grid shrink-0 place-items-center rounded-full bg-white/[0.08] text-[8.5px] font-semibold text-ink-secondary" style={{ width: size, height: size }}>
          {id === "user" ? "You" : "?"}
        </span>
        <span className="truncate">{id === "user" ? "You" : "Missing"}</span>
      </span>
    );
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <CatAvatar bot={bot} size={size} />
      <span className="truncate">{bot.name}</span>
    </span>
  );
}

function TaskRow({ task, index, onOpen }: { task: Task; index: number; onOpen: (id: string) => void }) {
  const tasks = useApp((s) => s.tasks);
  const goals = useApp((s) => s.goals);
  const threads = useApp((s) => s.threads);
  const live = useApp((s) => !!((task.threadId && s.running[task.threadId]) || (task.reviewThreadId && s.running[task.reviewThreadId])));
  const waiting = openBlockers(task, tasks);
  const roll = rollup(task, tasks);
  const goal = goals.find((g) => g.id === goalOf(task, tasks));
  const parent = task.parentId ? tasks.find((t) => t.id === task.parentId) : undefined;
  const cost = taskCost(task, tasks, threads);
  const closed = task.status === "done" || task.status === "cancelled";

  return (
    <button
      type="button"
      onClick={() => onOpen(task.id)}
      className="flex w-full animate-rise-in items-center gap-3 rounded-[12px] bg-card px-3.5 py-2.5 text-left ring-1 ring-white/[0.05] transition hover:ring-white/[0.12]"
      style={{ animationDelay: `${Math.min(index, 12) * 25}ms` }}
    >
      <span className="w-[54px] shrink-0 font-mono text-[11px] text-ink-tertiary">{task.key}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={`truncate text-[13.5px] ${closed ? "text-ink-secondary line-through decoration-white/20" : "text-ink"}`}>{task.title}</span>
          {live && <Loader2 size={12} className="shrink-0 animate-spin text-accent" />}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-tertiary">
          {parent && <span>↳ {parent.key}</span>}
          {waiting.length > 0 && !closed && <span className="text-[#f5a524]">Waiting on {waiting.map((w) => w.key).join(", ")}</span>}
          {task.status === "blocked" && task.blocker && <span className="max-w-[340px] truncate text-[#f5a524]">{task.blocker}</span>}
          {roll.total > 0 && (
            <span className="flex items-center gap-1">
              <span className="h-1 w-10 overflow-hidden rounded-full bg-white/[0.08]">
                <span className="block h-full rounded-full bg-[#3ecf8e] transition-[width]" style={{ width: `${(roll.done / roll.total) * 100}%` }} />
              </span>
              {roll.done}/{roll.total}
            </span>
          )}
          {goal ? (
            <span className="flex items-center gap-1">
              <Target size={10.5} /> {goal.title}
            </span>
          ) : (
            !task.parentId && !closed && <span className="opacity-70">No goal</span>
          )}
          {cost > 0 && <span>{formatUsd(cost)}</span>}
        </span>
      </span>
      <span className="hidden w-[120px] shrink-0 text-[12px] text-ink-secondary sm:block">
        <Owner id={task.ownerId} />
      </span>
      <StatusPill status={task.status} stage={task.reviewStage} />
    </button>
  );
}

function ListView({ tasks, onOpen, onNew, onPlan }: { tasks: Task[]; onOpen: (id: string) => void; onNew: () => void; onPlan: () => void }) {
  const [showClosed, setShowClosed] = useState(false);
  const groups = STATUS_ORDER.filter((s) => showClosed || (s !== "done" && s !== "cancelled"))
    .map((status) => ({ status, items: tasks.filter((t) => t.status === status).sort((a, b) => b.updatedAt - a.updatedAt) }))
    .filter((g) => g.items.length);
  const closed = tasks.filter((t) => t.status === "done" || t.status === "cancelled").length;

  if (!tasks.length) {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-[860px] overflow-y-auto panel-feature animate-rise-in flex-col items-center rounded-[20px] bg-card px-4 py-14 text-center ring-1 ring-inset ring-white/[0.08]">
        <span className="panel-icon">
          <Flag size={20} />
        </span>
        <p className="mt-3 text-[20px] font-semibold tracking-tight text-ink">No tasks yet</p>
        <p className="mt-1 max-w-[440px] text-[12.5px] leading-5 text-ink-secondary">
          Assign work to an agent, or describe a goal and let your Chief of Staff break it into tasks for the team.
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={onPlan} className="flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[13px] text-ink ring-1 ring-white/[0.12] transition hover:bg-white/[0.06]">
            <Sparkles size={14} /> Plan a goal
          </button>
          <button type="button" onClick={onNew} className="flex h-9 items-center gap-1.5 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110">
            <Plus size={14} /> New task
          </button>
        </div>
      </div>
    );
  }

  let index = 0;
  return (
    <div className="mx-auto min-h-0 w-full max-w-[860px] flex-1 space-y-4 overflow-y-auto pb-6">
      {groups.length === 0 && <p className="px-1 py-6 text-center text-[12.5px] text-ink-tertiary">Nothing open. Everything here is finished.</p>}
      {groups.map((g) => (
        <section key={g.status}>
          <p className="mb-1.5 flex items-center gap-2 px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-tertiary">
            <span className="size-1.5 rounded-full" style={{ background: STATUS_TONE[g.status] }} />
            {STATUS_LABEL[g.status]} <span className="font-normal">{g.items.length}</span>
          </p>
          <div className="space-y-1.5">
            {g.items.map((t) => (
              <TaskRow key={t.id} task={t} index={index++} onOpen={onOpen} />
            ))}
          </div>
        </section>
      ))}
      {closed > 0 && (
        <button type="button" onClick={() => setShowClosed((v) => !v)} className="px-1 text-[12px] text-ink-tertiary transition hover:text-ink">
          {showClosed ? "Hide" : "Show"} {closed} finished
        </button>
      )}
    </div>
  );
}

function BoardView({ tasks, onOpen }: { tasks: Task[]; onOpen: (id: string) => void }) {
  const [over, setOver] = useState<TaskStatus | null>(null);
  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2">
      {BOARD_COLUMNS.map((status) => {
        const items = tasks.filter((t) => t.status === status).sort((a, b) => b.updatedAt - a.updatedAt);
        return (
          <section
            key={status}
            aria-label={STATUS_LABEL[status]}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("application/x-clowder-task")) return;
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              const id = e.dataTransfer.getData("application/x-clowder-task");
              setOver(null);
              if (id) setTaskStatus(id, status);
            }}
            className={`flex min-h-0 min-w-[200px] flex-1 flex-col rounded-[14px] p-2 ring-1 transition ${over === status ? "bg-accent/[0.06] ring-accent/40" : "bg-white/[0.02] ring-white/[0.05]"}`}
          >
            <p className="mb-2 flex items-center gap-2 px-1.5 pt-0.5 text-[12px] font-medium text-ink">
              <span className="size-1.5 rounded-full" style={{ background: STATUS_TONE[status] }} />
              {STATUS_LABEL[status]} <span className="font-normal text-ink-tertiary">{items.length}</span>
            </p>
            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
              {items.map((t) => (
                <BoardCard key={t.id} task={t} onOpen={onOpen} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function BoardCard({ task, onOpen }: { task: Task; onOpen: (id: string) => void }) {
  const tasks = useApp((s) => s.tasks);
  const live = useApp((s) => !!((task.threadId && s.running[task.threadId]) || (task.reviewThreadId && s.running[task.reviewThreadId])));
  const waiting = openBlockers(task, tasks);
  const roll = rollup(task, tasks);
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("application/x-clowder-task", task.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => onOpen(task.id)}
      className="block w-full animate-pop-in cursor-grab rounded-[10px] bg-card px-3 py-2.5 text-left ring-1 ring-white/[0.06] transition hover:ring-white/[0.14] active:cursor-grabbing"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10.5px] text-ink-tertiary">{task.key}</span>
        {live && <Loader2 size={11} className="animate-spin text-accent" />}
        {task.status === "in_review" && task.reviewStage === "you" && <span className="rounded-full bg-[#a855f7]/20 px-1.5 text-[10px] text-[#d8b4fe]">Needs you</span>}
      </span>
      <span className="mt-1 line-clamp-2 block text-[13px] leading-[18px] text-ink">{task.title}</span>
      {(waiting.length > 0 || (task.status === "blocked" && task.blocker)) && (
        <span className="mt-1 line-clamp-2 block text-[11px] text-[#f5a524]">{waiting.length ? `Waiting on ${waiting.map((w) => w.key).join(", ")}` : task.blocker}</span>
      )}
      <span className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-ink-secondary">
        <Owner id={task.ownerId} size={18} />
        {roll.total > 0 && (
          <span className="shrink-0 text-ink-tertiary">
            {roll.done}/{roll.total}
          </span>
        )}
      </span>
    </button>
  );
}

function GoalsView({ onShow, onNewTask }: { onShow: (id: string) => void; onNewTask: (goalId: string) => void }) {
  const goals = useApp((s) => s.goals);
  const tasks = useApp((s) => s.tasks);
  const automations = useApp((s) => s.automations);
  const [title, setTitle] = useState("");
  const orphans = tasks.filter((t) => !goalOf(t, tasks) && t.status !== "done" && t.status !== "cancelled");

  return (
    <div className="mx-auto min-h-0 w-full max-w-[860px] flex-1 space-y-2 overflow-y-auto pb-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          createGoal(title);
          setTitle("");
        }}
        className="flex gap-2"
      >
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="A new goal, e.g. Launch the v2 website by March"
          aria-label="New goal"
          className="h-9 min-w-0 flex-1 rounded-[10px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20"
        />
        <button type="submit" disabled={!title.trim()} className="h-9 rounded-[10px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary">
          Add goal
        </button>
      </form>

      {orphans.length > 0 && (
        <p className="flex items-center gap-2 rounded-[10px] px-3 py-2 text-[12px] text-ink-secondary ring-1 ring-white/[0.06]">
          <AlertTriangle size={13} className="text-ink-tertiary" /> {orphans.length} open task{orphans.length === 1 ? " serves" : "s serve"} no goal.
        </p>
      )}

      {goals.length === 0 && <p className="px-1 py-6 text-center text-[12.5px] text-ink-tertiary">No goals yet. Goals are what tasks and automations are for; approving a plan creates one.</p>}

      {[...goals]
        .sort((a, b) => (a.status === b.status ? b.createdAt - a.createdAt : a.status === "active" ? -1 : 1))
        .map((g, i) => {
          const list = goalTasks(g.id, tasks).filter((t) => t.status !== "cancelled");
          const done = list.filter((t) => t.status === "done").length;
          const blockedCount = list.filter((t) => t.status === "blocked").length;
          const routines = automations.filter((a) => a.goalId === g.id).length;
          const pct = list.length ? Math.round((done / list.length) * 100) : 0;
          return (
            <div key={g.id} className="group animate-rise-in rounded-[14px] bg-card px-4 py-3 ring-1 ring-white/[0.05]" style={{ animationDelay: `${i * 30}ms` }}>
              <div className="flex items-center gap-2">
                <Target size={14} className={g.status === "done" ? "text-[#3ecf8e]" : "text-accent"} />
                <button type="button" onClick={() => onShow(g.id)} className={`min-w-0 flex-1 truncate text-left text-[14px] font-medium transition hover:text-accent ${g.status === "done" ? "text-ink-secondary" : "text-ink"}`}>
                  {g.title}
                </button>
                <button type="button" onClick={() => onNewTask(g.id)} className="rounded-md px-2 py-1 text-[11.5px] text-ink-tertiary opacity-0 transition hover:bg-white/[0.06] hover:text-ink focus-visible:opacity-100 group-hover:opacity-100">
                  + Task
                </button>
                <button
                  type="button"
                  onClick={() => updateGoal(g.id, { status: g.status === "done" ? "active" : "done" })}
                  className="rounded-md px-2 py-1 text-[11.5px] text-ink-tertiary opacity-0 transition hover:bg-white/[0.06] hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
                >
                  {g.status === "done" ? "Reopen" : "Mark achieved"}
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${g.title}`}
                  onClick={async () => {
                    if (await confirmDialog({ title: `Delete the goal "${g.title}"?`, body: "Its tasks stay, without a goal.", confirmLabel: "Delete goal", danger: true })) deleteGoal(g.id);
                  }}
                  className="grid size-6 place-items-center rounded-md text-ink-tertiary opacity-0 transition hover:bg-danger/15 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                  <span className="block h-full rounded-full bg-[#3ecf8e] transition-[width] duration-500" style={{ width: `${pct}%` }} />
                </span>
                <span className="text-[11.5px] text-ink-secondary">{list.length ? `${done}/${list.length} tasks` : "No tasks yet"}</span>
              </div>
              <p className="mt-1.5 text-[11.5px] text-ink-tertiary">
                {[blockedCount ? `${blockedCount} blocked` : null, routines ? `${routines} automation${routines === 1 ? "" : "s"}` : null, g.status === "done" ? "Achieved" : null]
                  .filter(Boolean)
                  .join(" · ") || "On track"}
              </p>
            </div>
          );
        })}
    </div>
  );
}

/* --------------------------------------------- agents: spend and pause */

function AgentStrip() {
  const bots = useApp((s) => s.bots);
  const tasks = useApp((s) => s.tasks);
  return (
    <div className="grid max-h-[28vh] animate-rise-in grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-2 overflow-y-auto px-3 pb-3">
      {bots
        .filter((b) => !b.hidden)
        .map((b) => (
          <AgentChip key={b.id} bot={b} open={tasks.filter((t) => t.ownerId === b.id && t.status !== "done" && t.status !== "cancelled").length} />
        ))}
    </div>
  );
}

function AgentChip({ bot, open }: { bot: Bot; open: number }) {
  const spent = useApp((s) => agentSpend(s, bot.id));
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(bot.budget ? String(bot.budget) : "");
  const over = !!bot.budget && spent >= bot.budget;
  const pct = bot.budget ? Math.min(100, (spent / bot.budget) * 100) : 0;
  const tone = over ? "#ff5f57" : pct >= 80 ? "#f5a524" : "#3ecf8e";

  const save = () => {
    const n = Number(value);
    setBudget(bot.id, Number.isFinite(n) && n > 0 ? n : undefined);
    setEditing(false);
  };

  return (
    <div className={`flex min-w-0 shrink-0 items-center gap-2 rounded-[12px] bg-card px-2.5 py-2 ring-1 transition ${bot.paused ? "opacity-60 ring-white/[0.05]" : over ? "ring-[#ff5f57]/40" : "ring-white/[0.05]"}`}>
      <CatAvatar bot={bot} size={26} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-[12.5px] text-ink">
          <span className="truncate">{bot.name}</span>
          {open > 0 && <span className="rounded-full bg-white/[0.07] px-1.5 text-[10px] text-ink-secondary">{open}</span>}
          {bot.paused && <span className="text-[10.5px] text-ink-tertiary">paused</span>}
        </p>
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
            className="mt-0.5 flex items-center gap-1"
          >
            <span className="text-[11px] text-ink-tertiary">$</span>
            <input
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))}
              onBlur={save}
              placeholder="no cap"
              aria-label={`${bot.name} monthly budget`}
              className="h-5 w-14 rounded bg-field px-1 text-[11px] text-ink outline-none ring-1 ring-white/[0.1]"
            />
            <span className="text-[10.5px] text-ink-tertiary">/mo</span>
          </form>
        ) : (
          <button type="button" onClick={() => setEditing(true)} className="mt-0.5 flex w-full items-center gap-1.5 text-left text-[11px] text-ink-tertiary transition hover:text-ink" title="Monthly budget: warns at 80%, stops at 100%">
            {bot.budget ? (
              <>
                <span className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-white/[0.08]">
                  <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: tone }} />
                </span>
                <span className="truncate" style={{ color: over ? tone : undefined }}>
                  {formatUsd(spent)} / {formatUsd(bot.budget)}
                </span>
                {over && <span className="shrink-0 text-[#ff8a84]">Raise</span>}
              </>
            ) : (
              <>
                <Wallet size={10.5} /> {spent > 0 ? `${formatUsd(spent)} this month` : "Set budget"}
              </>
            )}
          </button>
        )}
      </div>
      <button
        type="button"
        title={bot.paused ? `Resume ${bot.name}` : `Pause ${bot.name}`}
        aria-label={bot.paused ? `Resume ${bot.name}` : `Pause ${bot.name}`}
        onClick={() => setPaused(bot.id, !bot.paused)}
        className={`grid size-7 shrink-0 place-items-center rounded-md transition hover:bg-white/[0.08] ${bot.paused ? "text-accent" : "text-ink-tertiary hover:text-ink"}`}
      >
        {bot.paused ? <Play size={13} /> : <Pause size={13} />}
      </button>
    </div>
  );
}
