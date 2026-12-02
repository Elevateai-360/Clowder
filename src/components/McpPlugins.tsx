import { useState } from "react";
import { Boxes, Download, Globe, Plus, RefreshCw, Search, TerminalSquare, Trash2 } from "lucide-react";
import { MCP_CATALOG, type CatalogPlugin, type PluginCandidate } from "../host/protocol";
import { forgetSession, listTools } from "../lib/mcp";
import { clearMcpCache } from "../lib/tools";
import { removeKey, storeKey } from "../lib/vault";
import { toast, uid } from "../state/actions";
import { setState, useApp } from "../state/store";
import type { McpServer } from "../types";
import { Switch } from "./Sheet";

const clean = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const field =
  "h-8 min-w-0 rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20";

/** Check a server and record its tools (local ones run in the main process). */
export async function testServer(server: McpServer): Promise<void> {
  forgetSession(server.id);
  clearMcpCache(server.id);
  try {
    const names =
      server.transport === "stdio" ? await window.desktop!.mcp!.test(server) : (await listTools(server)).map((t) => t.name);
    setState((st) => ({
      mcpServers: st.mcpServers.map((x) =>
        x.id === server.id
          ? { ...x, tools: names, lastTest: { ok: true, at: Date.now(), message: `${names.length} tool${names.length === 1 ? "" : "s"}` } }
          : x,
      ),
    }));
    toast(`${server.name}: ${names.length} tool${names.length === 1 ? "" : "s"} available to your agents`);
  } catch (error) {
    const message = clean(error);
    setState((st) => ({
      mcpServers: st.mcpServers.map((x) => (x.id === server.id ? { ...x, lastTest: { ok: false, at: Date.now(), message } } : x)),
    }));
    toast(`${server.name}: couldn't connect`);
  }
}

/**
 * Add servers: local ones are confirmed in a native dialog by the main process
 * (and their env values stored there, encrypted) before they join the list.
 */
async function addServers(
  servers: McpServer[],
  env: Record<string, Record<string, string>> = {},
  importKeys: Record<string, string> = {},
): Promise<boolean> {
  if (servers.some((s) => s.transport === "stdio")) {
    const api = window.desktop?.mcp;
    if (!api) {
      toast("Local plugins need the desktop app");
      return false;
    }
    try {
      if (!(await api.add({ servers, env, importKeys }))) return false;
    } catch (e) {
      toast(clean(e));
      return false;
    }
  }
  setState((st) => ({ mcpServers: [...st.mcpServers, ...servers] }));
  for (const s of servers) void testServer(s);
  return true;
}

function fromCandidate(c: PluginCandidate): McpServer {
  return c.transport === "stdio"
    ? { id: uid("mcp"), name: c.name, url: "", enabled: true, transport: "stdio", command: c.command, args: c.args, envNames: c.env.map((e) => e.name), source: c.source }
    : { id: uid("mcp"), name: c.name, url: c.url ?? "", enabled: true, transport: "http", source: c.source };
}

