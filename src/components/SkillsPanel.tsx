import { useRef, useState } from "react";
import { Pencil, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import { closeSheet, deleteSkill, toast, uid, updateBot } from "../state/actions";
import { noteSkillEdit } from "../state/crewAgents";
import { getState, setState, useApp } from "../state/store";
import type { Skill } from "../types";
import { CatAvatar } from "./CatAvatar";
import { EDIT_REFUSED_NOTE, useCrewEditCheck } from "./CrewAgentBits";
import { Sheet } from "./Sheet";
import { TeachingFlow } from "./TeachingFlow";
import { startTeaching } from "../state/teaching";

const EMOJI = ["🍔", "🧠", "📊", "✉️", "🧭", "🛠️", "🎨", "☕", "📚", "⚡"];

/** "Skill Burgers": reusable instructions you can give any agent. */
export function SkillsPanel() {
  const canEditBot = useCrewEditCheck();
  const skills = useApp((s) => s.skills);
  const bots = useApp((s) => s.bots);
  const teaching = useApp((s) => s.teaching);
  const [teachingOpen, setTeachingOpen] = useState(!!teaching && teaching.phase !== "done");
  const [editing, setEditing] = useState<Skill | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const save = (skill: Skill) => {
    const before = getState().skills;
    setState((s) => ({
      skills: s.skills.some((x) => x.id === skill.id) ? s.skills.map((x) => (x.id === skill.id ? skill : x)) : [...s.skills, skill],
    }));
    noteSkillEdit(skill.id, before); // crew agents using it send the change
    setEditing(null);
    toast(`${skill.name} saved`);
  };

  const importFiles = async (files: FileList) => {
    let count = 0;
    for (const file of Array.from(files)) {
      const text = await file.text();
      const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? file.name.replace(/\.[^.]+$/, "");
      const description = /^description:\s*(.+)$/im.exec(text)?.[1]?.trim() ?? text.replace(/^---[\s\S]*?---/, "").replace(/^#.*$/m, "").trim().split("\n")[0]?.slice(0, 120) ?? "";
      const body = text.replace(/^---[\s\S]*?---\s*/, "").trim();
      setState((s) => ({ skills: [...s.skills, { id: uid("skill"), name: title.slice(0, 40), emoji: "📥", description, instructions: body.slice(0, 8000) }] }));
      count++;
    }
    toast(`Imported ${count} skill${count === 1 ? "" : "s"}`);
  };

  return (
    <Sheet title="Skill Burgers" subtitle="Reusable know-how. Give a skill to any agent and it becomes part of how that agent works." onClose={closeSheet} width="max-w-[860px]">
      <div className="p-4">
        {!teachingOpen && <div className="mb-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => {
            const bot = bots.find((b) => b.chief && !b.hidden && !b.engine) ?? bots.find((b) => !b.hidden && !b.engine);
            startTeaching(bot?.id ?? "");
            setTeachingOpen(true);
            setEditing(null);
          }} className="flex h-8 items-center gap-1.5 rounded-full bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110">
            <Sparkles size={13} /> {teaching && teaching.phase !== "done" ? "Continue teaching" : "Teach a workflow"}
          </button>
          <button type="button" onClick={() => setEditing({ id: uid("skill"), name: "", emoji: "🍔", description: "", instructions: "" })} className="flex h-8 items-center gap-1.5 rounded-full bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110">
            <Plus size={14} /> New skill
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} className="flex h-8 items-center gap-1.5 rounded-full bg-white/[0.07] px-3.5 text-[12.5px] text-ink hover:bg-white/[0.11]">
            <Upload size={13} /> Bring in my skills (.md)
          </button>
          <input ref={fileRef} type="file" accept=".md,.txt,text/markdown" multiple hidden onChange={(e) => { if (e.target.files?.length) void importFiles(e.target.files); e.target.value = ""; }} />
        </div>}

        {teachingOpen ? <TeachingFlow onClose={() => setTeachingOpen(false)} /> : <>
        {editing && <Editor skill={editing} onCancel={() => setEditing(null)} onSave={save} />}

        <div className="grid gap-2 sm:grid-cols-2">
          {skills.map((skill, i) => {
            const holders = bots.filter((b) => b.skills.includes(skill.id));
            // a skill used by a crew agent this person may not change is the crew's: editing it here would be refused and undone
            const locked = holders.some((b) => !canEditBot(b));
            return (
              <div key={skill.id} className="group animate-tile-in rounded-[12px] bg-card p-3.5 ring-1 ring-white/[0.05]" style={{ animationDelay: `${i * 30}ms` }}>
                <div className="flex items-start gap-2.5">
                  <span className="text-[22px] leading-none">{skill.emoji}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium text-ink">{skill.name}</p>
                    <p className="text-[12px] leading-4 text-ink-secondary">{skill.description || "No description"}</p>
                  </div>
                  <button type="button" aria-label={`Edit ${skill.name}`} title={locked ? EDIT_REFUSED_NOTE : undefined} disabled={locked} onClick={() => setEditing(skill)} className="grid size-7 place-items-center rounded-md text-ink-tertiary opacity-0 transition group-hover:opacity-100 hover:bg-white/[0.07] hover:text-ink disabled:cursor-not-allowed disabled:group-hover:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-tertiary">
                    <Pencil size={12.5} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${skill.name}`}
                    title={locked ? EDIT_REFUSED_NOTE : undefined}
                    disabled={locked}
                    onClick={() => {
                      deleteSkill(skill.id);
                      toast(`${skill.name} deleted`);
                    }}
                    className="grid size-7 place-items-center rounded-md text-ink-tertiary opacity-0 transition group-hover:opacity-100 hover:bg-[#ff6b62]/12 hover:text-[#ff6b62] disabled:cursor-not-allowed disabled:group-hover:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-tertiary"
                  >
                    <Trash2 size={12.5} />
                  </button>
                </div>
                <p className="mt-3 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Given to</p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {bots.filter((b) => !b.hidden).map((b) => {
                    const on = holders.some((h) => h.id === b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        title={canEditBot(b) ? `${on ? "Take from" : "Give to"} ${b.name}` : EDIT_REFUSED_NOTE}
                        aria-pressed={on}
                        disabled={!canEditBot(b)}
                        onClick={() => updateBot(b.id, { skills: on ? b.skills.filter((x) => x !== skill.id) : [...b.skills, skill.id] })}
                        className={`rounded-[9px] p-0.5 ring-1 transition disabled:cursor-not-allowed ${on ? "ring-accent/70" : "opacity-35 ring-transparent grayscale hover:opacity-70"}`}
                      >
                        <CatAvatar bot={b} size={22} />
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        </>}
      </div>
    </Sheet>
  );
}

function Editor({ skill, onCancel, onSave }: { skill: Skill; onCancel: () => void; onSave: (s: Skill) => void }) {
  const [draft, setDraft] = useState(skill);
  return (
    <div className="mb-3 animate-pop-in space-y-2.5 rounded-[12px] bg-card p-3.5 ring-1 ring-accent/30">
      <div className="flex gap-2">
        <div className="flex gap-0.5">
          {EMOJI.map((e) => (
            <button key={e} type="button" onClick={() => setDraft({ ...draft, emoji: e })} className={`grid size-8 place-items-center rounded-md text-[16px] ${draft.emoji === e ? "bg-white/[0.1]" : "hover:bg-white/[0.05]"}`}>
              {e}
            </button>
          ))}
        </div>
      </div>
      <input autoFocus value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Skill name" className={field} />
      <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="One-line description" className={field} />
      <textarea value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} rows={4} placeholder="Instructions the agent should follow when using this skill" className={`${field} h-auto py-2 leading-5`} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary hover:bg-white/[0.06]">Cancel</button>
        <button type="button" disabled={!draft.name.trim() || !draft.instructions.trim()} onClick={() => onSave({ ...draft, name: draft.name.trim() })} className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink disabled:bg-white/[0.07] disabled:text-ink-tertiary">
          Save skill
        </button>
      </div>
    </div>
  );
}

const field = "h-9 w-full rounded-[9px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20";
