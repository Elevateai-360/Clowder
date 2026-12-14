import type { ReactNode } from "react";
import { Select as AppSelect, type SelectProps } from "../Select";

// Same vocabulary as the Automations page: 17px title, a 760px column of
// cards (bg-card, ring white/5, rise-in stagger).
export const field =
  "w-full rounded-[9px] bg-field px-3 py-2 text-[13px] leading-5 text-ink ring-1 ring-white/[0.08] outline-none transition placeholder:text-ink-tertiary focus:ring-accent/50 disabled:opacity-50";
export const button =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";
export const primary =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[9px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:text-ink-tertiary disabled:hover:brightness-100";
export const ghost = "h-8 rounded-[9px] px-3 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink";
export const hint = "text-[12px] leading-5 text-ink-tertiary";
export const card = "animate-rise-in rounded-[14px] bg-card ring-1 ring-white/[0.05]";
/** Colours for the two speaker labels: You in the accent, Others in the app's "ok" green. */
export const speakerColor = (isYou: boolean) => (isYou ? "text-accent" : "text-[#3ecf8e]");

export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The app's dropdown in the field style. */
export function Select({ className = "", ...props }: SelectProps) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <AppSelect {...props} className={`${field} h-8 w-full !py-0`} />
    </span>
  );
}

export function StatusPill({ tone, children }: { tone: "ok" | "busy" | "error" | "idle"; children: ReactNode }) {
  const dot = { ok: "bg-[#3ecf8e]", busy: "bg-accent animate-pulse", error: "bg-danger", idle: "bg-white/25" }[tone];
  return (
    <span role={tone === "error" ? "alert" : "status"} className={`inline-flex min-w-0 max-w-full items-center gap-2 rounded-full bg-white/[0.04] px-2.5 py-1 text-[11.5px] ring-1 ring-white/[0.06] ${tone === "error" ? "text-danger" : "text-ink-secondary"}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}