export function McpPlugins() {
  const servers = useApp((s) => s.mcpServers);
  const [tab, setTab] = useState<"catalog" | "registry" | "import" | "custom">("catalog");
  const [testing, setTesting] = useState<string | null>(null);
  const desktop = !!window.desktop?.mcp;

  return (
    <div className="mt-4">
      <h3 className="text-[13.5px] font-semibold text-ink">Your MCP plugins · {servers.length}</h3>
      <p className="text-[12px] text-ink-secondary">
        Their tools are available to every agent (switch them off per agent in the agent editor). Each use follows Settings → Permissions; plugins ask first by default.
      </p>
      <div className="mt-3 space-y-1.5">
        {servers.length === 0 && <p className="rounded-[10px] bg-white/[0.03] px-3 py-3 text-[12.5px] text-ink-tertiary">No plugins yet. Add one below.</p>}
        {servers.map((s) => (
          <div key={s.id} className="animate-rise-in rounded-[10px] bg-white/[0.03] px-3 py-2.5 ring-1 ring-white/[0.05]">
            <div className="flex items-center gap-3">
              {s.transport === "stdio" ? <TerminalSquare size={15} className="text-ink-tertiary" /> : <Globe size={15} className="text-ink-tertiary" />}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[13px] text-ink">
                  {s.name}
                  {s.lastTest && <span className={`size-1.5 rounded-full ${s.lastTest.ok ? "bg-[#4ade80]" : "bg-[#ff6b62]"}`} title={s.lastTest.message} />}
                  <span className="rounded bg-white/[0.06] px-1 text-[10px] text-ink-tertiary">{s.transport === "stdio" ? "local" : "remote"}</span>
                  {s.hasToken && <span className="rounded bg-white/[0.06] px-1 text-[10px] text-ink-tertiary">token</span>}
                </span>
                <span className="block truncate font-mono text-[11px] text-ink-tertiary">
                  {s.transport === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : s.url}
                </span>
              </span>
              <button
                type="button"
                onClick={async () => {
                  setTesting(s.id);
                  await testServer(s);
                  setTesting(null);
                }}
                disabled={testing === s.id || (s.transport === "stdio" && !desktop)}
                className="flex h-7 items-center gap-1 rounded-[7px] bg-white/[0.06] px-2.5 text-[11.5px] text-ink hover:bg-white/[0.1] disabled:opacity-50"
              >
                <RefreshCw size={11} className={testing === s.id ? "animate-spin" : ""} /> Test
              </button>
              <Switch label={`Enable ${s.name}`} checked={s.enabled} onChange={(v) => setState((st) => ({ mcpServers: st.mcpServers.map((x) => (x.id === s.id ? { ...x, enabled: v } : x)) }))} />
              <button
                type="button"
                aria-label={`Remove ${s.name}`}
                onClick={() => {
                  void removeKey(s.id).catch(() => undefined);
                  void window.desktop?.mcp?.remove(s.id);
                  forgetSession(s.id);
                  clearMcpCache(s.id);
                  setState((st) => ({ mcpServers: st.mcpServers.filter((x) => x.id !== s.id) }));
                }}
                className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-[#ff6b62]/12 hover:text-[#ff6b62]"
              >
                <Trash2 size={13} />
              </button>
            </div>
            {s.lastTest && (
              <p className={`mt-1.5 pl-7 text-[11.5px] ${s.lastTest.ok ? "text-ink-tertiary" : "break-words text-[#ff9a93]"}`}>
                {s.lastTest.ok ? (s.tools?.length ? s.tools.join(" · ") : "No tools") : s.lastTest.message}
              </p>
            )}
          </div>
        ))}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-1.5">
        <h3 className="mr-2 text-[13.5px] font-semibold text-ink">Add a plugin</h3>
        {(
          [
            ["catalog", "Catalog", Boxes],
            ["registry", "MCP Registry", Search],
            ["import", "Import", Download],
            ["custom", "Custom", Plus],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-pressed={tab === id}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] transition ${tab === id ? "bg-white text-black" : "bg-white/[0.06] text-ink-secondary hover:bg-white/[0.1] hover:text-ink"}`}
          >
            <Icon size={12} /> {label}
          </button>
        ))}
      </div>
      {!desktop && tab !== "custom" && (
        <p className="mt-3 rounded-[10px] bg-white/[0.04] px-3 py-2 text-[12px] text-ink-tertiary">Local plugins need the desktop app. Remote servers can still be added under Custom.</p>
      )}
      <div key={tab} className="mt-3 animate-fade-in">
        {tab === "catalog" && <Catalog />}
        {tab === "registry" && <Registry />}
        {tab === "import" && <Import />}
        {tab === "custom" && <Custom />}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- catalog */

function Catalog() {
  const [open, setOpen] = useState<string | null>(null);
  const added = useApp((s) => s.mcpServers);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {MCP_CATALOG.map((p) => {
        const has = added.some((s) => s.source === "catalog" && s.name === p.name);
        return (
          <div key={p.id} className="rounded-[10px] bg-white/[0.03] p-3 ring-1 ring-white/[0.05]">
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-ink">{p.name}</span>
                <span className="block text-[11.5px] leading-4 text-ink-secondary">{p.description}</span>
                <span className="mt-1 block text-[10.5px] text-ink-tertiary">needs {p.runtime === "node" ? "Node.js" : "uv (Python)"}</span>
              </span>
              <button
                type="button"
                disabled={has || !window.desktop?.mcp}
                onClick={() => setOpen(open === p.id ? null : p.id)}
                className="h-7 shrink-0 rounded-full bg-white/[0.08] px-3 text-[12px] font-medium text-ink hover:bg-white/[0.13] disabled:opacity-50"
              >
                {has ? "Added" : open === p.id ? "Close" : "Add"}
              </button>
            </div>
            {open === p.id && <CatalogForm plugin={p} onDone={() => setOpen(null)} />}
          </div>
        );
      })}
    </div>
  );
}

function CatalogForm({ plugin, onDone }: { plugin: CatalogPlugin; onDone: () => void }) {
  const folder = useApp((s) => s.prefs.workingFolder);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((plugin.inputs ?? []).map((i) => [i.key, i.key === "folder" ? (folder ?? "") : ""])),
  );
  const [busy, setBusy] = useState(false);
  const missing = (plugin.inputs ?? []).some((i) => i.required && !values[i.key]?.trim());
  const add = async () => {
    setBusy(true);
    const args = plugin.args.map((a) => a.replace(/\{(\w+)\}/g, (_m, k: string) => values[k]?.trim() ?? ""));
    const envInputs = (plugin.inputs ?? []).filter((i) => i.env);
    const server: McpServer = {
      id: uid("mcp"),
      name: plugin.name,
      url: "",
      enabled: true,
      transport: "stdio",
      command: plugin.command,
      args,
      envNames: envInputs.map((i) => i.env!),
      source: "catalog",
    };
    const env = { [server.id]: Object.fromEntries(envInputs.map((i) => [i.env!, values[i.key]?.trim() ?? ""])) };
    const ok = await addServers([server], env);
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <div className="mt-2.5 space-y-2 border-t border-white/[0.05] pt-2.5">
      {(plugin.inputs ?? []).map((i) => (
        <label key={i.key} className="block text-[11.5px] text-ink-secondary">
          {i.label}
          <input
            type={i.kind === "secret" ? "password" : "text"}
            value={values[i.key] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [i.key]: e.target.value }))}
            placeholder={i.placeholder}
            spellCheck={false}
            autoComplete="off"
            className={`${field} mt-1 w-full ${i.kind === "path" ? "font-mono" : ""}`}
          />
        </label>
      ))}
      <p className="break-all font-mono text-[10.5px] text-ink-tertiary">
        {[plugin.command, ...plugin.args.map((a) => a.replace(/\{(\w+)\}/g, (_m, k: string) => values[k] || `<${k}>`))].join(" ")}
      </p>
      <button type="button" disabled={missing || busy} onClick={() => void add()} className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110 disabled:opacity-50">
        {busy ? "Adding…" : "Add plugin"}
      </button>
    </div>
  );
}

/* --------------------------------------------------------------- registry */

function Registry() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PluginCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const search = async () => {
    const api = window.desktop?.mcp;
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      setResults(await api.registry(query.trim()));
    } catch (e) {
      setError(clean(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
        className="flex gap-2"
      >
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the official MCP Registry (e.g. github, postgres, notion)" className={`${field} h-9 flex-1`} />
        <button type="submit" disabled={busy || !window.desktop?.mcp} className="h-9 rounded-[9px] bg-white/[0.08] px-4 text-[12.5px] text-ink hover:bg-white/[0.13] disabled:opacity-50">
          {busy ? "Searching…" : "Search"}
        </button>
      </form>
      {error && <p className="mt-2 text-[12px] text-[#ff8a80]">{error}</p>}
      {results && results.length === 0 && <p className="mt-3 text-[12.5px] text-ink-tertiary">Nothing found for “{query}”.</p>}
      <div className="mt-2 space-y-1.5">
        {results?.map((c) => (
          <div key={c.key} className="rounded-[10px] bg-white/[0.03] px-3 py-2.5 ring-1 ring-white/[0.05]">
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[13px] text-ink">
                  <span className="truncate">{c.name}</span>
                  <span className="rounded bg-white/[0.06] px-1 text-[10px] text-ink-tertiary">{c.transport === "stdio" ? "local" : "remote"}</span>
                </span>
                {c.description && <span className="block text-[11.5px] leading-4 text-ink-secondary">{c.description}</span>}
                <span className="block truncate font-mono text-[10.5px] text-ink-tertiary">{c.transport === "stdio" ? [c.command, ...(c.args ?? [])].join(" ") : c.url}</span>
              </span>
              <button type="button" onClick={() => setOpen(open === c.key ? null : c.key)} className="h-7 shrink-0 rounded-full bg-white/[0.08] px-3 text-[12px] font-medium text-ink hover:bg-white/[0.13]">
                {open === c.key ? "Close" : "Add"}
              </button>
            </div>
            {open === c.key && <CandidateForm candidate={c} onDone={() => setOpen(null)} />}
          </div>
        ))}
      </div>
    </div>
  );
}

function CandidateForm({ candidate, onDone }: { candidate: PluginCandidate; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const missing = candidate.env.some((e) => e.required && !values[e.name]?.trim());
  return (
    <div className="mt-2.5 space-y-2 border-t border-white/[0.05] pt-2.5">
      {candidate.env.length === 0 && <p className="text-[11.5px] text-ink-tertiary">No settings needed.</p>}
      {candidate.env.map((e) => (
        <label key={e.name} className="block text-[11.5px] text-ink-secondary">
          <span className="font-mono">{e.name}</span>
          {e.required ? " (required)" : ""}
          {e.description ? <span className="text-ink-tertiary"> · {e.description}</span> : null}
          <input
            type={e.secret ? "password" : "text"}
            value={values[e.name] ?? ""}
            onChange={(ev) => setValues((v) => ({ ...v, [e.name]: ev.target.value }))}
            autoComplete="off"
            spellCheck={false}
            className={`${field} mt-1 w-full`}
          />
        </label>
      ))}
      <button
        type="button"
        disabled={missing || busy}
        onClick={async () => {
          setBusy(true);
          const server = fromCandidate(candidate);
          const given = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
          // only the variables given a value are stored and passed on
          server.envNames = Object.keys(given);
          const ok = await addServers([server], { [server.id]: given });
          setBusy(false);
          if (ok) onDone();
        }}
        className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110 disabled:opacity-50"
      >
        {busy ? "Adding…" : "Add plugin"}
      </button>
    </div>
  );
}

/* ----------------------------------------------------------------- import */

function Import() {
  const [found, setFound] = useState<PluginCandidate[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const existing = useApp((s) => s.mcpServers);

  const scan = async () => {
    const api = window.desktop?.mcp;
    if (!api) return;
    const list = await api.importScan();
    // skip ones already here (same command line or url)
    const fresh = list.filter(
      (c) =>
        !existing.some((s) =>
          c.transport === "stdio" ? s.command === c.command && (s.args ?? []).join(" ") === (c.args ?? []).join(" ") : s.url === c.url,
        ),
    );
    setFound(fresh);
    setPicked(fresh.map((c) => c.key));
  };

  return (
    <div>
      <p className="text-[12px] text-ink-secondary">
        Bring in MCP servers you already set up in Claude Desktop or Cursor. Their settings and keys are copied into Clowder, encrypted on this computer.
      </p>
      <button type="button" disabled={!window.desktop?.mcp} onClick={() => void scan()} className="mt-2 h-8 rounded-[8px] bg-white/[0.08] px-3.5 text-[12.5px] text-ink hover:bg-white/[0.13] disabled:opacity-50">
        {found ? "Scan again" : "Look for servers"}
      </button>
      {found && found.length === 0 && <p className="mt-3 text-[12.5px] text-ink-tertiary">No new servers found in Claude Desktop or Cursor.</p>}
      {found && found.length > 0 && (
        <>
          <div className="mt-3 space-y-1.5">
            {found.map((c) => (
              <label key={c.key} className="flex cursor-pointer items-start gap-2.5 rounded-[10px] bg-white/[0.03] px-3 py-2.5 ring-1 ring-white/[0.05]">
                <input
                  type="checkbox"
                  checked={picked.includes(c.key)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.key] : p.filter((k) => k !== c.key)))}
                  className="mt-1"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[13px] text-ink">
                    {c.name}
                    <span className="rounded bg-white/[0.06] px-1 text-[10px] text-ink-tertiary">{c.origin}</span>
                    {c.env.length > 0 && (
                      <span className="rounded bg-white/[0.06] px-1 text-[10px] text-ink-tertiary">
                        {c.env.length} setting{c.env.length === 1 ? "" : "s"}
                      </span>
                    )}
                  </span>
                  <span className="block truncate font-mono text-[10.5px] text-ink-tertiary">{c.transport === "stdio" ? [c.command, ...(c.args ?? [])].join(" ") : c.url}</span>
                </span>
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={!picked.length || busy}
            onClick={async () => {
              setBusy(true);
              const chosen = found.filter((c) => picked.includes(c.key));
              const servers = chosen.map((c) => fromCandidate(c));
              const importKeys = Object.fromEntries(servers.map((s, i) => [s.id, chosen[i]!.key]));
              const ok = await addServers(servers, {}, importKeys);
              setBusy(false);
              if (ok) {
                toast(`Imported ${servers.length} plugin${servers.length === 1 ? "" : "s"}`);
                setFound(null);
              }
            }}
            className="mt-2.5 h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110 disabled:opacity-50"
          >
            {busy ? "Importing…" : `Import ${picked.length}`}
          </button>
        </>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- custom */

/** Split a command line into words, honouring double quotes. */
function splitWords(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2]!);
  return out;
}

function Custom() {
  const [kind, setKind] = useState<"stdio" | "http">(window.desktop?.mcp ? "stdio" : "http");
  const [name, setName] = useState("");
  const [line, setLine] = useState("");
  const [envText, setEnvText] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const words = splitWords(line.trim());
  const env = Object.fromEntries(
    envText
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  const valid = name.trim() && (kind === "stdio" ? words.length > 0 : /^https?:\/\/.+/.test(url.trim()));

  const add = async () => {
    setBusy(true);
    let ok: boolean;
    if (kind === "stdio") {
      const server: McpServer = {
        id: uid("mcp"),
        name: name.trim(),
        url: "",
        enabled: true,
        transport: "stdio",
        command: words[0],
        args: words.slice(1),
        envNames: Object.keys(env),
        source: "custom",
      };
      ok = await addServers([server], { [server.id]: env });
    } else {
      const server: McpServer = { id: uid("mcp"), name: name.trim(), url: url.trim(), enabled: true, transport: "http", hasToken: !!token.trim(), source: "custom" };
      if (token.trim()) await storeKey(server.id, token, server.url);
      ok = await addServers([server]);
    }
    setBusy(false);
    if (ok) {
      setName("");
      setLine("");
      setEnvText("");
      setUrl("");
      setToken("");
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-1.5">
        {(
          [
            ["stdio", "Local command"],
            ["http", "Remote URL"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            disabled={id === "stdio" && !window.desktop?.mcp}
            onClick={() => setKind(id)}
            aria-pressed={kind === id}
            className={`rounded-full px-3 py-1 text-[12px] transition disabled:opacity-40 ${kind === id ? "bg-white/[0.12] text-ink" : "text-ink-tertiary hover:text-ink"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className={`${field} h-9 w-full`} />
      {kind === "stdio" ? (
        <>
          <input
            value={line}
            onChange={(e) => setLine(e.target.value)}
            placeholder="Command, e.g. npx -y @modelcontextprotocol/server-everything"
            spellCheck={false}
            className={`${field} h-9 w-full font-mono`}
          />
          <textarea
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            rows={3}
            placeholder={"Environment variables (optional), one per line:\nAPI_KEY=…"}
            spellCheck={false}
            className={`${field} h-auto w-full resize-y py-2 font-mono`}
          />
          <p className="text-[11px] text-ink-tertiary">You'll confirm the command once in a Windows dialog. Values above are stored encrypted on this computer.</p>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-server/mcp" spellCheck={false} className={`${field} h-9 min-w-[220px] flex-1 font-mono`} />
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Bearer token (optional)" autoComplete="off" className={`${field} h-9 w-[200px]`} />
        </div>
      )}
      <button
        type="button"
        disabled={!valid || busy}
        onClick={() => void add()}
        className="h-9 rounded-[9px] bg-accent px-4 text-[12.5px] font-medium text-accent-ink hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary"
      >
        {busy ? "Adding…" : "Add & test"}
      </button>
    </div>
  );
}
