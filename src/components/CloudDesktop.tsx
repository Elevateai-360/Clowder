import { useEffect, useMemo, useState } from "react";
import { Cloud, Copy, FolderDown, Laptop, Pause, Play, Plug, Server, Trash2 } from "lucide-react";
import { cloudKit } from "../lib/cloudKit";
import { RUN_ON_LABEL } from "../lib/devices";
import { formatAgo } from "../lib/schedule";
import { openSheet, toast } from "../state/actions";
import { useApp } from "../state/store";
import type { RunOn } from "../types";
import type { DeviceRow } from "../desktop";
import type { DbStatus } from "../host/protocol";

const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
const box = "rounded-[12px] bg-white/[0.03] ring-1 ring-white/[0.06]";
const btn = "flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";

const copy = (text: string, what = "Copied") =>
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast(what))
    .catch(() => undefined);

const clean = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong");

/* ------------------------------------------------------------ devices */

export function useDevices(): { list: DeviceRow[] | null; db: DbStatus | null; refresh: () => void } {
  const [list, setList] = useState<DeviceRow[] | null>(null);
  const [db, setDb] = useState<DbStatus | null>(null);
  const refresh = () => {
    void window.desktop?.device
      ?.list()
      .then(setList)
      .catch(() => setList([]));
    void window.desktop?.db?.status().then(setDb).catch(() => undefined);
  };
  useEffect(() => {
    refresh();
    const t = window.setInterval(refresh, 10_000);
    return () => window.clearInterval(t);
  }, []);
  return { list, db, refresh };
}

