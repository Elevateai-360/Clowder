import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Loader2, MessageSquare, Plus, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import { formatUsd } from "../lib/pricing";
import { formatAgo } from "../lib/schedule";
import { childrenOf, goalOf, openBlockers, rollup, taskCost, type PlanItem } from "../lib/tasks";
import { closeSheet, selectThread } from "../state/actions";
import { useApp } from "../state/store";
import {
  approvePlan,
  approveTask,
  cancelTask,
  commentTask,
  continueTask,
  createTask,
  deleteTask,
  draftPlan,
  reassignTask,
  reopenTask,
  requestChanges,
  updateTask,
  wakeTask,
  type PlanDraft,
} from "../state/tasks";
import type { RunOn, Task } from "../types";
import { RUN_ON_LABEL } from "../lib/devices";
import { CatAvatar } from "./CatAvatar";
import { Switch } from "./Sheet";
import { Owner, StatusPill } from "./TasksPage";

import { Select } from "./Select";
/* ---------------------------------------------------------------- shell */

function Modal({ label, width, onClose, children }: { label: string; width: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]" />
      <div role="dialog" aria-modal="true" aria-label={label} className={`relative flex max-h-[90vh] w-full ${width} animate-pop-in flex-col overflow-hidden rounded-[18px] border border-white/[0.08] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]`}>
        {children}
      </div>
    </div>
  );
}

function Head({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <header className="flex items-center gap-2 border-b border-white/[0.06] px-5 py-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      <button type="button" aria-label="Close" onClick={onClose} className="grid size-7 place-items-center rounded-md text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink">
        <X size={15} />
      </button>
    </header>
  );
}

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-center gap-2 py-1">
      <span className="text-[12px] text-ink-tertiary">{label}</span>
      <div className="min-w-0 text-[12.5px] text-ink">{children}</div>
    </div>
  );
}

function BotSelect({ value, onChange, allowNone, allowUser, label, exclude }: { value: string; onChange: (v: string) => void; allowNone?: string; allowUser?: boolean; label: string; exclude?: string }) {
  const bots = useApp((s) => s.bots);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={select}>
      {allowNone !== undefined && <option value="">{allowNone}</option>}
      {allowUser && <option value="user">You</option>}
      {bots
        .filter((b) => !b.hidden && b.id !== exclude)
        .map((b) => (
          <option key={b.id} value={b.id}>
            {b.name} — {b.role}
            {b.paused ? " (paused)" : ""}
          </option>
        ))}
    </Select>
  );
}

function GoalSelect({ value, onChange, inherited }: { value: string; onChange: (v: string) => void; inherited?: string }) {
  const goals = useApp((s) => s.goals);
  const from = inherited ? goals.find((g) => g.id === inherited) : undefined;
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Goal" className={select}>
      <option value="">{from ? `Same as its parent: ${from.title}` : "No goal"}</option>
      {goals
        .filter((g) => g.status === "active" || g.id === value)
        .map((g) => (
          <option key={g.id} value={g.id}>
            {g.title}
          </option>
        ))}
    </Select>
  );
}

function BlockerPicker({ task, value, onChange }: { task?: Task; value: string[]; onChange: (v: string[]) => void }) {
  const tasks = useApp((s) => s.tasks);
  const options = tasks.filter((t) => t.id !== task?.id && !value.includes(t.id) && t.status !== "cancelled" && t.parentId !== task?.id);
  return (
    <div className="flex flex-wrap items-center gap-1">
      {value.map((id) => {
        const t = tasks.find((x) => x.id === id);
        if (!t) return null;
        return (
          <span key={id} className={`flex items-center gap-1 rounded-full py-0.5 pl-2 pr-0.5 text-[11.5px] ${t.status === "done" ? "bg-[#3ecf8e]/12 text-ink-secondary" : "bg-[#f5a524]/12 text-ink"}`} title={t.title}>
            {t.key}
            <button type="button" aria-label={`Remove ${t.key}`} onClick={() => onChange(value.filter((x) => x !== id))} className="grid size-4 place-items-center rounded-full text-ink-tertiary hover:bg-white/[0.1] hover:text-ink">
              <X size={10} />
            </button>
          </span>
        );
      })}
      {options.length > 0 && (
        <Select
          value=""
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
          aria-label="Add a blocker"
          className="h-6 rounded-full bg-white/[0.05] px-2 text-[11.5px] text-ink-secondary outline-none"
        >
          <option value="">{value.length ? "+ another" : "+ Add"}</option>
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {t.key} {t.title}
            </option>
          ))}
        </Select>
      )}
      {!value.length && !options.length && <span className="text-ink-tertiary">Nothing</span>}
    </div>
  );
}

