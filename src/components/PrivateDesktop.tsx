import { useEffect, useState, useSyncExternalStore } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { Loader2, Play, RefreshCw, Square, Trash2 } from "lucide-react";
import type { PrivateStatus } from "../desktop";
import { openSheet, toast } from "../state/actions";
import { cleanError } from "./OrgoComputers";

/* ------------------------------------------------------------ shared status */

let status: PrivateStatus | null = null;
let loading: Promise<void> | null = null;
let timer: number | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Ask the main process how the private desktop is doing (shared by every view). */
export function refreshPrivate(): Promise<void> {
  const api = window.desktop?.privateDesktop;
  if (!api) return Promise.resolve();
  if (loading) return loading;
  loading = api
    .status()
    .then((s) => {
      status = s;
    })
    .catch(() => undefined)
    .finally(() => {
      loading = null;
      emit();
      schedule();
    });
  return loading;
}

/** Poll quickly while it is changing, slowly otherwise, and only while someone is looking. */
function schedule() {
  window.clearTimeout(timer);
  if (!listeners.size) return;
  const busy = status?.phase === "installing" || status?.phase === "starting";
  timer = window.setTimeout(() => void refreshPrivate(), busy ? 1500 : 15000);
}

export function usePrivateDesktop(): PrivateStatus | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      if (!status && !loading) void refreshPrivate();
      else schedule();
      return () => {
        listeners.delete(l);
        if (!listeners.size) window.clearTimeout(timer);
      };
    },
    () => status,
  );
}

const gb = (bytes?: number) => (bytes ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : "");

/* ----------------------------------------------------------------- screen */

