import { useEffect, useMemo, useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { AlertTriangle, CheckCircle2, Database, Lock, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  ACP_PRESETS,
  TOOL_LABELS,
  defaultDecision,
  evaluate,
  type AuditEvent,
  type DbStatus,
  type Decision,
  type PolicyRule,
} from "../host/protocol";
import { toast } from "../state/actions";
import { useApp } from "../state/store";

import { Select } from "./Select";
const clean = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

function timeAgo(at?: number): string {
  if (!at) return "never";
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(at).toLocaleString();
}

function DesktopOnly({ title, sub }: { title: string; sub: string }) {
  return (
    <>
      <Heading title={title} sub={sub} />
      <p className="rounded-[10px] bg-card px-3.5 py-3 text-[12.5px] text-ink-tertiary ring-1 ring-white/[0.05]">
        This needs the desktop app — the browser preview has no main process to run it.
      </p>
    </>
  );
}

function Heading({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-5 pr-8">
      <h2 className="text-[17px] font-semibold text-ink">{title}</h2>
      {sub && <p className="mt-0.5 text-[12.5px] text-ink-tertiary">{sub}</p>}
    </div>
  );
}

/* --------------------------------------------------------------- database */

export function DatabaseSection() {
  const api = window.desktop?.db;
  const [status, setStatus] = useState<DbStatus | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) return;
    void api.status().then(setStatus);
    return api.onStatus(setStatus);
  }, [api]);

  if (!api) return <DesktopOnly title="Database" sub="Keep your agents, threads and history in your own Postgres." />;

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.configure(url));
      setUrl("");
      toast("Database connected — syncing");
    } catch (e) {
      setError(clean(e));
    } finally {
      setBusy(false);
    }
  };

  const on = status && status.phase !== "off";
  const tone =
    status?.phase === "online" ? "text-[#86efac]" : status?.phase === "error" ? "text-[#ff8a80]" : "text-[#fcd38a]";
  const phaseLabel: Record<string, string> = {
    online: "Synced",
    connecting: "Connecting…",
    offline: "Offline — working from the local copy",
    error: "Sync stopped",
  };

  return (
    <>
      <Heading
        title="Database"
        sub="Everything is saved on this computer first, so Clowder works offline. Connect your own Postgres and it is mirrored there too, and kept in step across your devices."
      />

      {!on && (
        <section className="mb-5 rounded-[12px] bg-card p-3.5 ring-1 ring-white/[0.05]">
          <label htmlFor="db-url" className="text-[13px] font-medium text-ink">
            Connection string
          </label>
          <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">
            Encrypted with your operating system's keychain and kept in the main process. It is never shown again, never
            synced, and only used to open the connection.
          </p>
          <div className="mt-2.5 flex gap-2">
            <input
              id="db-url"
              type="password"
              value={url}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && url.trim() && !busy && void connect()}
              placeholder="postgresql://user:password@host:5432/database?sslmode=require"
              className="h-9 min-w-0 flex-1 rounded-[9px] bg-field px-3 font-mono text-[12px] text-ink outline-none ring-1 ring-white/[0.07] focus:ring-accent/50"
            />
            <button
              type="button"
              disabled={!url.trim() || busy}
              onClick={() => void connect()}
              className="h-9 rounded-[9px] bg-accent px-4 text-[12.5px] font-medium text-accent-ink transition enabled:hover:brightness-110 disabled:opacity-50"
            >
              {busy ? "Testing…" : "Connect"}
            </button>
          </div>
          {error && (
            <p className="mt-2 flex items-start gap-1.5 text-[12px] text-[#ff8a80]">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {error}
            </p>
          )}
          <p className="mt-2.5 text-[11.5px] leading-4 text-ink-tertiary">
            Clowder creates its own <code className="font-mono">clowder_*</code> tables and never touches anything else.
            Your local data is uploaded on the first sync.
          </p>
        </section>
      )}

      {on && status && (
        <section className="mb-5 overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.05]">
          <div className="flex items-center gap-3 px-3.5 py-3">
            <Database size={16} className="shrink-0 text-ink-tertiary" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-mono text-[12.5px] text-ink">{status.target}</p>
              <p className={`text-[11.5px] ${tone}`}>{phaseLabel[status.phase] ?? status.phase}</p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setStatus(await api.sync().finally(() => setBusy(false)));
              }}
              className="flex h-8 items-center gap-1.5 rounded-full bg-white/[0.08] px-3 text-[12.5px] text-ink transition hover:bg-white/[0.12] disabled:opacity-50"
            >
              <RefreshCw size={12.5} className={busy || status.phase === "connecting" ? "animate-spin" : ""} />
              Sync now
            </button>
          </div>
          <div className="grid grid-cols-3 divide-x divide-white/[0.05] border-t border-white/[0.05] text-[11.5px]">
            <Fact label="Last sync" value={timeAgo(status.lastSyncAt)} />
            <Fact label="Waiting to upload" value={String(status.pending)} />
            <Fact
              label="Encryption"
              value={status.tls === "verified" ? "TLS, verified" : status.tls === "unverified" ? "TLS, unverified" : "None"}
            />
          </div>
          {status.tls === "unverified" && (
            <p className="flex items-start gap-1.5 border-t border-white/[0.05] px-3.5 py-2.5 text-[11.5px] leading-4 text-[#fcd38a]">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              sslmode=require encrypts the connection but doesn't check the server's certificate. Use
              sslmode=verify-full if your provider's certificate is publicly trusted.
            </p>
          )}
          {status.error && (
            <p className="flex items-start gap-1.5 border-t border-white/[0.05] px-3.5 py-2.5 text-[11.5px] leading-4 text-[#ff8a80]">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {status.error}
            </p>
          )}
          {!!status.held && (
            <div className="flex items-center justify-between gap-3 border-t border-white/[0.05] px-3.5 py-2.5">
              <p className="text-[11.5px] leading-4 text-ink-secondary">
                {status.held} items were removed here at once. They stay in the database until you confirm.
              </p>
              <button
                type="button"
                onClick={async () => setStatus(await api.confirmDeletes())}
                className="h-7 shrink-0 rounded-full px-3 text-[12px] text-[#ff8a80] ring-1 ring-[#ff6b62]/30 hover:bg-[#ff6b62]/10"
              >
                Remove from database
              </button>
            </div>
          )}
          <div className="flex justify-end border-t border-white/[0.05] px-3.5 py-2.5">
            <button
              type="button"
              onClick={async () => {
                if (!(await confirmDialog({ title: "Disconnect the database?", body: "Your data stays in it and on this computer.", confirmLabel: "Disconnect", danger: true }))) return;
                setStatus(await api.disconnect());
                toast("Database disconnected");
              }}
              className="h-7 rounded-full px-3 text-[12px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink"
            >
              Disconnect
            </button>
          </div>
        </section>
      )}

      <section className="rounded-[12px] bg-card px-3.5 py-3 text-[11.5px] leading-[17px] text-ink-tertiary ring-1 ring-white/[0.05]">
        <p className="mb-1 flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
          <Lock size={13} /> What goes to the database
        </p>
        Agents, threads, messages, routines, usage, preferences and the audit log. API keys, MCP tokens, your working
        folder path and permission rules stay on this computer.
      </section>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-3.5 py-2.5">
      <p className="text-ink-tertiary">{label}</p>
      <p className="mt-0.5 text-ink">{value}</p>
    </div>
  );
}