/* --------------------------------------------------------------- detail */

export function TaskDetail({ taskId, onClose, onOpen, onAddSubtask }: { taskId: string; onClose: () => void; onOpen: (id: string) => void; onAddSubtask: (parentId: string) => void }) {
  const task = useApp((s) => s.tasks.find((t) => t.id === taskId));
  const tasks = useApp((s) => s.tasks);
  const threads = useApp((s) => s.threads);
  const live = useApp((s) => !!task && !!((task.threadId && s.running[task.threadId]) || (task.reviewThreadId && s.running[task.reviewThreadId])));
  const bots = useApp((s) => s.bots);
  const [comment, setComment] = useState("");
  const [changes, setChanges] = useState<string | null>(null);
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");

  useEffect(() => {
    setTitle(task?.title ?? "");
    setDescription(task?.description ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  if (!task) return null;
  const owner = bots.find((b) => b.id === task.ownerId);
  const kids = childrenOf(task, tasks);
  const roll = rollup(task, tasks);
  const waiting = openBlockers(task, tasks);
  const parent = task.parentId ? tasks.find((t) => t.id === task.parentId) : undefined;
  const cost = taskCost(task, tasks, threads);
  const closed = task.status === "done" || task.status === "cancelled";
  const needsYou = task.status === "in_review" && task.reviewStage === "you";

  const openThread = (id: string) => {
    onClose();
    closeSheet();
    selectThread(id);
  };

  return (
    <Modal label={`${task.key} ${task.title}`} width="max-w-[720px]" onClose={onClose}>
      <Head onClose={onClose}>
        <span className="font-mono text-[12px] text-ink-tertiary">{task.key}</span>
        <StatusPill status={task.status} stage={task.reviewStage} />
        {live && (
          <span className="flex items-center gap-1 text-[11.5px] text-accent">
            <Loader2 size={12} className="animate-spin" /> {task.status === "in_review" ? "Reviewing" : "Working"}
          </span>
        )}
        {cost > 0 && <span className="text-[11.5px] text-ink-tertiary">{formatUsd(cost)} spent</span>}
      </Head>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== task.title && updateTask(task.id, { title: title.trim() })}
          aria-label="Title"
          className="w-full bg-transparent text-[19px] font-semibold tracking-[-0.01em] text-ink outline-none"
        />
        {parent && (
          <button type="button" onClick={() => onOpen(parent.id)} className="mt-0.5 text-[12px] text-ink-tertiary transition hover:text-ink">
            Part of {parent.key} · {parent.title}
          </button>
        )}

        {task.status === "blocked" && task.blocker && (
          <div className="mt-3 rounded-[10px] bg-[#f5a524]/10 px-3 py-2 text-[12.5px] text-ink ring-1 ring-[#f5a524]/30">
            <span className="font-medium">Blocked:</span> {task.blocker}
          </div>
        )}

        {needsYou && (
          <div className="mt-3 animate-rise-in rounded-[12px] bg-[#a855f7]/10 p-3 ring-1 ring-[#a855f7]/35">
            <p className="text-[12.5px] text-ink">Ready for your review. Check the work in its thread, then approve or ask for changes.</p>
            {changes === null ? (
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button type="button" onClick={() => approveTask(task.id)} className={primary}>
                  <Check size={14} /> Approve
                </button>
                <button type="button" onClick={() => setChanges("")} className={secondary}>
                  Request changes
                </button>
                {task.threadId && (
                  <button type="button" onClick={() => openThread(task.threadId!)} className={ghost}>
                    See the work <ArrowUpRight size={13} />
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-2.5 space-y-2">
                <textarea autoFocus value={changes} onChange={(e) => setChanges(e.target.value)} rows={3} placeholder="What should change?" className={area} />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      requestChanges(task.id, changes);
                      setChanges(null);
                    }}
                    className={primary}
                  >
                    Send back to {owner?.name ?? "owner"}
                  </button>
                  <button type="button" onClick={() => setChanges(null)} className={ghost}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <label className="mt-4 block">
          <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Definition of done</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => description !== task.description && updateTask(task.id, { description })}
            rows={3}
            placeholder="What has to be true for this to count as done?"
            className={area}
          />
        </label>

        <div className="mt-3 rounded-[12px] px-3 py-1.5 ring-1 ring-white/[0.06]">
          <Prop label="Owner">
            <BotSelect label="Owner" value={task.ownerId} allowUser onChange={(v) => reassignTask(task.id, v)} />
          </Prop>
          <Prop label="Reviewer">
            <BotSelect label="Reviewer" value={task.reviewerId ?? ""} allowNone="No agent review" exclude={task.ownerId} onChange={(v) => updateTask(task.id, { reviewerId: v || undefined })} />
          </Prop>
          <Prop label="Runs on">
            <Select value={task.runOn ?? "any"} onChange={(e) => updateTask(task.id, { runOn: e.target.value as RunOn })} aria-label="Where it runs" className={select}>
              {(["any", "pc", "cloud"] as const).map((k) => (
                <option key={k} value={k}>
                  {RUN_ON_LABEL[k]}
                </option>
              ))}
            </Select>
          </Prop>
          <Prop label="You approve">
            <Switch label="You approve before done" checked={!!task.approver} onChange={(v) => updateTask(task.id, { approver: v })} />
          </Prop>
          <Prop label="Blocked by">
            <BlockerPicker task={task} value={task.blockedBy} onChange={(v) => updateTask(task.id, { blockedBy: v })} />
          </Prop>
          <Prop label="Goal">
            <GoalSelect value={task.goalId ?? ""} inherited={parent ? goalOf(parent, tasks) : undefined} onChange={(v) => updateTask(task.id, { goalId: v || undefined })} />
          </Prop>
        </div>

        <div className="mt-4">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Subtasks</span>
            {roll.total > 0 && (
              <span className="text-[11px] text-ink-tertiary">
                {roll.done}/{roll.total} done
              </span>
            )}
            <button type="button" onClick={() => onAddSubtask(task.id)} className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink">
              <Plus size={12} /> Add
            </button>
          </div>
          {roll.total > 0 && (
            <span className="mb-2 block h-1 overflow-hidden rounded-full bg-white/[0.07]">
              <span className="block h-full rounded-full bg-[#3ecf8e] transition-[width] duration-500" style={{ width: `${(roll.done / roll.total) * 100}%` }} />
            </span>
          )}
          <div className="space-y-1">
            {kids.map((k) => (
              <button key={k.id} type="button" onClick={() => onOpen(k.id)} className="flex w-full items-center gap-2 rounded-[9px] px-2 py-1.5 text-left transition hover:bg-white/[0.04]">
                <span className="w-[50px] shrink-0 font-mono text-[10.5px] text-ink-tertiary">{k.key}</span>
                <span className={`min-w-0 flex-1 truncate text-[12.5px] ${k.status === "done" ? "text-ink-secondary line-through decoration-white/20" : "text-ink"}`}>{k.title}</span>
                <span className="w-[100px] shrink-0 text-[11.5px] text-ink-secondary">
                  <Owner id={k.ownerId} size={16} />
                </span>
                <StatusPill status={k.status} stage={k.reviewStage} />
              </button>
            ))}
            {!kids.length && <p className="px-2 text-[12px] text-ink-tertiary">None</p>}
          </div>
        </div>

        <div className="mt-5">
          <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Activity</p>
          <ol className="space-y-2 border-l border-white/[0.07] pl-3">
            {task.activity.map((e, i) => (
              <li key={`${e.at}-${i}`} className="relative text-[12.5px] leading-5">
                <span className={`absolute -left-[16.5px] top-[7px] size-2 rounded-full ring-2 ring-panel ${e.kind === "comment" ? "bg-accent" : "bg-white/25"}`} />
                <span className="text-ink-secondary">{e.by === "user" ? "You" : e.by === "system" ? "System" : (bots.find((b) => b.id === e.by)?.name ?? "An agent")}</span>{" "}
                <span className={e.kind === "comment" ? "whitespace-pre-wrap text-ink" : "text-ink-secondary"}>{e.text}</span>
                <span className="ml-1.5 text-[11px] text-ink-tertiary">{formatAgo(e.at)}</span>
              </li>
            ))}
          </ol>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!comment.trim()) return;
              commentTask(task.id, comment);
              setComment("");
            }}
            className="mt-3 flex gap-2"
          >
            <input
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={closed || task.ownerId === "user" ? "Add a note" : `Comment — wakes ${owner?.name ?? "the owner"}`}
              aria-label="Comment"
              className="h-9 min-w-0 flex-1 rounded-[10px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20"
            />
            <button type="submit" disabled={!comment.trim()} aria-label="Send comment" className="grid size-9 place-items-center rounded-[10px] bg-white/[0.07] text-ink transition hover:bg-white/[0.12] disabled:text-ink-tertiary">
              <MessageSquare size={14} />
            </button>
          </form>
        </div>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] px-5 py-3">
        <button
          type="button"
          onClick={() => {
            deleteTask(task.id);
            onClose();
          }}
          className="flex h-8 items-center gap-1.5 rounded-[9px] px-2.5 text-[12px] text-ink-tertiary transition hover:bg-danger/15 hover:text-danger"
        >
          <Trash2 size={13} /> Delete
        </button>
        {!closed && (
          <button type="button" onClick={() => cancelTask(task.id)} className={ghost}>
            Cancel task
          </button>
        )}
        <span className="flex-1" />
        {task.reviewThreadId && (
          <button type="button" onClick={() => openThread(task.reviewThreadId!)} className={ghost}>
            Review thread <ArrowUpRight size={13} />
          </button>
        )}
        {task.threadId && (
          <button type="button" onClick={() => openThread(task.threadId!)} className={ghost}>
            Work thread <ArrowUpRight size={13} />
          </button>
        )}
        {closed ? (
          <button type="button" onClick={() => reopenTask(task.id)} className={secondary}>
            <RotateCcw size={13} /> Reopen
          </button>
        ) : task.ownerId !== "user" && !live && !needsYou ? (
          task.status === "todo" ? (
            <button type="button" disabled={waiting.length > 0 || owner?.paused} onClick={() => wakeTask(task.id)} className={primary} title={waiting.length ? `Waiting on ${waiting.map((w) => w.key).join(", ")}` : undefined}>
              {waiting.length ? `Waiting on ${waiting.map((w) => w.key).join(", ")}` : owner?.paused ? `${owner.name} is paused` : "Start"}
            </button>
          ) : (
            <button type="button" onClick={() => continueTask(task.id)} className={primary}>
              {task.status === "in_review" ? "Run the review" : "Continue"}
            </button>
          )
        ) : null}
        {task.ownerId === "user" && !closed && !needsYou && (
          <button type="button" onClick={() => approveTask(task.id)} className={primary}>
            <Check size={14} /> Mark done
          </button>
        )}
      </footer>
    </Modal>
  );
}

/* ------------------------------------------------------------------ new */

export function NewTaskDialog({ defaults, onClose, onCreated }: { defaults: { parentId?: string; goalId?: string }; onClose: () => void; onCreated: (id: string) => void }) {
  const bots = useApp((s) => s.bots);
  const tasks = useApp((s) => s.tasks);
  const parent = defaults.parentId ? tasks.find((t) => t.id === defaults.parentId) : undefined;
  const firstBot = bots.find((b) => !b.hidden && !b.chief)?.id ?? bots[0]?.id ?? "user";
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [ownerId, setOwnerId] = useState(firstBot);
  const [reviewerId, setReviewerId] = useState(parent?.reviewerId ?? "");
  const [approver, setApprover] = useState(parent?.approver ?? false);
  const [blockedBy, setBlockedBy] = useState<string[]>([]);
  const [goalId, setGoalId] = useState(defaults.goalId ?? "");

  const create = (start: boolean) => {
    const t = createTask(
      { title, description, ownerId, parentId: defaults.parentId, blockedBy, goalId: parent ? undefined : goalId || undefined, reviewerId: reviewerId || undefined, approver },
      { start: start && ownerId !== "user" },
    );
    onCreated(t.id);
  };

  return (
    <Modal label="New task" width="max-w-[600px]" onClose={onClose}>
      <Head onClose={onClose}>
        <p className="text-[13px] font-medium text-ink-secondary">{parent ? `New subtask of ${parent.key}` : "New task"}</p>
      </Head>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5">
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" aria-label="Title" className="w-full bg-transparent text-[19px] font-semibold tracking-[-0.01em] text-ink outline-none placeholder:text-ink-tertiary" />
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="Definition of done — what has to be true when it's finished" aria-label="Definition of done" className={area} />
        <div className="rounded-[12px] px-3 py-1.5 ring-1 ring-white/[0.06]">
          <Prop label="Owner">
            <BotSelect label="Owner" value={ownerId} allowUser onChange={setOwnerId} />
          </Prop>
          <Prop label="Reviewer">
            <BotSelect label="Reviewer" value={reviewerId} allowNone="No agent review" exclude={ownerId} onChange={setReviewerId} />
          </Prop>
          <Prop label="You approve">
            <Switch label="You approve before done" checked={approver} onChange={setApprover} />
          </Prop>
          <Prop label="Blocked by">
            <BlockerPicker value={blockedBy} onChange={setBlockedBy} />
          </Prop>
          {!parent && (
            <Prop label="Goal">
              <GoalSelect value={goalId} onChange={setGoalId} />
            </Prop>
          )}
        </div>
        <p className="text-[11.5px] leading-5 text-ink-tertiary">
          The owner works in its own thread and ends each reply as done, still going, or blocked. With a reviewer, the work is checked before it counts; ask for changes and it goes back to the owner.
        </p>
      </div>
      <footer className="flex items-center justify-end gap-2 border-t border-white/[0.06] px-5 py-3">
        <button type="button" onClick={onClose} className={ghost}>
          Cancel
        </button>
        <button type="button" disabled={!title.trim()} onClick={() => create(false)} className={secondary}>
          Create
        </button>
        {ownerId !== "user" && (
          <button type="button" disabled={!title.trim()} onClick={() => create(true)} className={primary}>
            Create and start
          </button>
        )}
      </footer>
    </Modal>
  );
}

/* ----------------------------------------------------------------- plan */

export function PlanDialog({ onClose, onApproved }: { onClose: () => void; onApproved: (id: string) => void }) {
  const bots = useApp((s) => s.bots);
  const chief = bots.find((b) => b.chief) ?? bots[0];
  const [goal, setGoal] = useState("");
  const [plannerId, setPlannerId] = useState(chief?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [reviewerId, setReviewerId] = useState("");
  const [approver, setApprover] = useState(false);
  const planner = bots.find((b) => b.id === plannerId);

  const run = async () => {
    setBusy(true);
    try {
      setDraft(await draftPlan(goal.trim(), plannerId));
    } finally {
      setBusy(false);
    }
  };

  const setItem = (ref: string, patch: Partial<PlanItem>) => setDraft((d) => (d ? { ...d, items: d.items.map((i) => (i.ref === ref ? { ...i, ...patch } : i)) } : d));
  const addItem = () =>
    setDraft((d) => {
      if (!d) return d;
      const ref = String(Math.max(0, ...d.items.map((i) => Number(i.ref) || 0)) + 1);
      return { ...d, items: [...d.items, { ref, title: "", ownerId: bots.find((b) => !b.hidden && !b.chief)?.id ?? plannerId, description: "", blockedBy: [] }] };
    });

  return (
    <Modal label="Plan a goal" width="max-w-[720px]" onClose={onClose}>
      <Head onClose={onClose}>
        <Sparkles size={14} className="text-accent" />
        <p className="text-[13px] font-medium text-ink-secondary">Plan a goal</p>
      </Head>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
        {!draft && (
          <>
            <h2 className="text-[19px] font-semibold tracking-[-0.01em] text-ink">What's the goal?</h2>
            <textarea autoFocus value={goal} onChange={(e) => setGoal(e.target.value)} rows={3} disabled={busy} placeholder="e.g. Publish a launch post for v0.7 with screenshots and a changelog" aria-label="Goal" className={area} />
            <div className="flex items-center gap-2 text-[12.5px] text-ink-secondary">
              Planned by
              <div className="w-[220px]">
                <BotSelect label="Planner" value={plannerId} onChange={setPlannerId} />
              </div>
            </div>
            <p className="text-[11.5px] leading-5 text-ink-tertiary">
              {planner?.name ?? "The planner"} breaks the goal into tasks, picks an owner for each and orders them. Nothing starts until you approve the plan.
            </p>
          </>
        )}

        {draft && (
          <>
            <div>
              <p className="text-[11px] uppercase tracking-[0.12em] text-ink-tertiary">Goal</p>
              <p className="text-[15px] font-medium text-ink">{draft.goal}</p>
              {draft.intro && (
                <p className="mt-1 flex items-start gap-2 text-[12.5px] text-ink-secondary">
                  {planner && <CatAvatar bot={planner} size={18} />} {draft.intro}
                </p>
              )}
            </div>
            {!draft.items.length && (
              <p className="rounded-[10px] bg-[#f5a524]/10 px-3 py-2 text-[12.5px] text-ink ring-1 ring-[#f5a524]/30">
                Couldn't read a plan from the reply. Add tasks by hand below, or close this and try again.
              </p>
            )}
            <ol className="space-y-2">
              {draft.items.map((item, i) => (
                <li key={item.ref} className="animate-rise-in rounded-[12px] bg-card p-3 ring-1 ring-white/[0.05]" style={{ animationDelay: `${i * 40}ms` }}>
                  <div className="flex items-center gap-2">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white/[0.07] text-[11px] text-ink-secondary">{item.ref}</span>
                    <input value={item.title} onChange={(e) => setItem(item.ref, { title: e.target.value })} placeholder="Task" aria-label={`Task ${item.ref} title`} className="min-w-0 flex-1 bg-transparent text-[13.5px] font-medium text-ink outline-none placeholder:text-ink-tertiary" />
                    <div className="w-[150px] shrink-0">
                      <BotSelect label={`Task ${item.ref} owner`} value={item.ownerId} onChange={(v) => setItem(item.ref, { ownerId: v })} />
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove task ${item.ref}`}
                      onClick={() => setDraft((d) => (d ? { ...d, items: d.items.filter((x) => x.ref !== item.ref).map((x) => ({ ...x, blockedBy: x.blockedBy.filter((b) => b !== item.ref) })) } : d))}
                      className="grid size-7 place-items-center rounded-md text-ink-tertiary transition hover:bg-danger/15 hover:text-danger"
                    >
                      <Trash2 size={12.5} />
                    </button>
                  </div>
                  <textarea value={item.description} onChange={(e) => setItem(item.ref, { description: e.target.value })} rows={2} placeholder="Definition of done" aria-label={`Task ${item.ref} definition of done`} className={`${area} mt-2 text-[12.5px]`} />
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-tertiary">
                    After
                    {draft.items
                      .filter((x) => x.ref !== item.ref)
                      .map((x) => {
                        const on = item.blockedBy.includes(x.ref);
                        return (
                          <button
                            key={x.ref}
                            type="button"
                            aria-pressed={on}
                            onClick={() => setItem(item.ref, { blockedBy: on ? item.blockedBy.filter((b) => b !== x.ref) : [...item.blockedBy, x.ref] })}
                            className={`rounded-full px-2 py-0.5 transition ${on ? "bg-accent/20 text-ink" : "bg-white/[0.04] hover:bg-white/[0.08]"}`}
                          >
                            {x.ref}
                          </button>
                        );
                      })}
                    {item.blockedBy.length === 0 && <span>· starts right away</span>}
                  </div>
                </li>
              ))}
            </ol>
            <button type="button" onClick={addItem} className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary transition hover:text-ink">
              <Plus size={13} /> Add a task
            </button>
            <div className="rounded-[12px] px-3 py-1.5 ring-1 ring-white/[0.06]">
              <Prop label="Reviewer">
                <BotSelect label="Reviewer for every task" value={reviewerId} allowNone="No agent review" onChange={setReviewerId} />
              </Prop>
              <Prop label="You approve">
                <Switch label="You approve each task" checked={approver} onChange={setApprover} />
              </Prop>
            </div>
          </>
        )}
      </div>
      <footer className="flex items-center justify-end gap-2 border-t border-white/[0.06] px-5 py-3">
        <button type="button" onClick={onClose} className={ghost}>
          {draft ? "Discard" : "Cancel"}
        </button>
        {!draft ? (
          <button type="button" disabled={!goal.trim() || busy || !plannerId} onClick={() => void run()} className={primary}>
            {busy ? (
              <>
                <Loader2 size={14} className="animate-spin" /> {planner?.name ?? "The planner"} is planning…
              </>
            ) : (
              <>
                <Sparkles size={14} /> Draft the plan
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={!draft.items.some((i) => i.title.trim())}
            onClick={() => {
              const parent = approvePlan({ ...draft, items: draft.items.filter((i) => i.title.trim()) }, { reviewerId: reviewerId || undefined, approver, start: true });
              onApproved(parent.id);
            }}
            className={primary}
          >
            <Check size={14} /> Approve and start
          </button>
        )}
      </footer>
    </Modal>
  );
}

/* --------------------------------------------------------------- styles */

const primary =
  "flex h-8 items-center gap-1.5 rounded-[9px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary";
const secondary = "flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.12] transition hover:bg-white/[0.06] disabled:text-ink-tertiary";
const ghost = "flex h-8 items-center gap-1 rounded-[9px] px-2.5 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink";
const area = "w-full resize-y rounded-[10px] bg-field px-3 py-2 text-[13px] leading-5 text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20";
const select = "h-8 w-full rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07] focus:ring-white/20";

