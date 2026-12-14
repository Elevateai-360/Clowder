import { useEffect, useState, useSyncExternalStore } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { Cloud, Loader2, Play, Plus, RefreshCw, Square, Trash2 } from "lucide-react";
import type { OrgoComputer, OrgoSize, OrgoStatus } from "../desktop";
import { openSheet, toast } from "../state/actions";
import { useApp } from "../state/store";

import { Select } from "./Select";
/* ------------------------------------------------------------ shared status */

let status: OrgoStatus | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

/** Fetch the Orgo account and its computers again (shared by every view). */
export function refreshOrgo(): Promise<void> {
  const api = window.desktop?.orgo;
  if (!api) return Promise.resolve();
  loading ??= api
    .status()
    .then((s) => {
      status = s;
      emit();
    })
    .catch(() => undefined)
    .finally(() => {
      loading = null;
    });
  return loading;
}

const BUSY = new Set(["creating", "starting", "stopping", "restarting", "suspending", "resuming", "updating"]);

/** The Orgo account and computers; refreshes while any computer is changing state. */
export function useOrgo(): OrgoStatus | null {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );
  const changing = !!value?.computers.some((c) => BUSY.has(c.status));
  useEffect(() => {
    if (!status) void refreshOrgo();
  }, []);
  useEffect(() => {
    if (!changing) return;
    const t = window.setInterval(() => void refreshOrgo(), 4000);
    return () => window.clearInterval(t);
  }, [changing]);
  return value;
}

export function statusLabel(s: string): { text: string; tone: string } {
  if (s === "running") return { text: "Running", tone: "text-[#86efac] bg-[#4ade80]/15" };
  if (s === "frozen" || s === "stopped" || s === "suspended") return { text: s === "suspended" ? "Asleep" : "Stopped", tone: "text-ink-secondary bg-white/[0.07]" };
  if (s === "error") return { text: "Error", tone: "text-danger bg-danger/15" };
  if (BUSY.has(s)) return { text: `${s[0]!.toUpperCase()}${s.slice(1)}…`, tone: "text-[#f5c46b] bg-[#f5c46b]/15" };
  return { text: s, tone: "text-ink-tertiary bg-white/[0.05]" };
}

/* ----------------------------------------------------------------- screen */

