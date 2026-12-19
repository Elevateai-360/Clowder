import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, BookOpen, BriefcaseBusiness, Check, CodeXml, PenLine, Store, Sun, X, type LucideIcon } from "lucide-react";
import { PRESETS, START_HERE } from "../lib/providers";
import { describeSchedule } from "../lib/schedule";
import { STARTER_PACKS, unusedSamples, type StarterPack } from "../lib/starterPacks";
import { openSheet, setPrefs, toast } from "../state/actions";
import { applySetup } from "../state/onboarding";
import { getState, setUi, useApp } from "../state/store";
import type { ProviderKind } from "../types";

const packIcons: Record<string, LucideIcon> = {
  job: BriefcaseBusiness, study: BookOpen, business: Store,
  research: PenLine, code: CodeXml, everyday: Sun,
};

function PackIcon({ pack }: { pack: StarterPack }) {
  const Icon = packIcons[pack.id];
  return Icon ? <Icon size={19} strokeWidth={1.8} /> : <>{pack.emoji}</>;
}

type Step = "packs" | "team" | "account";
const STEPS: Step[] = ["packs", "team", "account"];

const primary = "h-9 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary";
const quiet = "h-9 rounded-[10px] px-3 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink";

function flip(s: Set<string>, key: string): Set<string> {
  const next = new Set(s);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function finish(): void {
  if (getState().prefs.onboarded === undefined) setPrefs({ onboarded: true });
  setUi({ welcome: false });
}

/** First run: what do you want help with → here's your team → connect an AI account. */
export function Welcome() {
  const bots = useApp((s) => s.bots);
  const connections = useApp((s) => s.connections);
  const dialog = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<Step>("packs");
  const [picked, setPicked] = useState<string[]>([]);
  const [about, setAbout] = useState("");
  // the user's changes to each automation's default tick
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [hide, setHide] = useState(true);

  const packs = useMemo(() => STARTER_PACKS.filter((p) => picked.includes(p.id)), [picked]);
  const ticked = new Set(packs.flatMap((p) => p.automations).filter((a) => a.on !== flipped.has(a.key)).map((a) => a.key));
  const unused = unusedSamples(packs).filter((id) => bots.some((b) => b.id === id && !b.hidden));
  const real = connections.filter((c) => c.kind !== "demo" && c.enabled);

  useEffect(() => {
    dialog.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
      if (e.key !== "Tab" || !dialog.current) return;
      const controls = dialog.current.querySelectorAll<HTMLElement>("button:enabled, textarea, input:enabled");
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const setUp = () => {
    const result = applySetup({ packs, automations: ticked, hide: hide ? unused : [], aboutMe: about });
    const n = result.automations.length;
    toast(`Your team is ready${n ? ` · ${n} automation${n === 1 ? "" : "s"} on` : ""}`);
    setStep("account");
  };

  const connect = (kind?: ProviderKind) => {
    setUi({ welcome: false, providerPreset: kind ?? null });
    openSheet("providers");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 animate-fade-in bg-black/70 backdrop-blur-[3px]" />
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Welcome to Clowder"
        className="setup-dialog outline-none relative flex max-h-[94vh] w-full max-w-[760px] animate-pop-in flex-col overflow-hidden rounded-[20px] border border-white/[0.08] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]"
      >
        <header className="flex items-center gap-3 px-6 pt-5">
          <div className="flex flex-1 items-center gap-2" aria-label={`Step ${STEPS.indexOf(step) + 1} of 3`}>
            {STEPS.map((s, i) => (
              <span key={s} aria-current={step === s ? "step" : undefined}
                className={`flex items-center gap-1.5 text-xs font-medium transition-colors ${step === s ? "text-ink" : "text-ink-tertiary"}`}>
                {i > 0 && <span className="mr-1 h-px w-3 bg-line sm:w-7" />}
                <span className={`grid size-5 place-items-center rounded-full text-[11px] ${i <= STEPS.indexOf(step) ? "bg-accent text-accent-ink" : "bg-white/[0.07]"}`}>
                  {i < STEPS.indexOf(step) ? <Check size={12} /> : i + 1}
                </span>
                <span className={step === s ? "" : "hidden sm:inline"}>{["Interests", "Team", "Account"][i]}</span>
              </span>
            ))}
          </div>
          <button type="button" aria-label="Close" onClick={finish} className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.08] hover:text-ink">
            <X size={15} />
          </button>
        </header>

        {step === "packs" && (
          <div className="min-h-0 flex-1 animate-rise-in overflow-y-auto px-4 pb-6 pt-5 sm:px-6">
            <h2 className="text-[22px] font-semibold leading-tight sm:text-[25px] tracking-[-0.035em] text-ink">What do you want help with?</h2>
            <p className="mt-1 text-[13px] text-ink-secondary">Choose one or more interests. Review your team before adding anyone.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {STARTER_PACKS.map((p, i) => {
                const sel = picked.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={sel}
                    onClick={() => setPicked((l) => (sel ? l.filter((x) => x !== p.id) : [...l, p.id]))}
                    style={{ animationDelay: `${i * 40}ms` }}
                    className={`setup-choice flex animate-rise-in items-start gap-3 rounded-[14px] p-3.5 text-left ring-1 transition ${sel ? "bg-accent/10 ring-accent/60" : "bg-white/[0.03] ring-white/[0.07] hover:bg-white/[0.06]"}`}
                  >
                    <span className="pack-icon"><PackIcon pack={p} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium text-ink">{p.title}</span>
                      <span className="mt-0.5 block text-[12px] leading-[17px] text-ink-secondary">{p.blurb}</span>
                    </span>
                    <span className={`grid size-5 shrink-0 place-items-center rounded-full ring-1 ${sel ? "bg-accent text-accent-ink ring-accent" : "ring-white/[0.2]"}`}>{sel && <Check size={12} />}</span>
                  </button>
                );
              })}
            </div>
            <label className="mt-5 block">
              <span className="text-[12.5px] text-ink">
                Tell your agents a little about yourself <span className="text-ink-tertiary">(optional)</span>
              </span>
              <textarea
                value={about}
                onChange={(e) => setAbout(e.target.value.slice(0, 600))}
                rows={2}
                placeholder="e.g. Final-year student in Bangalore, looking for data analyst jobs. I prefer short, practical answers."
                className="mt-1.5 w-full resize-none rounded-[12px] bg-field px-3.5 py-2.5 text-[13px] leading-5 text-ink outline-none ring-1 ring-white/[0.08] placeholder:text-ink-tertiary focus:ring-accent/50"
              />
              <span className="text-[11px] text-ink-tertiary">Every agent sees this. Change it any time in Settings → You and your agents.</span>
            </label>
            <div className="sticky -bottom-6 -mx-4 -mb-6 mt-5 flex flex-wrap items-center justify-between gap-1 border-t border-white/[0.06] bg-panel px-4 py-4 sm:-mx-6 sm:px-6">
              <button type="button" onClick={finish} className={quiet}>
                Skip setup
              </button>
              <button type="button" disabled={!picked.length} onClick={() => setStep("team")} className={primary}>
                Review team <ArrowRight className="ml-1 inline" size={14} />
              </button>
            </div>
          </div>
        )}

        {step === "team" && (
          <div className="min-h-0 flex-1 animate-rise-in overflow-y-auto px-4 pb-6 pt-5 sm:px-6">
            <h2 className="text-[22px] font-semibold leading-tight sm:text-[25px] tracking-[-0.035em] text-ink">Here's your team</h2>
            <p className="mt-1 text-[13px] text-ink-secondary">Untick anything you don't want. You can change all of it later.</p>
            <div className="mt-5 space-y-3">
              {packs.map((p) => (
                <PackPreview key={p.id} pack={p} ticked={ticked} onToggle={(key) => setFlipped((s) => flip(s, key))} />
              ))}
            </div>
            {unused.length > 0 && (
              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
                <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-accent)]" />
                <span>
                  <span className="block text-[12.5px] text-ink">Hide the sample agents you don't need</span>
                  <span className="block text-[11.5px] text-ink-tertiary">
                    {unused
                      .map((id) => bots.find((b) => b.id === id)?.name)
                      .filter(Boolean)
                      .join(", ")}
                    . Hidden, not deleted: search still finds them.
                  </span>
                </span>
              </label>
            )}
            <div className="sticky -bottom-6 -mx-4 -mb-6 mt-5 flex flex-wrap items-center justify-between gap-1 border-t border-white/[0.06] bg-panel px-4 py-4 sm:-mx-6 sm:px-6">
              <button type="button" onClick={() => setStep("packs")} className={`${quiet} flex items-center gap-1.5`}>
                <ArrowLeft size={14} /> Back
              </button>
              <button type="button" onClick={setUp} className={primary}>
                Set it up
              </button>
            </div>
          </div>
        )}

        {step === "account" && (
          <div className="min-h-0 flex-1 animate-rise-in overflow-y-auto px-4 pb-6 pt-5 sm:px-6">
            {real.length ? (
              <>
                <h2 className="text-[22px] font-semibold leading-tight sm:text-[25px] tracking-[-0.035em] text-ink">You're all set</h2>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  Your agents use {real.map((c) => c.name).join(", ")}. Next, choose a request and get your first useful result. You can edit it before anything runs.
                </p>
                <div className="mt-6 flex justify-end">
                  <button type="button" onClick={finish} className={primary}>
                    Choose my first task
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 className="text-[22px] font-semibold leading-tight sm:text-[25px] tracking-[-0.035em] text-ink">Connect an AI account</h2>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  Your team is ready. Connect an account, then choose your first real task. Your request will stay saved while you connect, and your key stays on this computer.
                </p>
                <div className="mt-5 grid gap-2 sm:grid-cols-3">
                  {START_HERE.map((pick) => {
                    const preset = PRESETS.find((p) => p.kind === pick.kind);
                    if (!preset) return null;
                    return (
                      <button
                        key={pick.kind}
                        type="button"
                        onClick={() => connect(pick.kind)}
                        className="lift flex flex-col items-start rounded-[14px] bg-white/[0.03] p-3.5 text-left ring-1 ring-white/[0.07] hover:bg-white/[0.06] hover:ring-white/[0.14]"
                      >
                        <span className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-accent">{pick.title}</span>
                        <span className="mt-1 flex items-center gap-2 text-[14px] font-medium text-ink">
                          <span style={{ color: preset.color }}>{preset.glyph}</span> {preset.name}
                        </span>
                        <span className="mt-1 text-[12px] leading-4 text-ink-secondary">{pick.why}</span>
                        <span className="mt-1.5 text-[11px] leading-4 text-ink-tertiary">{pick.caveat}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="sticky -bottom-6 -mx-4 -mb-6 mt-5 flex flex-wrap items-center justify-between gap-1 border-t border-white/[0.06] bg-panel px-4 py-4 sm:-mx-6 sm:px-6">
                  <button type="button" onClick={() => connect()} className={quiet}>
                    See all providers
                  </button>
                  <button type="button" onClick={finish} className={quiet}>
                    Use demo for now
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function PackPreview({ pack, ticked, onToggle }: { pack: StarterPack; ticked: Set<string>; onToggle: (key: string) => void }) {
  const bots = useApp((s) => s.bots);
  return (
    <div className="rounded-[14px] bg-white/[0.03] p-3.5 ring-1 ring-white/[0.06]">
      <p className="text-[13.5px] font-medium text-ink">
        <span className="mr-2 inline-flex align-middle text-accent"><PackIcon pack={pack} /></span>{pack.title}
      </p>
      <ul className="mt-2 space-y-1">
        {pack.agents.map((a) => {
          const exists = a.reuse ? bots.some((b) => b.id === a.reuse) : bots.some((b) => b.name.toLowerCase() === a.name.toLowerCase());
          return (
            <li key={a.name} className="flex items-center gap-2 text-[12.5px]">
              <span className="text-ink">{a.name}</span>
              <span className="truncate text-ink-tertiary">· {a.role}</span>
              <span className={`ml-auto shrink-0 rounded-full px-1.5 text-[10px] ${exists ? "bg-white/[0.06] text-ink-tertiary" : "bg-accent/15 text-accent"}`}>{exists ? "already here" : "new"}</span>
            </li>
          );
        })}
      </ul>
      {pack.automations.length > 0 && (
        <div className="mt-2.5 space-y-1.5 border-t border-white/[0.05] pt-2.5">
          {pack.automations.map((auto) => (
            <label key={auto.key} className="flex cursor-pointer items-start gap-2.5">
              <input type="checkbox" checked={ticked.has(auto.key)} onChange={() => onToggle(auto.key)} className="mt-0.5 size-4 accent-[var(--color-accent)]" />
              <span className="min-w-0">
                <span className="block text-[12.5px] text-ink">
                  {auto.name} <span className="text-ink-tertiary">· {describeSchedule(auto.schedule)}</span>
                </span>
                <span className="block text-[11.5px] leading-4 text-ink-tertiary">{auto.prompt}</span>
                {auto.note && <span className="block text-[11px] text-[#f5c46b]">{auto.note}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
