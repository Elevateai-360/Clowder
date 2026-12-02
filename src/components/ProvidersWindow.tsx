import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { testConnection } from "../lib/llm";
import { DEMO_MODEL, PRESETS, PROVIDER_TAGS, START_HERE, modelRef, prettyModelName, presetFor, setupSteps, splitModelRef, type ProviderPreset } from "../lib/providers";
import { previewKey, removeKey, storeKey, vaultStatus } from "../lib/vault";
import { addConnection, removeConnection, setPrefs, toast, uid, updateConnection } from "../state/actions";
import { getState, setState, setUi, useApp } from "../state/store";
import type { ModelEntry, ProviderConnection } from "../types";
import { BrandMark } from "./ModelPicker";
import { Sheet, Switch } from "./Sheet";

type View = { kind: "list" } | { kind: "catalog" } | { kind: "configure"; preset: ProviderPreset } | { kind: "detail"; id: string };

export function ProvidersWindow({ onClose }: { onClose: () => void }) {
  const connections = useApp((s) => s.connections);
  const [view, setView] = useState<View>(() => {
    // opened from the welcome flow straight at one provider
    const wanted = getState().ui.providerPreset;
    const preset = wanted ? PRESETS.find((p) => p.kind === wanted) : undefined;
    if (preset) return { kind: "configure", preset };
    return connections.length ? { kind: "detail", id: connections[0]!.id } : { kind: "catalog" };
  });
  const [vault, setVault] = useState<{ where: string; encrypted: boolean; path: string } | null>(null);
  // the welcome flow's "open at this provider" is used once
  useEffect(() => {
    if (getState().ui.providerPreset) setUi({ providerPreset: null });
  }, []);

  useEffect(() => {
    void vaultStatus().then(setVault).catch(() => setVault(null));
  }, []);

  const selectedId = view.kind === "detail" ? view.id : null;

  return (
    <Sheet
      title="AI providers"
      subtitle="Connect Claude or any other model provider with your own API key. Every agent can then use its models."
      onClose={onClose}
      width="max-w-[980px]"
    >
      <div className="flex min-h-[520px] flex-col md:flex-row">
        {/* rail */}
        <nav className="flex shrink-0 flex-col border-b border-white/[0.06] p-2 md:w-[250px] md:border-b-0 md:border-r">
          <p className="px-2.5 pb-1.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Connected</p>
          <div className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {connections.length === 0 && (
              <p className="px-2.5 py-2 text-[12px] leading-5 text-ink-tertiary">Nothing yet — agents use the offline demo until you connect one.</p>
            )}
            {connections.map((c, i) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setView({ kind: "detail", id: c.id })}
                aria-pressed={selectedId === c.id}
                style={{ animationDelay: `${i * 30}ms` }}
                className={`flex shrink-0 animate-rise-in items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition ${
                  selectedId === c.id ? "bg-white/[0.08]" : "hover:bg-white/[0.045]"
                }`}
              >
                <span className="grid size-8 place-items-center rounded-[9px] bg-white/[0.05]">
                  <BrandMark connection={c} size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{c.name}</span>
                  <span className="block truncate text-[11px] text-ink-tertiary">
                    {c.enabled ? `${c.models.length} model${c.models.length === 1 ? "" : "s"}` : "Disabled"}
                  </span>
                </span>
                <StatusDot connection={c} />
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setView({ kind: "catalog" })}
            className={`mt-2 flex items-center gap-2 rounded-[10px] px-2.5 py-2 text-[13px] transition ${
              view.kind === "catalog" || view.kind === "configure" ? "bg-accent/15 text-accent" : "text-ink-secondary hover:bg-white/[0.045] hover:text-ink"
            }`}
          >
            <Plus size={15} strokeWidth={2.2} />
            Add provider
          </button>

          <div className="mt-auto hidden px-2.5 pt-4 md:block">
            <p className="flex items-start gap-1.5 text-[11px] leading-4 text-ink-tertiary">
              {vault?.encrypted ? <Lock size={12} className="mt-px shrink-0 text-[#7ed693]" /> : <ShieldAlert size={12} className="mt-px shrink-0 text-[#f5a524]" />}
              {vault
                ? vault.where === "desktop"
                  ? vault.encrypted
                    ? "Keys are encrypted with your OS keychain and never leave the app's main process."
                    : "OS encryption isn't available, so keys are stored unencrypted in the app's data folder."
                  : "Browser preview: keys are kept in this browser's local storage, unencrypted. Use the desktop app for encrypted storage."
                : "Checking key storage…"}
            </p>
          </div>
        </nav>

        <div className="min-w-0 flex-1">
          {view.kind === "catalog" && <Catalog onPick={(preset) => setView({ kind: "configure", preset })} />}
          {view.kind === "configure" && (
            <Configure
              preset={view.preset}
              onBack={() => setView({ kind: "catalog" })}
              onDone={(id) => setView({ kind: "detail", id })}
            />
          )}
          {view.kind === "detail" && connections.some((c) => c.id === view.id) && (
            <Detail
              key={view.id}
              connection={connections.find((c) => c.id === view.id)!}
              onRemoved={() => setView(connections.length > 1 ? { kind: "detail", id: connections.find((c) => c.id !== view.id)!.id } : { kind: "catalog" })}
            />
          )}
        </div>
      </div>
    </Sheet>
  );
}