/* ------------------------------------------------------------ permissions */

const DECISION_STYLE: Record<Decision, string> = {
  allow: "bg-[#4ade80]/15 text-[#86efac]",
  ask: "bg-[#f5a524]/15 text-[#fcd38a]",
  deny: "bg-[#ff6b62]/15 text-[#ff8a80]",
};

export function PermissionsSection() {
  const api = window.desktop?.permissions;
  const bots = useApp((s) => s.bots);
  const servers = useApp((s) => s.mcpServers);
  const [rules, setRules] = useState<PolicyRule[]>([]);
  const [agent, setAgent] = useState("*");

  useEffect(() => {
    if (api) void api.list().then(setRules);
  }, [api]);

  const tools = useMemo(
    () => [
      ...Object.keys(TOOL_LABELS).map((key) => ({ key, label: TOOL_LABELS[key]! })),
      ...servers.map((s) => ({ key: `mcp.${s.id}`, label: `${s.name} (MCP)` })),
      ...[...new Set(bots.filter((b) => b.engine?.kind === "acp").map((b) => b.engine!.preset))].map((preset) => ({
        key: `cli.${preset}`,
        label: `${ACP_PRESETS[preset]?.name ?? "Custom"} CLI agent: its actions`,
      })),
    ],
    [servers, bots],
  );

  if (!api) return <DesktopOnly title="Permissions" sub="Decide what each agent may do without asking." />;

  const set = async (tool: string, decision: Decision | null) => {
    try {
      setRules(await api.set(agent, tool, decision));
    } catch (e) {
      toast(clean(e));
    }
  };

  return (
    <>
      <Heading
        title="Permissions"
        sub="Every tool call is checked here, in the main process, before it runs — and recorded in the audit log. A model can't grant itself anything."
      />
      <div className="mb-3 flex items-center gap-2">
        <label htmlFor="perm-agent" className="text-[12.5px] text-ink-secondary">
          Rules for
        </label>
        <Select
          id="perm-agent"
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
          className="h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink ring-1 ring-white/[0.07]"
        >
          <option value="*">Every agent</option>
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
        {agent !== "*" && <span className="text-[11.5px] text-ink-tertiary">overrides the "every agent" rules</span>}
      </div>
      <div className="mb-5 divide-y divide-white/[0.05] overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.05]">
        {tools.map((t) => {
          const own = rules.find((r) => r.agentId === agent && r.tool === t.key);
          const effective = evaluate(rules, agent, t.key);
          const options: Decision[] = t.key === "web.search" ? ["allow", "deny"] : ["allow", "ask", "deny"];
          const inherited = agent === "*" ? `default: ${defaultDecision(t.key)}` : `inherits: ${effective.decision}`;
          return (
            <div key={t.key} className="flex items-center gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-ink">{t.label}</p>
                <p className="font-mono text-[10.5px] text-ink-tertiary">{t.key}</p>
              </div>
              <div className="flex items-center gap-1 rounded-full bg-sunken p-0.5" role="radiogroup" aria-label={t.label}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!own}
                  onClick={() => void set(t.key, null)}
                  className={`h-6 rounded-full px-2.5 text-[11.5px] transition ${!own ? "bg-white/[0.1] text-ink" : "text-ink-tertiary hover:text-ink"}`}
                  title={inherited}
                >
                  Auto
                </button>
                {options.map((d) => (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={own?.decision === d}
                    onClick={() => void set(t.key, d)}
                    className={`h-6 rounded-full px-2.5 text-[11.5px] capitalize transition ${
                      own?.decision === d ? DECISION_STYLE[d] : "text-ink-tertiary hover:text-ink"
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <span className={`w-[52px] rounded-full py-0.5 text-center text-[10.5px] capitalize ${DECISION_STYLE[effective.decision]}`}>
                {effective.decision}
              </span>
            </div>
          );
        })}
      </div>
      <p className="text-[11.5px] leading-[17px] text-ink-tertiary">
        Auto uses the built-in defaults: reading files and the web is allowed, writing files and MCP tools ask first.
        Claude's own web search can't pause mid-request, so it is either allowed or off. Rules stay on this computer and
        are never synced.
      </p>
      <YourDomains />
    </>
  );
}

/**
 * Your domains and numbers: the outbound check (src/lib/outboundCheck.ts) never holds a sending step for these. Kept in
 * the main process with the rules; "Always allow …" on a held step's card adds to it.
 */
function YourDomains() {
  const api = window.desktop?.permissions;
  const [saved, setSaved] = useState<string[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!api?.mine) return;
    void api.mine().then((lines) => {
      setSaved(lines);
      setText(lines.join("\n"));
    });
  }, [api]);

  if (!api?.mine || !api.setMine || saved === null) return null;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const changed = lines.join("\n") !== saved.join("\n");

  const save = async () => {
    setBusy(true);
    try {
      // what changed here, applied to the list as it is now: an "Always allow" added meanwhile stays
      const added = lines.filter((l) => !saved.includes(l));
      const removed = new Set(saved.filter((l) => !lines.includes(l)));
      const current = await api.mine!();
      const next = await api.setMine!([...current.filter((l) => !removed.has(l)), ...added.filter((l) => !current.includes(l))]);
      setSaved(next);
      setText(next.join("\n"));
      toast("Saved");
    } catch (e) {
      toast(clean(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-5 rounded-[12px] bg-card p-3.5 ring-1 ring-white/[0.05]">
      <label htmlFor="perm-mine" className="text-[13px] font-medium text-ink">
        Your domains and numbers
      </label>
      <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">
        When an agent sends, posts or shares without asking, Clowder checks the text first. A link, email address or
        phone number that isn't yours makes it ask you. One per line: a domain (acme.com, and its subdomains), an email
        address, a link prefix on a shared site (github.com/acme), or a phone number. What you type in a chat counts as
        yours too.
      </p>
      <textarea
        id="perm-mine"
        value={text}
        rows={4}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        placeholder={"acme.com\nann@gmail.com\ngithub.com/acme\n+1 555 010 1234"}
        className="mt-2.5 w-full resize-y rounded-[9px] bg-field px-3 py-2 font-mono text-[12px] leading-[18px] text-ink outline-none ring-1 ring-white/[0.07] focus:ring-accent/50"
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        {changed && (
          <button
            type="button"
            onClick={() => setText(saved.join("\n"))}
            className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink"
          >
            Undo
          </button>
        )}
        <button
          type="button"
          disabled={!changed || busy}
          onClick={() => void save()}
          className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink transition enabled:hover:brightness-110 disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ audit */

const OUTCOME_STYLE: Record<string, string> = {
  ok: "bg-[#4ade80]/15 text-[#86efac]",
  started: "bg-white/[0.06] text-ink-secondary",
  error: "bg-[#ff6b62]/15 text-[#ff8a80]",
  denied: "bg-[#ff6b62]/15 text-[#ff8a80]",
  cancelled: "bg-white/[0.06] text-ink-tertiary",
};

export function AuditSection() {
  const api = window.desktop?.audit;
  const bots = useApp((s) => s.bots);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [kind, setKind] = useState<"all" | AuditEvent["kind"]>("all");
  const [chain, setChain] = useState<{ ok: boolean; brokenAt?: number; count: number } | null>(null);

  const refresh = () => {
    if (!api) return;
    void api.list(300).then(setEvents);
    void api.verify().then(setChain);
  };
  useEffect(refresh, [api]);

  if (!api) return <DesktopOnly title="Audit log" sub="A tamper-evident record of what your agents did." />;

  const shown = events.filter((e) => kind === "all" || e.kind === kind);
  const name = (id?: string) => (id ? (bots.find((b) => b.id === id)?.name ?? id) : "");

  return (
    <>
      <Heading title="Audit log" sub="Every run, tool call, permission decision and database change — newest first." />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(["all", "tool", "run", "policy", "db", "voice"] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            aria-pressed={kind === k}
            className={`h-7 rounded-full px-3 text-[12px] capitalize transition ${kind === k ? "bg-white/[0.1] text-ink" : "text-ink-tertiary hover:text-ink"}`}
          >
            {({ all: "All", tool: "Tools", run: "Runs", policy: "Rules", db: "Database", voice: "Voice" } as const)[k]}
          </button>
        ))}
        <div className="flex-1" />
        {chain && (
          <span className={`flex items-center gap-1 text-[11.5px] ${chain.ok ? "text-[#86efac]" : "text-[#ff8a80]"}`}>
            {chain.ok ? <ShieldCheck size={13} /> : <ShieldAlert size={13} />}
            {chain.ok ? `Chain intact · ${chain.count} events` : `Chain broken at #${chain.brokenAt}`}
          </span>
        )}
        <button type="button" onClick={refresh} aria-label="Refresh" className="grid size-7 place-items-center rounded-full text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
          <RefreshCw size={13} />
        </button>
      </div>
      <div className="divide-y divide-white/[0.05] overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.05]">
        {shown.length === 0 && <p className="px-3.5 py-3 text-[12.5px] text-ink-tertiary">Nothing recorded yet.</p>}
        {shown.map((e) => (
          <div key={`${e.device}-${e.seq}`} className="flex items-start gap-3 px-3.5 py-2.5">
            <span className="w-[58px] shrink-0 whitespace-nowrap pt-0.5 font-mono text-[10.5px] tabular-nums text-ink-tertiary" title={new Date(e.at).toLocaleString()}>
              {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}
            </span>
            <div className="min-w-0 flex-1">
              <p className="break-words text-[12.5px] leading-[18px] text-ink">{e.summary}</p>
              <p className="mt-0.5 text-[11px] text-ink-tertiary">
                {[name(e.agentId), e.tool, e.decidedBy && `decided by ${e.decidedBy}`, e.durationMs !== undefined && `${e.durationMs} ms`]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {e.outcome && (
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] ${OUTCOME_STYLE[e.outcome] ?? ""}`}>
                {e.outcome === "ok" ? <CheckCircle2 size={11} className="inline" /> : e.outcome}
              </span>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
