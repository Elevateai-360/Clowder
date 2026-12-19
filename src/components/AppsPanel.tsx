import { useDialogEscape } from "../hooks";
import { useEffect, useMemo, useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { AlertTriangle, Check, ChevronDown, ChevronRight, ExternalLink, KeyRound, Loader2, RefreshCw, Search, Server, X } from "lucide-react";
import type { AppsStatus } from "../host/composio";
import { closeSheet, toast } from "../state/actions";
import { useApp } from "../state/store";
import type { AppIntegration } from "../types";
import { McpPlugins } from "./McpPlugins";

export function AppsPanel() {
  const apps = useApp((s) => s.apps);
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState("All");
  const [view, setView] = useState<"browse" | "connected" | "mcp">("browse");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [spin, setSpin] = useState(false);
  const broker = window.desktop?.apps;
  const [status, setStatus] = useState<AppsStatus | null>(null);
  // the app someone clicked before the one-time setup; it connects as soon as setup is done
  const [pending, setPending] = useState<AppIntegration | null>(null);

  useEffect(() => {
    if (!broker) return;
    void broker.status().then(setStatus);
    void broker.refresh().then(setStatus);
    return broker.onStatus(setStatus);
  }, [broker]);

  const dialog = useDialogEscape(closeSheet);

  // Composio is the broker itself, not an app to connect
  const listed = useMemo(() => apps.filter((a) => a.id !== "composio"), [apps]);
  const categories = useMemo(() => [...new Set(listed.map((a) => a.category))], [listed]);
  const q = query.trim().toLowerCase();
  const matches = (a: AppIntegration) => (!q || `${a.name} ${a.description}`.toLowerCase().includes(q)) && (chip === "All" || a.category === chip);

  const busy = (id: string) => !!status?.connecting.includes(id);

  const toggle = async (app: AppIntegration) => {
    if (!broker) return toast("Connecting apps needs the desktop app");
    if (!status?.configured) {
      setPending(app);
      const setup = dialog.current?.querySelector<HTMLDetailsElement>("#apps-setup");
      if (setup) {
        setup.open = true;
        setup.scrollIntoView({ block: "nearest" });
        setup.querySelector("input")?.focus();
      }
      return toast(`One-time setup first (about 2 minutes), then Clowder connects ${app.name}`);
    }
    if (busy(app.id)) return void broker.cancel(app.id);
    try {
      if (app.connected) {
        setStatus(await broker.disconnect(app.id));
        toast(`${app.name} disconnected`);
      } else {
        toast(`Sign in to ${app.name} in your browser`);
        const next = await broker.connect(app.id);
        setStatus(next);
        if (next.accounts.some((a) => a.appId === app.id)) toast(`${app.name} connected`);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
    }
  };

  useEffect(() => {
    if (!status?.configured || !pending) return;
    const app = pending;
    setPending(null);
    void toggle(app);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.configured, pending]);

  const sections: { title: string; items: AppIntegration[] }[] =
    view === "connected"
      ? [{ title: "Connected", items: listed.filter((a) => a.connected && matches(a)) }]
      : q || chip !== "All"
        ? [{ title: chip === "All" ? "Results" : chip, items: listed.filter(matches) }]
        : [{ title: "Suggested for you", items: listed.filter((a) => a.suggested) }, ...categories.map((c) => ({ title: c, items: listed.filter((a) => a.category === c) }))];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close" onClick={closeSheet} className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]" />
      <div ref={dialog} role="dialog" aria-modal="true" aria-label="Apps" className="apps-dialog relative flex h-[min(780px,86vh)] w-full max-w-[820px] animate-pop-in flex-col overflow-hidden rounded-[18px] border border-white/[0.08] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]">
        <header className="px-4 pb-4 pt-5 sm:px-6">
          <div className="flex items-start gap-2 sm:gap-3">
            <div className="flex-1">
              <h2 className="text-[20px] font-semibold text-ink">Apps</h2>
              <p className="mt-0.5 hidden text-[12.5px] text-ink-secondary sm:block">Connect an app or your own MCP server once. Then choose which agents may use it.</p>
            </div>
            <button type="button" aria-pressed={view === "connected"} onClick={() => { setChip("All"); setView(view === "connected" ? "browse" : "connected"); }} className={`flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] transition ${view === "connected" ? "bg-white/[0.1] text-ink" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"}`}>
              Connected · {listed.filter((a) => a.connected).length} <ChevronRight size={13} />
            </button>
            <button type="button" aria-label="Refresh" onClick={() => { setSpin(true); void (broker ? broker.refresh().then(setStatus) : Promise.resolve()).finally(() => setSpin(false)); }} className="grid size-8 place-items-center rounded-full text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              <RefreshCw size={14} className={spin ? "animate-spin" : ""} />
            </button>
            <button type="button" aria-label="Close apps" onClick={closeSheet} className="grid size-8 place-items-center rounded-full text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              <X size={16} />
            </button>
          </div>
          <AppConnectionSetup status={status} onStatus={setStatus} pending={pending?.name} />
          <label className="mt-3 flex h-10 items-center gap-2.5 rounded-[12px] bg-field px-3.5 text-ink-tertiary ring-1 ring-white/10 transition focus-within:ring-accent">
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search apps" aria-label="Search apps" className="w-full bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-tertiary" />
          </label>
          <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1 [&>button]:shrink-0 sm:flex-wrap">
            {["All", ...categories].map((c) => (
              <button key={c} type="button" onClick={() => { setChip(c); setView("browse"); }} aria-pressed={chip === c && view === "browse"} className={`rounded-full px-3 py-1 text-[12px] transition ${chip === c && view === "browse" ? "bg-white text-black" : "bg-white/[0.06] text-ink-secondary hover:bg-white/[0.1] hover:text-ink"}`}>
                {c}
              </button>
            ))}
            <button type="button" onClick={() => setView("mcp")} aria-pressed={view === "mcp"} className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] transition ${view === "mcp" ? "bg-white text-black" : "bg-white/[0.06] text-ink-secondary hover:bg-white/[0.1] hover:text-ink"}`}>
              <Server size={12} /> MCP plugins
            </button>
          </div>
        </header>

        <div key={view + chip} className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pb-6 sm:px-6">
          {view === "mcp" ? (
            <McpPlugins />
          ) : (
            sections.map((section) => {
              const open = expanded[section.title] || section.items.length <= 6 || section.title === "Results";
              const shown = open ? section.items : section.items.slice(0, 6);
              return (
                <section key={section.title} className="mt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-[13.5px] font-semibold text-ink">{section.title}</h3>
                    {section.items.length > 6 && (
                      <button type="button" onClick={() => setExpanded((e) => ({ ...e, [section.title]: !open }))} className="flex items-center gap-1 text-[12px] text-ink-secondary hover:text-ink">
                        {open ? "Show less" : "View all"} <ChevronDown size={12} className={open ? "rotate-180" : ""} />
                      </button>
                    )}
                  </div>
                  {shown.length === 0 ? (
                    <p className="py-4 text-[12.5px] text-ink-tertiary">{view === "connected" ? "No apps connected yet." : `No apps match “${query}”.`}</p>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {shown.map((app, i) => (
                        <div key={app.id} className="flex min-w-0 animate-rise-in items-center gap-3 rounded-[14px] bg-card p-3 ring-1 ring-white/[0.08] transition hover:ring-accent/30" style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}>
                          <span style={{ background: app.tint }} className="grid size-9 shrink-0 place-items-center rounded-[10px] text-[12px] font-bold text-[#14171c]">
                            {app.glyph}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13.5px] font-medium text-ink">{app.name}</span>
                            <span title={app.description} className="line-clamp-2 text-[12px] leading-4 text-ink-secondary">{app.description}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void toggle(app)}
                            aria-pressed={app.connected}
                            title={busy(app.id) ? "Waiting for you to finish signing in. Click to cancel" : app.connected ? `Disconnect ${app.name}` : `Sign in to ${app.name}`}
                            className={`group flex h-8 shrink-0 items-center gap-1 rounded-full px-3.5 text-[12.5px] font-medium transition ${
                              busy(app.id)
                                ? "bg-accent/15 text-accent ring-1 ring-accent/30"
                                : app.connected
                                  ? "bg-[#14301f] text-[#8ff0b4] ring-1 ring-[#1f6b46] hover:bg-[#ff6b62]/12 hover:text-[#ff8a83] hover:ring-[#ff6b62]/30"
                                  : "bg-white/[0.08] text-ink hover:bg-white/[0.13]"
                            }`}
                          >
                            {busy(app.id) ? (
                              <>
                                <Loader2 size={12} className="animate-spin" /> Signing in...
                              </>
                            ) : app.connected ? (
                              <>
                                <Check size={12} strokeWidth={3} className="group-hover:hidden" />
                                <span className="group-hover:hidden">Connected</span>
                                <span className="hidden group-hover:inline">Disconnect</span>
                              </>
                            ) : (
                              "Connect"
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })
          )}
          <p className="mt-6 text-[11px] leading-4 text-ink-tertiary">
            Apps sign in through Composio in your browser, so Clowder never sees your passwords. Agents use connected apps through Composio's tools and ask before each use unless you allow it in Settings, Permissions.
          </p>
        </div>
      </div>
    </div>
  );
}

/** The Composio key: entered once, kept in the main process, never shown again. */
export function AppConnectionSetup({ status, onStatus, pending }: { status: AppsStatus | null; onStatus: (s: AppsStatus) => void; pending?: string }) {
  const broker = window.desktop?.apps;
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!broker) {
    return <p className="mt-3 rounded-[10px] bg-white/[0.04] px-3 py-2 text-[12px] text-ink-tertiary">Connecting apps needs the desktop app.</p>;
  }
  if (status?.configured) {
    return (
      <div className="mt-3 flex items-center gap-2.5 rounded-[10px] bg-white/[0.04] px-3 py-2 text-[12px] ring-1 ring-white/[0.05]">
        <span className="grid size-6 place-items-center rounded-[7px] bg-[#3b82f6] text-[11px] font-bold text-black/80">C</span>
        <span className="flex-1 text-ink-secondary">
          Signing in through <b className="font-medium text-ink">Composio{status.mode === "connect" ? " Connect" : ""}</b>
          <span className="ml-1 text-ink-tertiary">· ask an agent for a connection card in chat</span>
          {status.error && (
            <span className="ml-2 inline-flex items-center gap-1 text-[#ff8a80]">
              <AlertTriangle size={12} /> {status.error}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={async () => {
            if (!(await confirmDialog({ title: "Remove the Composio key?", body: "Apps stay connected in Composio, but agents can't use them until you add a key again.", confirmLabel: "Remove key", danger: true }))) return;
            onStatus(await broker.removeKey());
            toast("Composio key removed");
          }}
          className="rounded-full px-2.5 py-1 text-ink-tertiary hover:bg-white/[0.06] hover:text-ink"
        >
          Remove key
        </button>
      </div>
    );
  }
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onStatus(await broker.setKey(key));
      setKey("");
      toast(pending ? `Setup done. Connecting ${pending}…` : "Setup done. Now click Connect on an app to sign in to it");
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <details id="apps-setup" open={!!pending} className={`group/setup mt-3 rounded-[12px] bg-white/[0.04] p-3.5 ring-1 transition ${pending ? "ring-accent/70" : "ring-white/[0.06]"}`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-ink">
        <KeyRound size={14} className="text-accent" /> Set up app connections
        <ChevronDown size={14} className="ml-auto transition-transform group-open/setup:rotate-180" />
      </summary>
      <p className="mt-2 text-[11.5px] leading-4 text-ink-secondary">
        Clowder signs in to apps like Gmail and Google Calendar through Composio, a sign-in service, so your passwords never pass through Clowder. You only do this once; after that each app is one click.
      </p>
      {pending && <p className="mt-1.5 text-[12px] text-accent">Clowder will connect {pending} as soon as this is done.</p>}
      <ol className="mt-2.5 space-y-1.5 text-[12px] leading-5 text-ink-secondary">
        <li className="flex gap-2">
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[10.5px] text-ink">1</span>
          <span>
            Create a Composio account:{" "}
            <a href="https://dashboard.composio.dev" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
              open Composio <ExternalLink size={10} />
            </a>
          </span>
        </li>
        <li className="flex gap-2">
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[10.5px] text-ink">2</span>
          <span>In Composio, open Settings and copy an API key (it starts with ak_ or ck_).</span>
        </li>
        <li className="flex gap-2">
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[10.5px] text-ink">3</span>
          <span>Paste it here. It's encrypted on this computer and never shown again.</span>
        </li>
      </ol>
      <div className="mt-2.5 flex gap-2">
        <input
          aria-label="Composio API key"
          type="password"
          value={key}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && key.trim() && !saving && void save()}
          placeholder="Composio API key"
          className="h-8 min-w-0 flex-1 rounded-[8px] bg-black/30 px-2.5 font-mono text-[12px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-accent/50"
        />
        <button type="button" disabled={!key.trim() || saving} onClick={() => void save()} className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink transition enabled:hover:brightness-110 disabled:opacity-50">
          {saving ? "Checking..." : "Save"}
        </button>
      </div>
      {error && <p className="mt-1.5 text-[11.5px] text-[#ff8a80]">{error}</p>}
    </details>
  );
}
