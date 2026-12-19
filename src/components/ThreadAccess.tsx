import { useRef, useState } from "react";
import { Shield, ShieldCheck, ShieldHalf, ShieldOff, ShieldQuestion } from "lucide-react";
import { useDismiss } from "../hooks";
import { toast } from "../state/actions";
import { ACCESS_INFO, setThreadAccessLevel, useThreadAccess, type AccessLevel } from "../state/threadAccess";

const ICON: Record<AccessLevel, typeof Shield> = { full: ShieldCheck, semi: ShieldHalf, ask: ShieldQuestion, none: ShieldOff };
const ORDER: AccessLevel[] = ["full", "semi", "ask", "none"];

/** Composer: this thread's access level, and a menu to change it. Desktop app only. */
export function ThreadAccessButton({ threadId }: { threadId: string }) {
  const level = useThreadAccess(threadId);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, () => setOpen(false), open);
  if (level === undefined || !window.desktop?.host?.setThreadAccess) return null;
  const Icon = level ? ICON[level] : Shield;
  const label = level ? `Access in this thread: ${ACCESS_INFO[level].label}` : "Access in this thread: not chosen yet";

  const pick = (next: AccessLevel | null) => {
    setOpen(false);
    void setThreadAccessLevel(threadId, next)
      .then(() => toast(next ? `${ACCESS_INFO[next].label} in this thread` : "This thread asks again next time"))
      .catch(() => toast("Couldn't change this thread's access"));
  };

  return (
    <div ref={ref} className="relative flex items-end">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((v) => !v)}
        className={`mb-0.5 grid size-9 shrink-0 place-items-center rounded-full transition ${
          open || level ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"
        } ${level === "full" ? "text-[#86efac]" : level === "none" ? "text-[#ffb1ab]" : ""}`}
      >
        <Icon size={17} strokeWidth={1.9} />
      </button>
      {open && (
        <div className="absolute menu-up bottom-[calc(100%+10px)] right-0 z-30 w-[280px] animate-pop-in rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
          <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Access in this thread</p>
          {ORDER.map((l) => {
            const I = ICON[l];
            return (
              <button
                key={l}
                type="button"
                onClick={() => pick(l)}
                aria-pressed={level === l}
                className={`flex w-full items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition hover:bg-white/[0.06] ${level === l ? "bg-white/[0.05]" : ""}`}
              >
                <I size={15} className={`mt-0.5 shrink-0 ${level === l ? "text-accent" : "text-ink-tertiary"}`} />
                <span>
                  <span className="block text-[12.5px] text-ink">{ACCESS_INFO[l].label}</span>
                  <span className="block text-[11px] leading-4 text-ink-tertiary">{ACCESS_INFO[l].hint}</span>
                </span>
              </button>
            );
          })}
          {level && (
            <button type="button" onClick={() => pick(null)} className="w-full rounded-[8px] px-2.5 py-1.5 text-left text-[11.5px] text-ink-tertiary transition hover:bg-white/[0.06] hover:text-ink">
              Ask me again the next time an agent needs access
            </button>
          )}
          <p className="px-2.5 pb-1.5 pt-1 text-[10.5px] leading-4 text-ink-tertiary">Only this thread. Rules in Settings → Permissions still apply; a Deny there always wins.</p>
        </div>
      )}
    </div>
  );
}

/** The access card's choices: how much this whole thread gets, asked once. */
export function AccessChoices({ onPick }: { onPick: (level: AccessLevel) => void }) {
  return (
    <div className="mt-2.5 space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => onPick("full")} title={ACCESS_INFO.full.hint} className="flex h-8 items-center gap-1.5 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110">
          <ShieldCheck size={13} /> Full access
        </button>
        <button type="button" onClick={() => onPick("semi")} title={ACCESS_INFO.semi.hint} className="flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.12] hover:bg-white/[0.06]">
          <ShieldHalf size={13} /> Semi-governed
        </button>
        <button type="button" onClick={() => onPick("none")} title={ACCESS_INFO.none.hint} className="flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
          <ShieldOff size={13} /> No access
        </button>
      </div>
      <p className="text-[11px] leading-4 text-ink-tertiary">
        For this thread only. <b className="font-medium text-ink-secondary">Semi-governed</b> works freely on the agent's own computers and still asks before touching your files, your PC, your
        computers, websites or apps.{" "}
        <button type="button" onClick={() => onPick("ask")} className="text-ink-secondary underline-offset-2 hover:text-ink hover:underline">
          Ask me each time instead
        </button>
      </p>
    </div>
  );
}

export const accessLabel = (level: AccessLevel) => ACCESS_INFO[level].label;
