import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FolderOpen, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import type { MemoryInfo, ReviewResult } from "../desktop";
import { reviewHeadline } from "../lib/nightlyReview";
import { formatAgo } from "../lib/schedule";
import { reviewAvailable, runNightlyReview, toast, updateBot } from "../state/actions";
import { useApp } from "../state/store";
import type { Bot, ProfileChange } from "../types";
import { Switch } from "./Sheet";

import { Select } from "./Select";
/* ------------------------------------------------------- backup models */

/** Models tried in order when the agent's own model is at its limit or down. */
export function BackupModels({ value, onChange, options, primary }: { value: string[]; onChange: (v: string[]) => void; options: { value: string; label: string }[]; primary: string }) {
  const label = (ref: string) => options.find((o) => o.value === ref)?.label ?? ref;
  const free = options.filter((o) => o.value !== primary && !value.includes(o.value));
  const move = (i: number, d: number) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="space-y-1.5">
      {value.map((ref, i) => (
        <div key={ref} className="flex items-center gap-2 rounded-[9px] bg-white/[0.04] py-1 pl-3 pr-1 text-[12.5px] text-ink ring-1 ring-white/[0.06]">
          <span className="w-4 text-ink-tertiary">{i + 1}</span>
          <span className="min-w-0 flex-1 truncate">{label(ref)}</span>
          <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="grid size-6 place-items-center rounded text-ink-tertiary hover:text-ink disabled:opacity-30">
            <ArrowUp size={12} />
          </button>
          <button type="button" aria-label="Move down" disabled={i === value.length - 1} onClick={() => move(i, 1)} className="grid size-6 place-items-center rounded text-ink-tertiary hover:text-ink disabled:opacity-30">
            <ArrowDown size={12} />
          </button>
          <button type="button" aria-label={`Remove ${label(ref)}`} onClick={() => onChange(value.filter((x) => x !== ref))} className="grid size-6 place-items-center rounded text-ink-tertiary hover:text-danger">
            <X size={12} />
          </button>
        </div>
      ))}
      {free.length > 0 && (
        <Select
          value=""
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
          aria-label="Add a backup model"
          className="h-8 w-full rounded-[9px] bg-field px-2.5 text-[12.5px] text-ink-secondary outline-none ring-1 ring-white/[0.07]"
        >
          <option value="">{value.length ? "+ Add another backup" : "+ Add a backup model"}</option>
          {free.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- memory */

export function MemorySection({
  bot,
  enabled,
  upkeep,
  onEnabled,
  onUpkeep,
}: {
  bot: Bot;
  enabled: boolean;
  upkeep: boolean;
  onEnabled: (v: boolean) => void;
  onUpkeep: (v: boolean) => void;
}) {
  const api = window.desktop?.memory;
  const [info, setInfo] = useState<MemoryInfo | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [review, setReview] = useState<ReviewResult | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const canReview = reviewAvailable(bot);
  // the agent on screen now: answers that arrive for another agent are dropped
  const shown = useRef(bot.id);
  shown.current = bot.id;

  const load = () => {
    const id = bot.id;
    return Promise.all([
      api
        ?.info(id)
        .then((i) => {
          if (shown.current !== id) return;
          setInfo(i);
          setDraft(i.content);
        })
        .catch(() => undefined),
      api
        ?.reviewLast(id)
        .then((r) => {
          if (shown.current === id) setReview(r);
        })
        .catch(() => undefined),
    ]);
  };
  const undoNight = (force: boolean) => {
    if (!api || undoing) return;
    const id = bot.id;
    setUndoing(true);
    void api
      .reviewUndo(id, force)
      .then((r) => {
        if (shown.current !== id) return;
        if ("needsConfirm" in r) {
          setConfirmUndo(true);
          return;
        }
        setConfirmUndo(false);
        if ("error" in r) {
          toast(r.error);
          return;
        }
        toast("Last night undone");
        void load();
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        if (shown.current === id) setUndoing(false);
      });
  };
  useEffect(() => {
    // another agent: nothing from the last one's card carries over
    setReview(null);
    setConfirmUndo(false);
    setUndoing(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  if (!api) return <p className="text-[12px] text-ink-tertiary">Memory needs the desktop app.</p>;

  const dirty = info && draft !== info.content;
  const pctLines = info ? Math.min(100, (info.lines / info.loadLines) * 100) : 0;
  const pctBytes = info ? Math.min(100, (info.bytes / info.maxBytes) * 100) : 0;

  return (
    <div className="space-y-3 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
      <label className="flex items-start justify-between gap-3">
        <span>
          <span className="block text-[12.5px] text-ink">Let this agent use memory</span>
          <span className="block text-[11.5px] leading-4 text-ink-tertiary">
            Notes it keeps between conversations, as plain markdown files on this computer. Off stops it reading or writing them; the files stay.
          </span>
        </span>
        <Switch label="Let this agent use memory" checked={enabled} onChange={onEnabled} />
      </label>

      {enabled && (
        <>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-tertiary" title={info?.path}>
              {info?.path ?? "…"}
            </span>
            <button type="button" onClick={() => void api.open(bot.id)} className="flex h-7 items-center gap-1 rounded-[7px] bg-white/[0.06] px-2 text-[11.5px] text-ink transition hover:bg-white/[0.1]">
              <FolderOpen size={12} /> Show in folder
            </button>
          </div>

          {info && (
            <div className="space-y-1 text-[11px] text-ink-tertiary">
              <p>
                MEMORY.md: {info.lines} / {info.loadLines} lines · {(info.bytes / 1024).toFixed(1)} KB of {(info.maxBytes / 1024).toFixed(0)} KB. Only the first {info.loadLines} lines load each turn.
                {info.topics.length > 0 && ` Topics: ${info.topics.join(", ")}.`}
              </p>
              <div className="flex gap-2">
                <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(2, pctLines)}%` }} />
                </span>
                <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(2, pctBytes)}%` }} />
                </span>
              </div>
            </div>
          )}

          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={6}
            spellCheck={false}
            placeholder="Empty so far. The agent adds notes as it learns about you, or write some yourself."
            aria-label="MEMORY.md"
            className="w-full resize-y rounded-[9px] bg-field px-3 py-2 font-mono text-[11.5px] leading-5 text-ink outline-none ring-1 ring-white/[0.07] focus:ring-white/20"
          />
          {dirty && (
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDraft(info!.content)} className="h-7 rounded-[7px] px-2.5 text-[11.5px] text-ink-secondary hover:text-ink">
                Discard
              </button>
              <button
                type="button"
                onClick={() =>
                  void api.set(bot.id, draft).then((i) => {
                    setInfo(i);
                    setDraft(i.content);
                    toast("Memory saved");
                  })
                }
                className="h-7 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink"
              >
                Save notes
              </button>
            </div>
          )}

          <label className="flex items-start justify-between gap-3 border-t border-white/[0.06] pt-3">
            <span>
              <span className="block text-[12.5px] text-ink">Nightly memory review</span>
              <span className="block text-[11.5px] leading-4 text-ink-tertiary">
                Once a night it reviews the day: saves lasting facts, tidies its notes and merges repeated lessons. You'll see what changed here and can undo the whole night.
              </span>
            </span>
            <Switch label="Nightly memory review" checked={upkeep} onChange={onUpkeep} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void runNightlyReview(bot.id, { manual: true })
                  .then((r) => toast(r))
                  .finally(() => {
                    setBusy(false);
                    void load();
                  });
              }}
              className="flex h-7 items-center gap-1.5 rounded-[7px] bg-white/[0.06] px-2.5 text-[11.5px] text-ink transition hover:bg-white/[0.1] disabled:opacity-60"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} Tidy up now
            </button>
            <span className="text-[11px] text-ink-tertiary">{bot.lastUpkeep ? `Last tidy-up ${formatAgo(bot.lastUpkeep)}` : "Not tidied yet"}</span>
            {info && info.versions.length > 0 && (
              <button type="button" onClick={() => setShowVersions((v) => !v)} className="ml-auto text-[11px] text-ink-secondary hover:text-ink">
                {showVersions ? "Hide" : "Show"} changes ({info.versions.length})
              </button>
            )}
          </div>
          {!canReview ? (
            <p className="text-[11px] text-ink-tertiary">Not available for this agent</p>
          ) : review?.failed && !review.snapshot ? (
            <p className="text-[11px] text-ink-tertiary">Couldn't review last night: {review.failed}</p>
          ) : (
            review && (
              <div className="animate-[rise-in_250ms_cubic-bezier(0.22,1,0.36,1)_both] space-y-1.5 rounded-[9px] bg-white/[0.03] px-3 py-2 ring-1 ring-white/[0.06]">
                <p className="text-[12px] text-ink">
                  Last night <span className="text-ink-tertiary">· {formatAgo(review.at)}</span>
                </p>
                {review.snapshotAt ? (
                  // a failed night that kept an earlier night's snapshot to undo
                  <p className="text-[11.5px] text-ink-secondary">
                    Couldn't review last night: {review.failed?.replace(/\.?$/, ".")} Undo still puts back the review from {formatAgo(review.snapshotAt)}.
                  </p>
                ) : (
                  <>
                    <p className="text-[11.5px] text-ink-secondary">{reviewHeadline(review.counts)}</p>
                    {review.summary && <p className="text-[11px] text-ink-tertiary">{review.summary}</p>}
                    {review.failed && <p className="text-[11px] text-ink-tertiary">Part of it didn't apply: {review.failed}</p>}
                  </>
                )}
                {review.changes.length > 0 && (
                  <ul className="space-y-0.5 text-[11px] text-ink-tertiary">
                    {review.changes.slice(0, 8).map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                    {review.changes.length > 8 && <li>+{review.changes.length - 8} more</li>}
                  </ul>
                )}
                {review.snapshot &&
                  (confirmUndo ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-ink-secondary">This also undoes edits made since.</span>
                      <button type="button" disabled={undoing} onClick={() => undoNight(true)} className="h-7 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink disabled:opacity-60">
                        Undo
                      </button>
                      <button type="button" disabled={undoing} onClick={() => setConfirmUndo(false)} className="h-7 rounded-[7px] px-2.5 text-[11.5px] text-ink-secondary hover:text-ink disabled:opacity-60">
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button type="button" disabled={undoing} onClick={() => undoNight(false)} className="flex h-7 items-center gap-1.5 rounded-[7px] bg-white/[0.06] px-2.5 text-[11.5px] text-ink transition hover:bg-white/[0.1] disabled:opacity-60">
                      {undoing ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Undo last night
                    </button>
                  ))}
              </div>
            )
          )}
          {showVersions && info && (
            <ul className="space-y-1">
              {info.versions.map((v) => (
                <li key={v.id} className="flex items-center gap-2 rounded-[8px] bg-white/[0.03] px-2.5 py-1.5 text-[11.5px]">
                  <span className="text-ink-tertiary">{v.at}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-secondary">
                    {v.file} · {v.why}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void api.undo(bot.id, v.id).then((i) => {
                        setInfo(i);
                        setDraft(i.content);
                        toast("Change undone");
                      })
                    }
                    className="flex items-center gap-1 text-ink-secondary hover:text-ink"
                  >
                    <RotateCcw size={11} /> Undo
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------- working folder */

/** An agent-only working folder, picked in a native dialog; empty uses the shared one. */
export function AgentFolder({ bot }: { bot: Bot }) {
  const api = window.desktop?.files;
  const shared = useApp((s) => s.prefs.workingFolder);
  if (!api?.pickFor) return <p className="text-[11.5px] text-ink-tertiary">Needs the desktop app.</p>;
  return (
    <div className="flex items-center gap-2 rounded-[10px] bg-white/[0.03] px-3 py-2 ring-1 ring-white/[0.06]">
      <FolderOpen size={14} className="shrink-0 text-ink-tertiary" />
      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink-secondary" title={bot.workingFolder ?? shared ?? undefined}>
        {bot.workingFolder ?? (shared ? `Shared: ${shared}` : "Not set")}
      </span>
      <button
        type="button"
        onClick={() =>
          void api.pickFor(bot.id).then((picked) => {
            if (picked) {
              updateBot(bot.id, { workingFolder: picked });
              toast(`${bot.name} now works in ${picked}`);
            }
          })
        }
        className="h-7 rounded-[7px] bg-white/[0.06] px-2.5 text-[11.5px] text-ink transition hover:bg-white/[0.1]"
      >
        Choose…
      </button>
      {bot.workingFolder && (
        <button
          type="button"
          onClick={() =>
            void api.clearFor(bot.id).then(() => {
              updateBot(bot.id, { workingFolder: undefined });
              toast(`${bot.name} uses the shared folder again`);
            })
          }
          className="h-7 rounded-[7px] px-2 text-[11.5px] text-ink-tertiary hover:text-ink"
        >
          Use shared
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------ profile history */

const NO_HISTORY: ProfileChange[] = [];

export function ProfileHistory({ bot }: { bot: Bot }) {
  const history = useApp((s) => s.botHistory[bot.id]) ?? NO_HISTORY;
  if (!history.length) return <p className="text-[11.5px] text-ink-tertiary">No changes recorded yet.</p>;
  return (
    <ul className="space-y-1">
      {[...history].reverse().map((h, i) => (
        <li key={`${h.at}-${i}`} className="flex items-center gap-2 rounded-[8px] bg-white/[0.03] px-2.5 py-1.5 text-[11.5px]">
          <span className="shrink-0 text-ink-tertiary">{formatAgo(h.at)}</span>
          <span className="min-w-0 flex-1 truncate text-ink-secondary" title={h.summary}>
            {h.summary}
          </span>
          <button
            type="button"
            onClick={() => {
              updateBot(bot.id, h.before);
              toast("Change undone");
            }}
            className="flex shrink-0 items-center gap-1 text-ink-secondary hover:text-ink"
          >
            <RotateCcw size={11} /> Undo
          </button>
        </li>
      ))}
    </ul>
  );
}

/* --------------------------------------------------------- tool sizes */

export function useToolSizes(): Record<string, number> {
  const [sizes, setSizes] = useState<Record<string, number>>({});
  useEffect(() => {
    void window.desktop?.host?.toolSizes?.().then(setSizes).catch(() => undefined);
  }, []);
  return sizes;
}