/** Settings → Devices: this computer, other desktops, cloud desktops, and setting one up. */
export function DevicesSection({
  Title,
  Group,
}: {
  Title: (p: { title: string; sub?: string }) => React.ReactElement;
  Group: (p: { title: string; children: React.ReactNode }) => React.ReactElement;
}) {
  const platform = window.desktop?.platform ?? "browser";
  const { list, db, refresh } = useDevices();
  const [setup, setSetup] = useState(false);
  const others = (list ?? []).filter((d) => !d.self);
  const connected = db?.phase === "online" || db?.phase === "connecting" || db?.phase === "offline";

  const act = (p: Promise<DeviceRow[]> | undefined, done?: string) =>
    void p
      ?.then(() => {
        refresh();
        if (done) toast(done);
      })
      .catch((e: unknown) => toast(clean(e)));

  return (
    <>
      <Title title="Devices" sub="Computers your agents can work on. They share one workspace through your database." />
      <Group title="This computer">
        <div className="flex items-center gap-3 px-3.5 py-3">
          <Laptop size={16} className="text-ink-tertiary" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] text-ink">{platform === "browser" ? "Browser preview" : `Desktop app · ${platform}`}</span>
            <span className="block truncate text-[11.5px] text-ink-tertiary">{navigator.userAgent.split(")")[0]?.replace("(", "") ?? ""}</span>
          </span>
          <span className="rounded-full bg-[#4ade80]/15 px-2 py-0.5 text-[11px] text-[#86efac]">Online</span>
        </div>
      </Group>

      <Group title="Other computers">
        {!window.desktop?.device ? (
          <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">Cloud desktops are set up from the desktop app.</p>
        ) : !connected ? (
          <div className="space-y-2 px-3.5 py-3">
            <p className="text-[12.5px] text-ink">A cloud desktop shares this workspace through your Postgres database.</p>
            <p className="text-[11.5px] text-ink-tertiary">Connect one first (it's the same database other computers use), then come back here.</p>
            <button type="button" className={btn} onClick={() => openSheet("settings", { section: "database" })}>
              Connect a database
            </button>
          </div>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            {others.length === 0 && <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">No other computers yet.</p>}
            {others.map((d) => (
              <DeviceItem
                key={d.id}
                d={d}
                onPause={() => act(window.desktop!.device!.set(d.id, { paused: !d.paused }), d.paused ? `${d.name} resumed` : `${d.name} paused`)}
                onDisconnect={() => {
                  if (window.confirm(`Disconnect ${d.name}? It stops working on this workspace right away. To use it again, remove it here and set it up again.`))
                    act(window.desktop!.device!.set(d.id, { revoked: true }), `${d.name} disconnected`);
                }}
                onRemove={() => act(window.desktop!.device!.remove(d.id), `${d.name} removed`)}
              />
            ))}
            <div className="px-3.5 py-3">
              {setup ? (
                <SetupWizard existing={list ?? []} onClose={() => setSetup(false)} onRefresh={refresh} />
              ) : (
                <button type="button" className={btn} onClick={() => setSetup(true)}>
                  <Cloud size={13} /> Set up a cloud desktop
                </button>
              )}
            </div>
          </div>
        )}
      </Group>
    </>
  );
}

function DeviceItem({ d, onPause, onDisconnect, onRemove }: { d: DeviceRow; onPause: () => void; onDisconnect: () => void; onRemove: () => void }) {
  const status = d.revoked ? "Disconnected" : d.paused ? "Paused" : d.online ? `Online${d.info.running ? ` · running ${d.info.running}` : ""}` : `Offline · seen ${formatAgo(d.lastSeen)}`;
  const tone = d.revoked ? "text-danger" : d.paused ? "text-[#f5c46b]" : d.online ? "text-[#86efac]" : "text-ink-tertiary";
  return (
    <div className="flex items-start gap-3 px-3.5 py-3">
      {d.kind === "cloud" ? <Cloud size={16} className="mt-0.5 text-accent" /> : <Laptop size={16} className="mt-0.5 text-ink-tertiary" />}
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] text-ink">
          {d.name}{" "}
          <span className="text-[11px] text-ink-tertiary">
            · {d.kind === "cloud" ? "Cloud desktop" : "Desktop"}
            {d.appVersion ? ` · ${d.appVersion}` : ""}
          </span>
        </span>
        <span className={`block text-[11.5px] ${tone}`}>{status}</span>
        {d.kind === "cloud" && d.appVersion && d.appVersion !== APP_VERSION && !d.revoked && (
          <span className="block text-[11px] text-[#f5c46b]">
            Runs {d.appVersion}; this computer has {APP_VERSION}. Set CLOWDER_VERSION={APP_VERSION} in its Dockerfile and deploy again.
          </span>
        )}
        {d.kind === "cloud" && (
          <span className="mt-0.5 block text-[11px] text-ink-tertiary">
            {d.info.accounts?.length ? `Model accounts: ${d.info.accounts.join(", ")}` : "No model accounts yet — add CLOWDER_KEY_… settings on the host"}
            {d.info.publicUrl ? ` · ${d.info.publicUrl}` : ""}
          </span>
        )}
      </span>
      {!d.revoked && (
        <>
          <button type="button" className={btn} onClick={onPause}>
            {d.paused ? <Play size={12} /> : <Pause size={12} />} {d.paused ? "Resume" : "Pause"}
          </button>
          <button type="button" className="h-8 px-2 text-[12px] text-ink-tertiary hover:text-danger" onClick={onDisconnect}>
            Disconnect
          </button>
        </>
      )}
      {(d.revoked || !d.online) && (
        <button type="button" title="Remove from the list" aria-label={`Remove ${d.name}`} className="grid size-8 place-items-center rounded-[8px] text-ink-tertiary hover:bg-white/[0.06] hover:text-danger" onClick={onRemove}>
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- wizard */

type Host = "fly" | "railway" | "server";

function envName(raw: string): string {
  return "CLOWDER_KEY_" + raw.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

function SetupWizard({ existing, onClose, onRefresh }: { existing: DeviceRow[]; onClose: () => void; onRefresh: () => void }) {
  const connections = useApp((s) => s.connections);
  const apps = useApp((s) => s.apps);
  const [name, setName] = useState("Cloud desktop");
  const [host, setHost] = useState<Host>("fly");
  const [appName, setAppName] = useState("my-clowder");
  const [id] = useState(() => `cloud-${Math.random().toString(36).slice(2, 10)}`);
  const joined = existing.find((d) => d.id === id);

  useEffect(() => {
    if (joined?.online) return;
    const t = window.setInterval(onRefresh, 5_000);
    return () => window.clearInterval(t);
  }, [joined?.online, onRefresh]);

  // which key settings it needs: one per model account (by kind when that's unambiguous)
  const keys = useMemo(() => {
    const real = connections.filter((c) => c.enabled && c.kind !== "demo");
    const byKind = new Map<string, number>();
    for (const c of real) byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
    const out = real.map((c) => ({ name: byKind.get(c.kind) === 1 ? envName(c.kind) : envName(c.id), label: `${c.name} key` }));
    if (apps.some((a) => a.id === "composio" && a.connected)) out.push({ name: "CLOWDER_KEY_COMPOSIO", label: "Composio key (connected apps)" });
    return out;
  }, [connections, apps]);

  const publicUrl = host === "fly" ? `https://${appName}.fly.dev` : host === "railway" ? "https://<your-app>.up.railway.app" : "https://<your-server's-address>";
  const vars: { name: string; value: string; secret?: boolean; note: string }[] = [
    { name: "CLOWDER_DATABASE_URL", value: "postgres://…", secret: true, note: "Your connection string — the same one you entered on this computer. Paste it yourself; Clowder never shows it." },
    { name: "CLOWDER_DEVICE_ID", value: id, note: "So this screen recognises it" },
    { name: "CLOWDER_DEVICE_NAME", value: name, note: "Shown in Devices" },
    ...keys.map((k) => ({ name: k.name, value: "…", secret: true, note: k.label })),
    { name: "CLOWDER_ALLOW", value: "", note: "Optional: actions it may take without your approval, e.g. browser.act,files.write (empty: it only reads and writes its own notes)" },
    { name: "CLOWDER_PUBLIC_URL", value: publicUrl, note: "Optional: its public address, for webhooks and the Bot API" },
  ];
  const quote = (v: { name: string; value: string; secret?: boolean }) => `${v.name}="${v.secret ? "<paste>" : v.value}"`;
  const [folder, setFolder] = useState<string | null>(null);
  const save = () => {
    const files = cloudKit({ version: APP_VERSION, deviceId: id, name, appName, keys, publicUrl });
    void window.desktop?.cloud
      ?.saveKit(files)
      .then((dir) => {
        if (dir) {
          setFolder(dir);
          toast("Setup files saved");
        }
      })
      .catch((e: unknown) => toast(clean(e)));
  };
  const cd = `cd "${folder ?? "<the clowder-cloud folder>"}"`;
  const secretNames = vars.filter((v) => v.secret);

  const steps: Record<Host, { title: string; commands?: string; text?: string[] }[]> = {
    fly: [
      { title: "Install flyctl and sign in", text: ["Get it from fly.io/docs/flyctl/install, then run: fly auth login"] },
      {
        title: "Create the app from the setup folder",
        commands: `${cd}\nfly launch --copy-config --no-deploy --name ${appName}\nfly volumes create clowder_data --size 1 --app ${appName}`,
      },
      { title: "Add its secrets", commands: `fly secrets set --app ${appName} \\\n  ${secretNames.map(quote).join(" \\\n  ")}` },
      { title: "Start it", commands: `fly deploy --app ${appName}` },
    ],
    railway: [
      { title: "Install the Railway CLI and sign in", text: ["Get it from docs.railway.com/guides/cli, then run: railway login"] },
      { title: "Deploy the setup folder", commands: `${cd}\nrailway init\nrailway up` },
      {
        title: "In the Railway dashboard",
        text: [
          "Add a Volume mounted at /data (keeps memory and the local cache between restarts).",
          "Variables: add every setting from .env.example, with your real values.",
          "Settings → Networking → Generate domain; use it for CLOWDER_PUBLIC_URL.",
        ],
      },
    ],
    server: [
      { title: "Copy the setup folder to a server with Docker, then", commands: `${cd}\ncp .env.example .env` },
      { title: "Fill in every <paste> in .env, then start it", commands: "docker compose up -d --build" },
      { title: "For webhooks from the internet", text: ["Put it behind HTTPS (e.g. Caddy or a Cloudflare Tunnel) pointing at port 8080, and set CLOWDER_PUBLIC_URL to that address."] },
    ],
  };

  return (
    <div className={`${box} space-y-4 p-4`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[14px] font-semibold text-ink">Set up a cloud desktop</p>
          <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">
            The same Clowder, running on a small always-on server (about $5–7 a month; it needs 1 GB of memory). It runs routines and tasks while this computer sleeps, using the agents, memory and settings in your database. Keys stay on that server — they never pass through this app or the database.
          </p>
        </div>
        <button type="button" onClick={onClose} className="text-[12px] text-ink-tertiary hover:text-ink">
          Close
        </button>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-ink-secondary">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} className="h-8 w-full rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]" />
        </label>
        {host === "fly" && (
          <label className="block">
            <span className="mb-1 block text-[11.5px] text-ink-secondary">Fly app name</span>
            <input
              value={appName}
              onChange={(e) => setAppName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40))}
              className="h-8 w-full rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]"
            />
          </label>
        )}
      </div>

      <div className="inline-flex rounded-[9px] bg-white/[0.05] p-0.5">
        {(
          [
            ["fly", "Fly.io"],
            ["railway", "Railway"],
            ["server", "Your own server"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={host === k}
            onClick={() => setHost(k)}
            className={`flex h-7 items-center gap-1.5 rounded-[7px] px-3 text-[12px] ${host === k ? "bg-white/[0.12] text-ink" : "text-ink-secondary hover:text-ink"}`}
          >
            {k === "server" ? <Server size={12} /> : <Cloud size={12} />} {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={save} disabled={!window.desktop?.cloud}>
          <FolderDown size={13} /> {folder ? "Save again" : "Save setup files"}
        </button>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-tertiary" title={folder ?? undefined}>
          {folder ? `Saved to ${folder}` : "A Dockerfile, configs for each host and a settings template — no secrets inside."}
        </span>
      </div>

      <ol className="space-y-3">
        {steps[host].map((s, i) => (
          <li key={s.title} className="space-y-1.5">
            <p className="text-[12.5px] text-ink">
              <span className="mr-1.5 inline-grid size-5 place-items-center rounded-full bg-white/[0.08] text-[11px]">{i + 1}</span>
              {s.title}
            </p>
            {s.text?.map((t) => (
              <p key={t} className="pl-6 text-[11.5px] leading-4 text-ink-tertiary">
                {t}
              </p>
            ))}
            {s.commands && (
              <div className="relative ml-6">
                <pre className="overflow-x-auto rounded-[8px] bg-black/35 px-3 py-2 pr-10 font-mono text-[11.5px] leading-5 text-ink-secondary">{s.commands}</pre>
                <button type="button" aria-label="Copy" onClick={() => copy(s.commands!, "Copied")} className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.08] hover:text-ink">
                  <Copy size={12} />
                </button>
              </div>
            )}
          </li>
        ))}
      </ol>

      <div className="space-y-1 rounded-[10px] bg-white/[0.03] p-3">
        <p className="text-[12px] text-ink">What each setting is</p>
        {vars.map((v) => (
          <p key={v.name} className="text-[11.5px] leading-4 text-ink-tertiary">
            <code className="text-ink-secondary">{v.name}</code> — {v.note}
          </p>
        ))}
        <p className="pt-1 text-[11px] leading-4 text-ink-tertiary">
          Where <code>&lt;paste&gt;</code> appears, paste the value yourself on the host. Actions that would ask for your approval are declined on the cloud desktop (nobody is there to click Approve); the agent says what it wanted to do instead.
        </p>
      </div>

      <div className={`flex items-center gap-2 rounded-[10px] px-3 py-2.5 text-[12.5px] ${joined?.online ? "bg-[#3ecf8e]/12 text-[#7ee2b8]" : "bg-white/[0.04] text-ink-secondary"}`}>
        <Plug size={14} />
        {joined?.online ? `${joined.name} is connected. Choose "Cloud desktop" or "Whichever is awake" on any automation or task.` : "Waiting for it to check in… (this updates by itself)"}
      </div>
    </div>
  );
}

/* --------------------------------------------------- where a job runs */

export function RunOnPicker({ value, onChange }: { value: RunOn; onChange: (v: RunOn) => void }) {
  const [hasCloud, setHasCloud] = useState<boolean | null>(null);
  useEffect(() => {
    void window.desktop?.device
      ?.list()
      .then((l) => setHasCloud(l.some((d) => d.kind === "cloud" && !d.revoked)))
      .catch(() => setHasCloud(false));
  }, []);
  const hint =
    value === "any"
      ? "This computer when it's on; the cloud desktop takes over while it's off."
      : value === "pc"
        ? "Only on a desktop — for jobs that need this computer's screen, files or logins."
        : "Only on the cloud desktop, even while this computer is on.";
  return (
    <div>
      <div className="inline-flex rounded-[9px] bg-white/[0.05] p-0.5">
        {(["any", "pc", "cloud"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)} className={`h-7 rounded-[7px] px-3 text-[12px] ${value === k ? "bg-white/[0.12] text-ink" : "text-ink-secondary hover:text-ink"}`}>
            {RUN_ON_LABEL[k]}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[11.5px] text-ink-tertiary">{hint}</p>
      {value !== "pc" && hasCloud === false && (
        <p className="mt-1 text-[11.5px] text-[#f5c46b]">
          No cloud desktop is connected yet{value === "cloud" ? ", so this won't run until one is" : ""} —{" "}
          <button type="button" className="underline" onClick={() => openSheet("settings", { section: "devices" })}>
            set one up in Settings → Devices
          </button>
          .
        </p>
      )}
    </div>
  );
}

/* ----------------------------------------------- the cloud's own screen */

/** What a cloud desktop shows (nobody looks at it; it's for screenshots and debugging). */
export function WorkerScreen() {
  const bots = useApp((s) => s.bots.length);
  const automations = useApp((s) => s.automations.filter((a) => a.enabled).length);
  const running = useApp((s) => Object.values(s.running).filter(Boolean).length);
  return (
    <div className="grid h-screen place-items-center bg-surface text-ink">
      <div className="text-center">
        <Cloud size={28} className="mx-auto text-accent" />
        <p className="mt-3 text-[16px] font-semibold">Clowder cloud desktop</p>
        <p className="mt-1 text-[12.5px] text-ink-tertiary">
          {bots} agents · {automations} automations on · {running} running now
        </p>
      </div>
    </div>
  );
}