/** A recent screenshot of the private desktop; refreshes every `every` ms while it runs. */
export function PrivateScreen({ every = 15000, className = "" }: { every?: number; className?: string }) {
  const st = usePrivateDesktop();
  const [shot, setShot] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = st?.phase === "running";

  const load = () => {
    if (!running || !window.desktop?.privateDesktop) return;
    setBusy(true);
    void window.desktop.privateDesktop
      .screenshot()
      .then((s) => {
        setShot(s.url);
        setFailed(null);
      })
      .catch((e: unknown) => setFailed(cleanError(e)))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    load();
    if (!running) return;
    const t = window.setInterval(load, every);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, every]);

  const idle =
    !st || st.phase === "unsupported"
      ? "The private desktop needs the Clowder app on Windows."
      : st.phase === "running"
        ? (failed ?? "Loading the screen…")
        : st.phase === "starting"
          ? "Starting the private desktop…"
          : st.phase === "installing"
            ? `Setting up: ${st.step ?? "…"}`
            : st.phase === "stopped"
              ? "The private desktop is off. It starts on its own when an agent uses it."
              : "The private desktop isn't set up yet.";

  return (
    <div className={`overflow-hidden bg-black ${/\babsolute\b/.test(className) ? "" : "relative"} ${className}`}>
      {shot && running ? (
        <img src={shot} alt="Screen of the private desktop" className="absolute inset-0 size-full object-contain" />
      ) : (
        <div className="absolute inset-0 grid place-items-center p-3 text-center text-[11.5px] text-ink-tertiary">{idle}</div>
      )}
      {running && (
        <button
          type="button"
          onClick={load}
          title="Refresh the screen"
          aria-label="Refresh the screen"
          className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded-md bg-black/60 text-white/80 transition hover:text-white"
        >
          <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
        </button>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- controls */

const btn = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";

/** Settings → Desktops & browser → Private desktop on this computer. */
export function PrivateDesktopPanel() {
  const api = window.desktop?.privateDesktop;
  const st = usePrivateDesktop();
  const [busy, setBusy] = useState(false);

  if (!api) return <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">The private desktop is set up from the Clowder app on Windows.</p>;

  const act = (fn: () => Promise<void>, done?: string) => {
    setBusy(true);
    void fn()
      .then(() => done && toast(done))
      .catch((e: unknown) => toast(cleanError(e)))
      .finally(() => {
        setBusy(false);
        void refreshPrivate();
      });
  };

  const phase = st?.phase;
  const error = st?.error && (
    <p role="alert" className="text-[11.5px] leading-4 text-danger">
      {st.error}
    </p>
  );

  return (
    <div className="space-y-2.5 px-3.5 py-3">
      <p className="text-[12px] leading-5 text-ink-secondary">
        A Linux desktop that runs on this PC, just for agents. It can't see your files or drives, can't start Windows programs, and its agents have no admin rights. It uses
        about 2 GB of disk, and memory only while it's on.
      </p>

      {!st && <p className="text-[12px] text-ink-tertiary">Checking this PC…</p>}
      {phase === "unsupported" && <p className="text-[12px] text-ink-tertiary">Needs Windows. On other systems, use a cloud computer.</p>}

      {phase === "no-wsl" && (
        <>
          <p className="text-[12px] leading-5 text-ink-secondary">First turn on WSL, Windows' built-in Linux. Windows asks for admin approval, and usually a restart after.</p>
          <button type="button" className={btn} disabled={busy} onClick={() => act(() => api.installWsl(), "When WSL is installed, restart the PC, then come back here.")}>
            Turn on WSL
          </button>
          {error}
        </>
      )}

      {phase === "absent" && (
        <>
          <button type="button" className={btn} disabled={busy} onClick={() => act(() => api.setup())}>
            Set up the private desktop
          </button>
          <p className="text-[11.5px] text-ink-tertiary">Downloads Ubuntu and a light desktop. Takes a few minutes; you can keep working.</p>
          {error}
        </>
      )}

      {phase === "installing" && (
        <div className="space-y-1.5">
          <p className="flex items-center gap-2 text-[12px] text-ink">
            <Loader2 size={13} className="animate-spin text-accent" /> {st?.step ?? "Setting up"}…
          </p>
          {!!st?.log?.length && <p className="truncate font-mono text-[10.5px] text-ink-tertiary">{st.log[st.log.length - 1]}</p>}
        </div>
      )}

      {(phase === "stopped" || phase === "starting" || phase === "running") && (
        <>
          {phase !== "stopped" && <PrivateScreen every={5000} className="aspect-video w-full rounded-[10px] ring-1 ring-white/[0.07]" />}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-auto text-[12px] text-ink-secondary">
              {phase === "running" ? "On" : phase === "starting" ? "Starting…" : "Off. Starts on its own when an agent uses it."}
              {st?.size ? <span className="text-ink-tertiary"> · {gb(st.size)}</span> : null}
            </span>
            {phase === "stopped" ? (
              <button type="button" className={btn} disabled={busy} onClick={() => act(() => api.start())}>
                <Play size={12} /> Start
              </button>
            ) : (
              <button type="button" className={btn} disabled={busy || phase === "starting"} onClick={() => act(() => api.stop(), "Private desktop stopped")}>
                <Square size={11} /> Stop
              </button>
            )}
            <button
              type="button"
              className={`${btn} hover:text-[#ff9a93]`}
              disabled={busy || phase === "starting"}
              onClick={async () => {
                if (!(await confirmDialog({ title: "Remove the private desktop?", body: "Everything on it is deleted. Agents set to work there stop until you set it up again.", confirmLabel: "Remove desktop", danger: true }))) return;
                act(() => api.remove(), "Private desktop removed");
              }}
            >
              <Trash2 size={12} /> Remove
            </button>
          </div>
          {error}
        </>
      )}
    </div>
  );
}

/** Under "Where it works" when Private desktop is picked: what state it's in, and where to set it up. */
export function PrivateDesktopHint() {
  const st = usePrivateDesktop();
  if (!window.desktop?.privateDesktop) return <p className="text-[11.5px] text-ink-tertiary">Needs the Clowder desktop app on Windows.</p>;
  if (!st || st.phase === "stopped" || st.phase === "running" || st.phase === "starting") return null;
  return (
    <p className="text-[11.5px] leading-4 text-ink-tertiary">
      {st.phase === "installing" ? `Being set up: ${st.step ?? "…"}. ` : "Not set up on this PC yet. "}
      <button type="button" className="text-accent hover:underline" onClick={() => openSheet("settings", { section: "desktops" })}>
        {st.phase === "installing" ? "See progress" : "Set it up"}
      </button>
    </p>
  );
}
