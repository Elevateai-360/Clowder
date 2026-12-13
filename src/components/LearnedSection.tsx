import { useEffect, useState } from "react";
import { BookOpen, Lightbulb, Repeat, Share2, Trash2, Users } from "lucide-react";
import { EDIT_REFUSED_NOTE } from "./CrewAgentBits";
import { dismissRepeat, repeatToCommand, repeatToPlaybook, scanRepeats } from "../state/learning";
import { openSheet, toast } from "../state/actions";
import { setUi, useApp } from "../state/store";
import type { Bot, RepeatSuggestion, SlashCommand } from "../types";
import type { LearnedPlaybook, LearnedView } from "../desktop";
import { Switch } from "./Sheet";

type Tab = "lessons" | "playbooks" | "repeats" | "team";
const box = "rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]";
const small = "h-7 rounded-[7px] px-2.5 text-[11.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const icon = "grid size-7 place-items-center rounded-md text-ink-tertiary transition hover:bg-white/[0.08] hover:text-ink";
const NONE: RepeatSuggestion[] = [];

const when = (at?: number) => (at ? new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

/** What an agent learned from its work: lessons, playbooks, repeated requests, and the team's shared ones. */
export function LearnedSection({
  bot,
  enabled,
  onEnabled,
  onCommand,
  locked = false,
}: {
  bot: Bot;
  enabled: boolean;
  onEnabled: (v: boolean) => void;
  /** the editor's own command list, so Save doesn't drop a command made here */
  onCommand?: (c: SlashCommand) => void;
  /** the crew's rules make the shared learning switch read-only */
  locked?: boolean;
}) {
  const api = window.desktop?.learning;
  const [view, setView] = useState<LearnedView | null>(null);
  const [tab, setTab] = useState<Tab>("lessons");
  const all = useApp((s) => s.learnSuggestions) ?? NONE;
  const repeats = all.filter((r) => r.botId === bot.id && !r.dismissed);

  useEffect(() => {
    void api?.view(bot.id).then(setView).catch(() => undefined);
  }, [api, bot.id]);

  const run = (p: Promise<LearnedView> | undefined) =>
    void p?.then(setView).catch((e: unknown) => toast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't change it"));

  const tabs: { id: Tab; label: string; n: number; icon: React.ReactNode }[] = [
    { id: "lessons", label: "Lessons", n: view?.lessons.length ?? 0, icon: <Lightbulb size={12} /> },
    { id: "playbooks", label: "Playbooks", n: view?.playbooks.length ?? 0, icon: <BookOpen size={12} /> },
    { id: "repeats", label: "Repeats", n: repeats.length, icon: <Repeat size={12} /> },
    { id: "team", label: "Team", n: (view?.team.lessons.length ?? 0) + (view?.team.playbooks.length ?? 0), icon: <Users size={12} /> },
  ];

  return (
    <div className={`${box} space-y-3`}>
      <fieldset disabled={locked} className={`m-0 min-w-0 border-0 p-0 ${locked ? "opacity-60" : ""}`}>
      <label className="flex items-start justify-between gap-3">
        <span>
          <span className="block text-[12.5px] text-ink">Learn from finished work</span>
          <span className="block text-[11.5px] leading-4 text-ink-tertiary">
            After tasks, routines, checks and your corrections it writes short lessons and playbooks, and reuses them next time. Each costs one short call to the provider's smallest model.
          </span>
        </span>
        <Switch label="Learn from finished work" checked={enabled} onChange={onEnabled} />
      </label>
      </fieldset>

      <div className="flex flex-wrap gap-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] transition ${tab === t.id ? "bg-white/[0.1] text-ink" : "text-ink-secondary hover:text-ink"}`}
          >
            {t.icon} {t.label}
            {t.n > 0 && <span className="rounded-full bg-white/[0.08] px-1.5 text-[10px] tabular-nums">{t.n}</span>}
          </button>
        ))}
      </div>

      {!api && tab !== "repeats" && <p className="text-[11.5px] text-ink-tertiary">Lessons and playbooks are kept in the desktop app.</p>}

      {api && tab === "lessons" && (
        <List empty="No lessons yet. They appear after finished tasks, routines, failed checks and your corrections.">
          {[...(view?.lessons ?? [])].reverse().map((l) => (
            <li key={l.id} className="group flex items-start gap-2 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] leading-5 text-ink">{l.text}</span>
                <span className="block text-[10.5px] text-ink-tertiary">
                  {l.source} · {when(l.at)}
                  {l.uses > 0 && ` · confirmed ${l.uses + 1}×`}
                  {l.shared && " · shared with team"}
                </span>
              </span>
              <button type="button" title={l.shared ? "Stop sharing with the team" : "Share with the team"} aria-label="Share with the team" onClick={() => run(api.share(bot.id, "lesson", l.id, !l.shared))} className={`${icon} ${l.shared ? "text-accent" : ""}`}>
                <Share2 size={13} />
              </button>
              <button type="button" title="Delete" aria-label="Delete lesson" onClick={() => run(api.remove(bot.id, "lesson", l.id))} className={`${icon} hover:text-danger`}>
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </List>
      )}

      {api && tab === "playbooks" && (
        <List empty="No playbooks yet. After a multi-step job that will come up again, it saves the steps here and starts from them next time.">
          {[...(view?.playbooks ?? [])].reverse().map((p) => (
            <PlaybookRow
              key={p.id}
              p={p}
              onSave={(patch) => run(api.edit(bot.id, p.id, patch))}
              onShare={() => run(api.share(bot.id, "playbook", p.id, !p.shared))}
              onDelete={() => run(api.remove(bot.id, "playbook", p.id))}
            />
          ))}
        </List>
      )}

      {tab === "repeats" && (
        <div className="space-y-2">
          {repeats.length === 0 && <p className="text-[11.5px] text-ink-tertiary">Nothing you keep asking {bot.name} for. Checked every night; things asked 3+ times on 2+ days show up here.</p>}
          {repeats.map((r) => (
            <div key={r.id} className="rounded-[10px] bg-white/[0.03] p-2.5 ring-1 ring-white/[0.06]">
              <p className="text-[12.5px] leading-5 text-ink">“{r.sample.slice(0, 200)}”</p>
              <p className="mt-0.5 text-[10.5px] text-ink-tertiary">
                Asked {r.count} times over {r.days} days
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className={small}
                  onClick={() => {
                    setUi({ automationDraft: { botId: r.botId, name: r.sample.split(/[.?!\n]/)[0]!.slice(0, 60), prompt: r.sample } });
                    dismissRepeat(r.id);
                    openSheet("automations");
                  }}
                >
                  Make an automation
                </button>
                <button
                  type="button"
                  className={`${small} disabled:opacity-50`}
                  disabled={locked}
                  title={locked ? EDIT_REFUSED_NOTE : undefined}
                  onClick={() => {
                    const c = repeatToCommand(r.id);
                    if (c) onCommand?.(c);
                  }}
                >
                  Make a /command
                </button>
                {api && (
                  <button type="button" className={small} onClick={() => void repeatToPlaybook(r.id)}>
                    Save as playbook
                  </button>
                )}
                <button type="button" className="h-7 px-2 text-[11.5px] text-ink-tertiary hover:text-ink" onClick={() => dismissRepeat(r.id)}>
                  Dismiss
                </button>
              </div>
            </div>
          ))}
          <button
            type="button"
            className="text-[11.5px] text-ink-secondary hover:text-ink"
            onClick={() => {
              const n = scanRepeats([bot.id], { quiet: true });
              toast(n ? `Found ${n} repeated request${n === 1 ? "" : "s"}` : "No new repeats found");
            }}
          >
            Look for repeats now
          </button>
        </div>
      )}

      {api && tab === "team" && (
        <List empty="Nothing shared with the team yet. Share a lesson or playbook (the share button), or ask the Chief of Staff to.">
          {[
            ...(view?.team.playbooks ?? []).map((p) => (
              <li key={p.id} className="flex items-start gap-2 py-1.5">
                <BookOpen size={13} className="mt-1 shrink-0 text-ink-tertiary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-ink">{p.name}</span>
                  <span className="block text-[10.5px] text-ink-tertiary">
                    {p.when} · {p.source} · used {p.uses}×
                  </span>
                </span>
                <button type="button" title="Remove from team" aria-label="Remove from team" onClick={() => run(api.remove("_team", "playbook", p.id).then(() => api.view(bot.id)))} className={`${icon} hover:text-danger`}>
                  <Trash2 size={13} />
                </button>
              </li>
            )),
            ...(view?.team.lessons ?? []).map((l) => (
              <li key={l.id} className="flex items-start gap-2 py-1.5">
                <Lightbulb size={13} className="mt-1 shrink-0 text-ink-tertiary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-ink">{l.text}</span>
                  <span className="block text-[10.5px] text-ink-tertiary">{l.source}</span>
                </span>
                <button type="button" title="Remove from team" aria-label="Remove from team" onClick={() => run(api.remove("_team", "lesson", l.id).then(() => api.view(bot.id)))} className={`${icon} hover:text-danger`}>
                  <Trash2 size={13} />
                </button>
              </li>
            )),
          ]}
        </List>
      )}
      {api && <p className="text-[10.5px] text-ink-tertiary">Every change is kept in the memory history above, so you can undo it.</p>}
    </div>
  );
}

function List({ empty, children }: { empty: string; children: React.ReactNode[] }) {
  if (!children.length) return <p className="text-[11.5px] text-ink-tertiary">{empty}</p>;
  return <ul className="max-h-[280px] divide-y divide-white/[0.05] overflow-y-auto">{children}</ul>;
}

function PlaybookRow({ p, onSave, onShare, onDelete }: { p: LearnedPlaybook; onSave: (patch: { name: string; when: string; steps: string }) => void; onShare: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(p.name);
  const [whenText, setWhen] = useState(p.when);
  const [steps, setSteps] = useState(p.steps);
  const field = "w-full rounded-[8px] bg-field px-2.5 py-1.5 text-[12px] text-ink outline-none ring-1 ring-white/[0.07] focus:ring-white/20";
  return (
    <li className="py-1.5">
      <div className="flex items-start gap-2">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="min-w-0 flex-1 text-left">
          <span className="block text-[12.5px] text-ink">{p.name}</span>
          <span className="block text-[10.5px] text-ink-tertiary">
            {p.when ? `${p.when.slice(0, 90)} · ` : ""}used {p.uses}×{p.lastUsed ? `, last ${when(p.lastUsed)}` : ""}
            {p.shared && " · shared with team"}
          </span>
        </button>
        <button type="button" title={p.shared ? "Stop sharing with the team" : "Share with the team"} aria-label="Share with the team" onClick={onShare} className={`${icon} ${p.shared ? "text-accent" : ""}`}>
          <Share2 size={13} />
        </button>
        <button type="button" title="Delete" aria-label="Delete playbook" onClick={onDelete} className={`${icon} hover:text-danger`}>
          <Trash2 size={13} />
        </button>
      </div>
      {open && (
        <div className="mt-2 space-y-1.5">
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Playbook name" className={`${field} h-8`} />
          <input value={whenText} onChange={(e) => setWhen(e.target.value)} aria-label="When to use it" placeholder="When to use it" className={`${field} h-8`} />
          <textarea value={steps} onChange={(e) => setSteps(e.target.value)} rows={6} aria-label="Steps" className={`${field} font-mono leading-5`} />
          <div className="flex justify-end">
            <button type="button" className={small} disabled={name === p.name && whenText === p.when && steps === p.steps} onClick={() => onSave({ name, when: whenText, steps })}>
              Save changes
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