/** A recent screenshot of a cloud computer; refreshes on its own every `every` ms while running. */
export function CloudScreen({ computer, every = 15000, className = "" }: { computer: OrgoComputer; every?: number; className?: string }) {
  const [shot, setShot] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = computer.status === "running";

  const load = () => {
    if (!running || !window.desktop?.orgo) return;
    setBusy(true);
    void window.desktop.orgo
      .screenshot(computer.id)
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
  }, [computer.id, running, every]);

  return (
    // positioned by the caller when it passes absolute (the Screen tab); relative otherwise
    <div className={`overflow-hidden bg-black ${/\babsolute\b/.test(className) ? "" : "relative"} ${className}`}>
      {shot && running ? (
        <img src={shot} alt={`Screen of ${computer.name}`} className="absolute inset-0 size-full object-contain" />
      ) : (
        <div className="absolute inset-0 grid place-items-center p-3 text-center text-[11.5px] text-ink-tertiary">
          {!running ? `${computer.name} is ${statusLabel(computer.status).text.toLowerCase().replace("…", "")}.` : failed ?? "Loading the screen…"}
        </div>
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

/* ----------------------------------------------------------- devices panel */

const btn = "inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const SIZES: { id: OrgoSize; label: string }[] = [
  { id: "small", label: "Small · 1 CPU, 4 GB" },
  { id: "medium", label: "Medium · 2 CPU, 8 GB" },
  { id: "large", label: "Large · 4 CPU, 16 GB" },
];

/** Settings → Devices → Other computers: cloud computers on the user's own Orgo account. */
export function OrgoComputers() {
  const api = window.desktop?.orgo;
  const orgo = useOrgo();
  const bots = useApp((s) => s.bots);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [size, setSize] = useState<OrgoSize>("medium");

  if (!api) return <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">Cloud computers are set up from the desktop app.</p>;

  const run = (label: string, task: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    setError(null);
    void task()
      .then(() => {
        if (done) toast(done);
        return refreshOrgo();
      })
      .catch((e: unknown) => setError(cleanError(e)))
      .finally(() => setBusy(null));
  };

  if (!orgo)
    return (
      <p className="flex items-center gap-2 px-3.5 py-3 text-[12px] text-ink-tertiary">
        <Loader2 size={12} className="animate-spin" /> Checking your Orgo account…
      </p>
    );

  if (!orgo.connected)
    return (
      <div className="space-y-2.5 px-3.5 py-3">
        <p className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
          <Cloud size={14} className="text-accent" /> Cloud computers from Orgo
        </p>
        <p className="text-[12px] leading-5 text-ink-secondary">
          A Linux desktop in the cloud that your agents can see and use, so your own computer stays untouched. It runs on your own Orgo account; the free plan includes one computer.
        </p>
        <p className="text-[11.5px] leading-4 text-ink-tertiary">
          Get an API key at <span className="select-all text-ink-secondary">orgo.ai</span> → Settings → API keys. It's stored encrypted on this computer and only sent to Orgo.
        </p>
        <div className="flex gap-1.5">
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="sk_live_…"
            aria-label="Orgo API key"
            className="h-8 min-w-0 flex-1 rounded-[8px] bg-field px-2.5 font-mono text-[12px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25"
          />
          <button
            type="button"
            className={btn}
            disabled={!key.trim() || !!busy}
            onClick={() =>
              run(
                "connect",
                async () => {
                  await api.setKey(key.trim());
                  setKey("");
                },
                "Orgo connected",
              )
            }
          >
            {busy === "connect" ? <Loader2 size={12} className="animate-spin" /> : null} Connect
          </button>
        </div>
        {error && (
          <p role="alert" className="text-[11.5px] text-danger">
            {error}
          </p>
        )}
      </div>
    );

  const usedBy = (id: string) => bots.filter((b) => b.cloudComputerId === id && b.workplace === "cloud").map((b) => b.name);

  return (
    <div className="divide-y divide-white/[0.05]">
      <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
        <Cloud size={14} className="text-accent" />
        <span className="text-[12.5px] font-medium text-ink">Orgo</span>
        <span className="text-[11.5px] text-ink-tertiary">{orgo.plan ? `${orgo.plan[0]!.toUpperCase()}${orgo.plan.slice(1)} plan` : "Connected"}</span>
        {orgo.workspaces.length > 1 && (
          <Select
            value={orgo.workspaceId ?? ""}
            onChange={(e) => run("workspace", () => api.setWorkspace(e.target.value))}
            aria-label="Orgo workspace"
            className="h-7 rounded-[7px] bg-field px-2 text-[11.5px] text-ink ring-1 ring-white/[0.08]"
          >
            {orgo.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        )}
        <button type="button" className="ml-auto text-[11.5px] text-ink-tertiary hover:text-ink" onClick={() => void refreshOrgo()}>
          Refresh
        </button>
        <button
          type="button"
          className="text-[11.5px] text-ink-tertiary hover:text-danger"
          onClick={async () => {
            if (await confirmDialog({ title: "Disconnect your Orgo account?", body: "Your computers keep existing on Orgo; agents just can't use them until you connect again.", confirmLabel: "Disconnect", danger: true }))
              run("disconnect", () => api.removeKey(), "Orgo disconnected");
          }}
        >
          Disconnect
        </button>
      </div>

      {orgo.error && (
        <p role="alert" className="px-3.5 py-2.5 text-[11.5px] text-danger">
          {orgo.error}
        </p>
      )}

      {orgo.computers.length === 0 && !orgo.error && <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">No computers yet. Make one below.</p>}

      {orgo.computers.map((c) => {
        const st = statusLabel(c.status);
        const users = usedBy(c.id);
        const stopped = c.status === "frozen" || c.status === "stopped" || c.status === "suspended";
        return (
          <div key={c.id} className="flex items-center gap-3 px-3.5 py-3">
            <CloudScreen computer={c} every={30000} className="aspect-[16/9] w-[120px] shrink-0 rounded-[7px] ring-1 ring-white/[0.08]" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-[13px] text-ink">{c.name}</span>
                <span className={`rounded-full px-2 py-0.5 text-[10.5px] ${st.tone}`}>{st.text}</span>
              </span>
              <span className="block text-[11.5px] text-ink-tertiary">
                {c.os === "linux" ? "Linux" : c.os} · {c.cpu} CPU, {c.ram} GB
              </span>
              <span className="block truncate text-[11.5px] text-ink-tertiary">{users.length ? `Used by ${users.join(", ")}` : "No agent uses it yet. Pick it in an agent's Screen tab."}</span>
            </span>
            <span className="flex shrink-0 gap-1">
              {stopped ? (
                <button type="button" className={btn} disabled={!!busy} onClick={() => run(`start-${c.id}`, () => api.action(c.id, "start"), `Starting ${c.name}`)}>
                  <Play size={11} /> Start
                </button>
              ) : c.status === "running" ? (
                <button type="button" className={btn} disabled={!!busy} onClick={() => run(`stop-${c.id}`, () => api.action(c.id, "stop"), `Stopping ${c.name}`)}>
                  <Square size={11} /> Stop
                </button>
              ) : null}
              <button
                type="button"
                title="Delete this computer"
                aria-label={`Delete ${c.name}`}
                className={`${btn} hover:text-danger`}
                disabled={!!busy}
                onClick={async () => {
                  if (await confirmDialog({ title: `Delete ${c.name}?`, body: "Everything on it is erased, and this can't be undone.", confirmLabel: "Delete computer", danger: true })) run(`delete-${c.id}`, () => api.action(c.id, "delete"), `${c.name} deleted`);
                }}
              >
                <Trash2 size={11} />
              </button>
            </span>
          </div>
        );
      })}

      <div className="space-y-2 px-3.5 py-3">
        {creating ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Name (optional)"
                aria-label="Computer name"
                maxLength={80}
                className="h-8 min-w-0 flex-1 rounded-[8px] bg-field px-2.5 text-[12px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25"
              />
              <Select value={size} onChange={(e) => setSize(e.target.value as OrgoSize)} aria-label="Size" className="h-8 rounded-[8px] bg-field px-2 text-[12px] text-ink ring-1 ring-white/[0.08]">
                {SIZES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                className={btn}
                disabled={!!busy}
                onClick={() =>
                  run("create", async () => {
                    const made = await api.create({ name: name.trim() || undefined, size });
                    setCreating(false);
                    setName("");
                    toast(`${made.name} is being set up`);
                  })
                }
              >
                {busy === "create" ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Create
              </button>
              <button type="button" className="h-7 px-2 text-[11.5px] text-ink-tertiary hover:text-ink" onClick={() => setCreating(false)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button type="button" className={btn} disabled={!!busy} onClick={() => setCreating(true)}>
            <Plus size={12} /> New cloud computer
          </button>
        )}
        {error && (
          <p role="alert" className="text-[11.5px] text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** Screen tab: which cloud computer this agent works on. */
export function CloudComputerPicker({ value, onChange }: { value?: string; onChange: (id: string) => void }) {
  const orgo = useOrgo();
  if (!window.desktop?.orgo) return <p className="text-[11.5px] text-ink-tertiary">Needs the Clowder desktop app.</p>;
  if (!orgo) return <p className="text-[11.5px] text-ink-tertiary">Checking your Orgo account…</p>;
  if (!orgo.connected || !orgo.computers.length)
    return (
      <div className="space-y-1.5">
        <p className="text-[11.5px] text-ink-tertiary">{!orgo.connected ? "Connect your Orgo account first." : "Your Orgo account has no computers yet."}</p>
        <button type="button" className={btn} onClick={() => openSheet("settings", { section: "devices" })}>
          Open Devices
        </button>
      </div>
    );
  return (
    <label className="flex items-center gap-2 text-[12px] text-ink-secondary">
      Computer
      <Select value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="h-7 min-w-0 flex-1 rounded-[7px] bg-field px-2 text-[12px] text-ink ring-1 ring-white/[0.08]">
        <option value="" disabled>
          Pick a computer
        </option>
        {orgo.computers.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({statusLabel(c.status).text.replace("…", "")})
          </option>
        ))}
      </Select>
    </label>
  );
}
