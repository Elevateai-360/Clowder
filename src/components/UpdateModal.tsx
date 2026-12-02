import { useEffect, useState } from "react";
import { ArrowUpCircle, Download, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import { formatBytes, snooze, snoozed, updatesApi, useUpdates } from "../lib/updates";
import { Markdown } from "./Markdown";

/**
 * The in-app update flow: a modal when a new version exists, background
 * download with progress (minimizable to a pill), then "Restart to update".
 */
export function UpdateModal() {
  const state = useUpdates();
  const [hidden, setHidden] = useState(false);
  const [, force] = useState(0);

  // a new phase brings the modal back (e.g. the download finished)
  useEffect(() => {
    if (state.phase === "ready" || state.phase === "available") setHidden(false);
  }, [state.phase, state.version]);

  const later = () => {
    snooze(state.version);
    setHidden(true);
    force((n) => n + 1);
  };

  const showModal =
    !hidden &&
    ((state.phase === "available" && !snoozed(state.version)) ||
      state.phase === "downloading" ||
      (state.phase === "ready" && !snoozed(`ready-${state.version}`)));

  const showPill = hidden && (state.phase === "downloading" || state.phase === "ready");

  if (showPill) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        className="fixed bottom-5 right-5 z-[55] flex animate-pop-in items-center gap-2 rounded-full bg-raised/95 px-3.5 py-2 text-[12.5px] text-ink shadow-xl ring-1 ring-white/10 backdrop-blur transition hover:bg-raised"
      >
        {state.phase === "ready" ? (
          <RotateCcw size={13} className="text-accent" />
        ) : (
          <Loader2 size={13} className="animate-spin text-accent" />
        )}
        {state.phase === "ready" ? `Restart to update to ${state.version}` : `Downloading update · ${Math.round(state.percent ?? 0)}%`}
      </button>
    );
  }

  if (!showModal) return null;

  const downloading = state.phase === "downloading";
  const ready = state.phase === "ready";
  const percent = Math.max(0, Math.min(100, state.percent ?? 0));

  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center p-4">
      <div className="absolute inset-0 animate-fade-in bg-black/55 backdrop-blur-[2px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Update available"
        className="relative w-full max-w-[480px] animate-pop-in overflow-hidden rounded-[18px] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] ring-1 ring-white/[0.08]"
      >
        {/* header with a soft accent glow */}
        <div className="relative px-6 pb-4 pt-6">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-28 opacity-60"
            style={{ background: "radial-gradient(60% 100% at 50% 0%, color-mix(in srgb, var(--color-accent) 28%, transparent), transparent)" }}
          />
          {!downloading && (
            <button
              type="button"
              onClick={later}
              aria-label="Close"
              className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.07] hover:text-ink"
            >
              <X size={16} />
            </button>
          )}
          <div className="relative flex items-start gap-3.5">
            <span className="grid size-11 shrink-0 place-items-center rounded-[13px] bg-accent/15 text-accent ring-1 ring-accent/30">
              {ready ? <Sparkles size={20} /> : <ArrowUpCircle size={20} />}
            </span>
            <div className="min-w-0">
              <h2 className="text-[17px] font-semibold text-ink">
                {ready ? `Clowder ${state.version} is ready` : downloading ? `Downloading Clowder ${state.version}` : "A new version of Clowder is available"}
              </h2>
              <p className="mt-0.5 text-[12.5px] text-ink-tertiary">
                {ready
                  ? "Restart to finish updating. Your agents, chats and settings are kept."
                  : `Version ${state.version} · you have ${state.current}${state.date ? ` · released ${new Date(state.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}`}
              </p>
            </div>
          </div>
        </div>

        {state.notes && !downloading && (
          <div className="mx-6 mb-4 max-h-[260px] overflow-y-auto rounded-[12px] bg-card px-4 py-3 ring-1 ring-white/[0.05]">
            <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">What's new</p>
            <Markdown text={state.notes} className="md-compact text-[13.5px]" />
          </div>
        )}

        {downloading && (
          <div className="mx-6 mb-5">
            <div className="h-2 overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{ width: `${Math.max(percent, 3)}%` }}
              />
            </div>
            <div className="mt-2 flex justify-between text-[12px] tabular-nums text-ink-tertiary">
              {state.total ? (
                <>
                  <span>
                    {formatBytes(state.transferred)} of {formatBytes(state.total)}
                  </span>
                  <span>
                    {Math.round(percent)}%{state.bytesPerSecond ? ` · ${formatBytes(state.bytesPerSecond)}/s` : ""}
                  </span>
                </>
              ) : (
                <span className="shimmer-text">Starting download…</span>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] bg-black/10 px-6 py-3.5">
          {downloading ? (
            <button type="button" onClick={() => setHidden(true)} className="h-9 rounded-[10px] px-4 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink">
              Hide — keep downloading
            </button>
          ) : ready ? (
            <>
              <button
                type="button"
                onClick={() => {
                  snooze(`ready-${state.version}`);
                  setHidden(true);
                }}
                className="h-9 rounded-[10px] px-4 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink"
              >
                When I quit
              </button>
              <button
                type="button"
                onClick={() => void updatesApi()?.install()}
                className="flex h-9 items-center gap-2 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110"
              >
                <RotateCcw size={14} /> Restart now
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={later} className="h-9 rounded-[10px] px-4 text-[13px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink">
                Later
              </button>
              <button
                type="button"
                onClick={() => void updatesApi()?.download()}
                className="flex h-9 items-center gap-2 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110"
              >
                <Download size={14} /> Update now
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