function StatusDot({ connection }: { connection: ProviderConnection }) {
  const test = connection.lastTest;
  const color = !connection.enabled ? "bg-white/20" : !test ? "bg-[#f5a524]" : test.ok ? "bg-[#4ade80]" : "bg-[#ff6b62]";
  return <span className={`size-2 shrink-0 rounded-full ${color}`} title={test?.message ?? "Not tested yet"} />;
}

/* ----------------------------------------------------------------- catalog */

function Catalog({ onPick }: { onPick: (preset: ProviderPreset) => void }) {
  const [query, setQuery] = useState("");
  const visible = PRESETS.filter((p) => `${p.name} ${p.blurb}`.toLowerCase().includes(query.trim().toLowerCase()));
  const tone: Record<string, string> = {
    best: "bg-[#d97757]/20 text-[#f0a689]",
    free: "bg-[#3ecf8e]/15 text-[#7ee2b8]",
    cheap: "bg-[#60a5fa]/15 text-[#9cc8fb]",
    local: "bg-[#a78bfa]/15 text-[#c4b5fd]",
    many: "bg-white/[0.08] text-ink-secondary",
  };
  return (
    <div className="p-4">
      {!query && (
        <div className="mb-5 rounded-[14px] bg-white/[0.025] p-3.5 ring-1 ring-white/[0.06]">
          <p className="text-[13px] font-medium text-ink">Not sure? Start here</p>
          <p className="mt-0.5 text-[11.5px] text-ink-tertiary">Any of these works with every agent. You can add another later.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {START_HERE.map((pick) => {
              const preset = PRESETS.find((p) => p.kind === pick.kind);
              if (!preset) return null;
              return (
                <button key={pick.kind} type="button" onClick={() => onPick(preset)} className="lift flex flex-col items-start rounded-[12px] bg-card p-3 text-left ring-1 ring-white/[0.06] hover:bg-raised hover:ring-white/[0.12]">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-accent">{pick.title}</span>
                  <span className="mt-1 flex items-center gap-2 text-[13.5px] font-medium text-ink">
                    <span style={{ color: preset.color }}>{preset.glyph}</span> {preset.name}
                  </span>
                  <span className="mt-1 text-[11.5px] leading-4 text-ink-secondary">{pick.why}</span>
                  <span className="mt-1.5 text-[10.5px] leading-4 text-ink-tertiary">{pick.caveat}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-medium text-ink">Add a provider</h3>
          <p className="text-[12.5px] text-ink-secondary">Hosted APIs need a key. Local servers like Ollama don't.</p>
        </div>
        <label className="flex h-8 w-[200px] items-center gap-2 rounded-[9px] bg-field px-2.5 text-ink-tertiary ring-1 ring-white/[0.07] focus-within:ring-white/20">
          <Search size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search providers" className="w-full bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-tertiary" />
        </label>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((preset, i) => (
          <button
            key={preset.kind}
            type="button"
            onClick={() => onPick(preset)}
            style={{ animationDelay: `${i * 25}ms` }}
            className="lift group flex animate-tile-in items-start gap-3 rounded-[12px] bg-card p-3 text-left ring-1 ring-white/[0.05] hover:bg-raised hover:ring-white/[0.1]"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-white/[0.05] text-[17px] font-semibold" style={{ color: preset.color }}>
              {preset.glyph}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13.5px] font-medium text-ink">
                {preset.name}
                {PROVIDER_TAGS[preset.kind] && (
                  <span className={`whitespace-nowrap rounded-[4px] px-1 text-[9.5px] font-semibold uppercase tracking-wide ${tone[PROVIDER_TAGS[preset.kind]!.tone]}`}>{PROVIDER_TAGS[preset.kind]!.label}</span>
                )}
              </span>
              <span className="mt-0.5 block text-[11.5px] leading-4 text-ink-secondary">{preset.blurb}</span>
              <span className="mt-1.5 block text-[10.5px] text-ink-tertiary">{preset.needsKey ? "API key" : "No key · local"}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- configure */

function Configure({ preset, onBack, onDone }: { preset: ProviderPreset; onBack: () => void; onDone: (id: string) => void }) {
  const existing = useApp((s) => s.connections.filter((c) => c.kind === preset.kind).length);
  const [name, setName] = useState(existing ? `${preset.name} ${existing + 1}` : preset.name);
  const [baseUrl, setBaseUrl] = useState(preset.baseUrl);
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);

  const keyRequired = preset.needsKey && preset.kind !== "custom";
  // the address only matters for proxies and self-hosted servers
  const [advanced, setAdvanced] = useState(preset.kind === "custom");
  const validUrl = /^https:\/\/.+|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/.test(baseUrl.trim());
  const ready = name.trim() && validUrl && (!keyRequired || key.trim().length > 8);

  const build = (id: string, models: ModelEntry[], ok: boolean, message: string): ProviderConnection => ({
    id,
    kind: preset.kind,
    name: name.trim(),
    baseUrl: baseUrl.trim().replace(/\/+$/, ""),
    models,
    enabled: true,
    hasKey: key.trim().length > 0,
    keyPreview: key.trim() ? previewKey(key) : undefined,
    createdAt: Date.now(),
    lastTest: { ok, at: Date.now(), message },
  });

  const connect = async () => {
    setBusy(true);
    setFailure(null);
    const id = uid("conn");
    try {
      if (key.trim()) await storeKey(id, key, baseUrl.trim());
      const draft = build(id, preset.suggested, false, "");
      const result = await testConnection(draft);
      if (result.ok) {
        const models = result.models?.length ? result.models : preset.suggested;
        addConnection(build(id, models, true, result.message));
        offerSwitch(id, models);
        toast(`${name.trim()} connected`);
        onDone(id);
      } else {
        setFailure({ id, message: result.message });
      }
    } catch (error) {
      setFailure({ id, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const saveAnyway = () => {
    if (!failure) return;
    addConnection(build(failure.id, preset.suggested, false, failure.message));
    toast(`${name.trim()} saved — test it again once it's reachable`);
    onDone(failure.id);
  };

  return (
    <div className="animate-rise-in p-4">
      <button type="button" onClick={() => { if (failure) void removeKey(failure.id); onBack(); }} className="mb-3 flex items-center gap-1 text-[12px] text-ink-tertiary hover:text-ink">
        <ArrowLeft size={13} /> All providers
      </button>
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-[12px] bg-white/[0.05] text-[20px] font-semibold" style={{ color: preset.color }}>
          {preset.glyph}
        </span>
        <div>
          <h3 className="text-[16px] font-medium text-ink">Connect {preset.name}</h3>
          <p className="text-[12.5px] text-ink-secondary">{preset.blurb}</p>
        </div>
      </div>

      <ol className="mt-4 max-w-[520px] space-y-1.5 rounded-[12px] bg-white/[0.025] p-3 ring-1 ring-white/[0.06]">
        {setupSteps(preset).map((step, i) => (
          <li key={step} className="flex gap-2 text-[12px] leading-5 text-ink-secondary">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[10.5px] text-ink">{i + 1}</span>
            {step}
          </li>
        ))}
      </ol>

      <div className="mt-5 max-w-[520px] space-y-3.5">
        <Field label="Name" hint="How it shows up in the model menu.">
          <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
        </Field>

        {preset.needsKey && (
          <Field
            label={keyRequired ? "API key" : "API key (optional)"}
            hint={
              preset.keyUrl ? (
                <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                  Get a key <ExternalLink size={10} />
                </a>
              ) : undefined
            }
          >
            <div className="relative">
              <KeyRound size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-tertiary" />
              <input
                type={show ? "text" : "password"}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={preset.keyPlaceholder}
                autoComplete="off"
                spellCheck={false}
                className={`${inputCls} pl-8 pr-9 font-mono`}
              />
              <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide key" : "Show key"} className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-tertiary hover:text-ink">
                {show ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </Field>
        )}

        {advanced || !validUrl ? (
          <Field label="Base URL" hint={validUrl ? "Change it for a proxy, gateway or self-hosted server." : "Use https://, or http://localhost for local servers."}>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} spellCheck={false} className={`${inputCls} font-mono ${validUrl ? "" : "ring-[#ff6b62]/50"}`} />
          </Field>
        ) : (
          <button type="button" onClick={() => setAdvanced(true)} className="text-[12px] text-ink-tertiary hover:text-ink">
            Advanced: change the address
          </button>
        )}

        {failure && (
          <div className="animate-pop-in rounded-[10px] bg-[#ff6b62]/[0.08] p-3 ring-1 ring-[#ff6b62]/25">
            <p className="text-[12.5px] font-medium text-[#ffb1ab]">Couldn't verify the connection</p>
            <p className="mt-0.5 break-words text-[12px] text-ink-secondary">{failure.message}</p>
            <button type="button" onClick={saveAnyway} className="mt-2 text-[12px] text-ink-secondary underline-offset-2 hover:text-ink hover:underline">
              Save anyway and add models by hand
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            disabled={!ready || busy}
            onClick={() => void connect()}
            className="flex h-9 items-center gap-2 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} strokeWidth={2.4} />}
            {busy ? "Checking…" : "Test & connect"}
          </button>
          <span className="text-[11.5px] text-ink-tertiary">We list the provider's models to prove the key works.</span>
        </div>
      </div>
    </div>
  );
}

/** After the first real provider, move agents off the demo in one click. */
function offerSwitch(connectionId: string, models: ModelEntry[]) {
  const s = getState();
  const onDemo = s.bots.filter((b) => splitModelRef(b.modelId).connectionId === "demo");
  if (!onDemo.length || !models.length) return;
  const preferred =
    models.find((m) => m.id === "claude-opus-5-5") ?? models.find((m) => /sonnet|gpt|gemini|llama|mistral/i.test(m.id)) ?? models[0]!;
  const ref = modelRef(connectionId, preferred.id);
  if (s.prefs.defaultModel === DEMO_MODEL) setPrefs({ defaultModel: ref });
  setState((st) => ({
    bots: st.bots.map((b) => (splitModelRef(b.modelId).connectionId === "demo" ? { ...b, modelId: ref } : b)),
  }));
  toast(`${onDemo.length} agents now use ${preferred.label}`);
}

/* ------------------------------------------------------------------ detail */

function Detail({ connection, onRemoved }: { connection: ProviderConnection; onRemoved: () => void }) {
  const bots = useApp((s) => s.bots);
  const preset = presetFor(connection.kind);
  const [busy, setBusy] = useState<"test" | "key" | null>(null);
  const [newKey, setNewKey] = useState("");
  const [manual, setManual] = useState("");
  const [filter, setFilter] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const users = bots.filter((b) => splitModelRef(b.modelId).connectionId === connection.id);

  const models = useMemo(
    () => connection.models.filter((m) => `${m.label} ${m.id}`.toLowerCase().includes(filter.trim().toLowerCase())),
    [connection.models, filter],
  );

  const retest = async () => {
    setBusy("test");
    const result = await testConnection(connection);
    updateConnection(connection.id, {
      lastTest: { ok: result.ok, at: Date.now(), message: result.message },
      ...(result.ok && result.models?.length ? { models: result.models } : {}),
    });
    toast(result.ok ? `${connection.name}: ${result.message}` : `${connection.name}: test failed`);
    setBusy(null);
  };

  const replaceKey = async () => {
    setBusy("key");
    try {
      await storeKey(connection.id, newKey, connection.baseUrl);
      updateConnection(connection.id, { hasKey: true, keyPreview: previewKey(newKey) });
      setNewKey("");
      toast("Key replaced");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="animate-rise-in p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-11 place-items-center rounded-[12px] bg-white/[0.05]">
          <BrandMark connection={connection} size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <input
            value={connection.name}
            onChange={(e) => updateConnection(connection.id, { name: e.target.value })}
            aria-label="Provider name"
            className="w-full rounded-md bg-transparent text-[16px] font-medium text-ink outline-none hover:bg-white/[0.03] focus:bg-white/[0.05]"
          />
          <p className="text-[12px] text-ink-tertiary">
            {preset?.name ?? "Custom"} · {connection.lastTest ? (connection.lastTest.ok ? connection.lastTest.message : "Last test failed") : "Not tested yet"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-ink-secondary">Enabled</span>
          <Switch label="Enabled" checked={connection.enabled} onChange={(v) => updateConnection(connection.id, { enabled: v })} />
        </div>
      </div>

      {connection.lastTest && !connection.lastTest.ok && (
        <p className="mt-3 break-words rounded-[9px] bg-[#ff6b62]/[0.08] px-3 py-2 text-[12px] text-[#ffb1ab] ring-1 ring-[#ff6b62]/20">{connection.lastTest.message}</p>
      )}

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <Card title="Connection">
          <Field label="Base URL" hint={connection.hasKey ? "The key only goes to this address. Pointing it at another site means entering the key again." : undefined}>
            <input
              value={connection.baseUrl}
              onChange={(e) => updateConnection(connection.id, { baseUrl: e.target.value })}
              spellCheck={false}
              className={`${inputCls} font-mono`}
            />
          </Field>
          <Field label="API key" hint={connection.hasKey ? `Stored · ${connection.keyPreview ?? "••••"}` : preset?.needsKey === false ? "Not needed for this server" : "No key stored"}>
            <div className="flex gap-2">
              <input
                type="password"
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder={connection.hasKey ? "Paste a new key to replace it" : preset?.keyPlaceholder ?? "API key"}
                autoComplete="off"
                className={`${inputCls} font-mono`}
              />
              <button
                type="button"
                disabled={newKey.trim().length < 8 || busy === "key"}
                onClick={() => void replaceKey()}
                className="h-9 shrink-0 rounded-[9px] bg-white/[0.08] px-3 text-[12.5px] text-ink transition hover:bg-white/[0.12] disabled:opacity-40"
              >
                Save
              </button>
            </div>
          </Field>
          <button
            type="button"
            onClick={() => void retest()}
            disabled={busy === "test"}
            className="flex h-8 items-center gap-2 rounded-[8px] bg-white/[0.06] px-3 text-[12.5px] text-ink transition hover:bg-white/[0.1] disabled:opacity-50"
          >
            <RefreshCw size={13} className={busy === "test" ? "animate-spin" : ""} />
            {busy === "test" ? "Testing…" : "Test & refresh models"}
          </button>
        </Card>

        <Card title="Used by">
          {users.length === 0 ? (
            <p className="text-[12.5px] text-ink-tertiary">No agent uses this provider yet. Pick one of its models in an agent's model menu.</p>
          ) : (
            <ul className="space-y-1">
              {users.map((b) => (
                <li key={b.id} className="flex items-center justify-between text-[12.5px]">
                  <span className="text-ink">{b.name}</span>
                  <span className="truncate pl-3 text-ink-tertiary">{splitModelRef(b.modelId).modelId}</span>
                </li>
              ))}
            </ul>
          )}
          {connection.models.length > 0 && (
            <button
              type="button"
              onClick={() => offerSwitchAll(connection)}
              className="mt-3 flex items-center gap-1.5 text-[12px] text-accent hover:underline"
            >
              <Sparkles size={12} /> Use {connection.models[0]!.label} for every agent
            </button>
          )}
        </Card>
      </div>

      <Card title={`Models · ${connection.models.length}`} className="mt-3">
        <div className="flex flex-wrap gap-2">
          <label className="flex h-8 min-w-[160px] flex-1 items-center gap-2 rounded-[8px] bg-field px-2.5 text-ink-tertiary ring-1 ring-white/[0.06]">
            <Search size={13} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter models" className="w-full bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-tertiary" />
          </label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const id = manual.trim();
              if (!id || connection.models.some((m) => m.id === id)) return;
              updateConnection(connection.id, { models: [...connection.models, { id, label: prettyModelName(id) }] });
              setManual("");
            }}
            className="flex gap-2"
          >
            <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Add a model id" spellCheck={false} className="h-8 w-[180px] rounded-[8px] bg-field px-2.5 font-mono text-[12px] text-ink outline-none ring-1 ring-white/[0.06] placeholder:font-sans placeholder:text-ink-tertiary focus:ring-white/20" />
            <button type="submit" className="h-8 rounded-[8px] bg-white/[0.08] px-3 text-[12px] text-ink hover:bg-white/[0.12]">Add</button>
          </form>
        </div>
        <ul className="mt-2 max-h-[220px] overflow-y-auto">
          {models.map((m) => (
            <li key={m.id} className="group flex items-center gap-2 rounded-[7px] px-2 py-1.5 text-[12.5px] hover:bg-white/[0.04]">
              <span className="min-w-0 flex-1 truncate text-ink">{m.label}</span>
              <span className="truncate font-mono text-[11px] text-ink-tertiary">{m.id}</span>
              <button
                type="button"
                aria-label={`Remove ${m.label}`}
                onClick={() => updateConnection(connection.id, { models: connection.models.filter((x) => x.id !== m.id) })}
                className="grid size-5 place-items-center rounded text-ink-tertiary opacity-0 transition group-hover:opacity-100 hover:text-[#ff6b62]"
              >
                <X size={12} />
              </button>
            </li>
          ))}
          {models.length === 0 && <li className="px-2 py-3 text-[12px] text-ink-tertiary">No models. Use “Test & refresh models”, or add an id by hand.</li>}
        </ul>
      </Card>

      <div className="mt-4 flex items-center justify-end gap-2">
        {confirmDelete ? (
          <div className="flex animate-pop-in items-center gap-2 text-[12.5px]">
            <span className="text-ink-secondary">Remove {connection.name} and its key?</span>
            <button type="button" onClick={() => setConfirmDelete(false)} className="h-8 rounded-[8px] px-3 text-ink-secondary hover:bg-white/[0.06]">Cancel</button>
            <button
              type="button"
              onClick={() => {
                void removeConnection(connection.id);
                toast(`${connection.name} removed`);
                onRemoved();
              }}
              className="h-8 rounded-[8px] bg-[#ff6b62]/15 px-3 text-[#ff8a83] hover:bg-[#ff6b62]/25"
            >
              Remove
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} className="flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] text-ink-tertiary transition hover:bg-[#ff6b62]/12 hover:text-[#ff6b62]">
            <Trash2 size={13} /> Remove provider
          </button>
        )}
      </div>
    </div>
  );
}

function offerSwitchAll(connection: ProviderConnection) {
  const first = connection.models[0];
  if (!first) return;
  const ref = modelRef(connection.id, first.id);
  setState((s) => ({ bots: s.bots.map((b) => ({ ...b, modelId: ref })) }));
  setPrefs({ defaultModel: ref });
  toast(`Every agent now uses ${first.label}`);
}

const inputCls =
  "h-9 w-full rounded-[9px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.07] transition placeholder:text-ink-tertiary focus:ring-white/20";

function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between gap-3">
        <span className="text-[12.5px] text-ink">{label}</span>
        {hint && <span className="text-[11px] text-ink-tertiary">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function Card({ title, children, className = "" }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`space-y-3 rounded-[12px] bg-card p-3.5 ring-1 ring-white/[0.05] ${className}`}>
      <h4 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">{title}</h4>
      {children}
    </section>
  );
}
