import { Cpu as CpuIcon } from "lucide-react";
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
import { CHATGPT_BASE_URL, CREDITS_OUT_MESSAGE, CREDITS_VAULT_ID, DEMO_MODEL, PRESETS, PROVIDER_TAGS, START_HERE, modelRef, prettyModelName, presetFor, setupSteps, splitModelRef, type ProviderPreset } from "../lib/providers";
import type { ChatGPTStatus } from "../host/chatgpt";
import { creditsAvailable, type CreditsStatus } from "../lib/crew";
import { getCrewPlan, useCrewPlan } from "../state/crew";
import { previewKey, removeKey, storeKey, vaultStatus } from "../lib/vault";
import { addConnection, removeConnection, setPrefs, toast, uid, updateConnection } from "../state/actions";
import { getState, setState, setUi, useApp } from "../state/store";
import type { ModelEntry, ProviderConnection } from "../types";
import { BrandMark } from "./ModelPicker";
import { Sheet, Switch } from "./Sheet";

type View = { kind: "list" } | { kind: "catalog" } | { kind: "configure"; preset: ProviderPreset } | { kind: "detail"; id: string };

export function ProvidersWindow({ onClose }: { onClose: () => void }) {
  const connections = useApp((s) => s.connections);
  const credits = creditsAvailable(useCrewPlan());
  const [view, setView] = useState<View>(() => {
    // opened from the welcome flow straight at one provider
    const wanted = getState().ui.providerPreset;
    const preset = wanted ? PRESETS.find((p) => p.kind === wanted && (p.kind !== "credits" || creditsAvailable(getCrewPlan()))) : undefined;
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
      icon={CpuIcon}
      subtitle="Sign in with your ChatGPT plan, or connect Claude or any other provider with your own API key. Every agent can then use its models."
      onClose={onClose}
      width="max-w-[980px]"
    >
      <div className="flex min-h-[520px] flex-col md:flex-row">
        {/* rail */}
        <nav className="flex shrink-0 flex-col bg-rail border-b border-white/[0.06] p-2 md:w-[250px] md:border-b-0 md:border-r">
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
                style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}
                className={`flex shrink-0 animate-rise-in items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition ${
                  selectedId === c.id ? "bg-accent/10 ring-1 ring-inset ring-accent/20" : "hover:bg-white/[0.045]"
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
          {view.kind === "catalog" && <Catalog credits={credits} onPick={(preset) => setView({ kind: "configure", preset })} />}
          {view.kind === "configure" && view.preset.kind === "credits" && (
            <CreditsConnect onBack={() => setView({ kind: "catalog" })} onDone={(id) => setView({ kind: "detail", id })} />
          )}
          {view.kind === "configure" && view.preset.signIn && (
            <ChatGPTConnect onBack={() => setView({ kind: "catalog" })} onDone={(id) => setView({ kind: "detail", id })} />
          )}
          {view.kind === "configure" && !view.preset.signIn && view.preset.kind !== "credits" && (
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

function Catalog({ credits, onPick }: { credits: boolean; onPick: (preset: ProviderPreset) => void }) {
  const [query, setQuery] = useState("");
  // Clowder credits are listed only for a paid crew
  const visible = PRESETS.filter((p) => (credits || p.kind !== "credits") && `${p.name} ${p.blurb}`.toLowerCase().includes(query.trim().toLowerCase()));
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
        <div className="panel-feature mb-5 rounded-[14px] bg-card p-3.5 ring-1 ring-white/[0.06]">
          <p className="text-[13px] font-medium text-ink">Recommended providers</p>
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
            style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}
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
              <span className="mt-1.5 block text-[10.5px] text-ink-tertiary">{preset.signIn ? "Sign in · no key" : preset.kind === "credits" ? "Prepaid · no key" : preset.needsKey ? "API key" : "No key · local"}</span>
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
    const result = connection.kind === "chatgpt" ? await testPlan() : connection.kind === "credits" ? await testCredits() : await testConnection(connection);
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
        {connection.kind === "chatgpt" ? (
          <ChatGPTAccount connection={connection} busy={busy === "test"} onRetest={() => void retest()} />
        ) : connection.kind === "credits" ? (
          <CreditsAccount busy={busy === "test"} onRetest={() => void retest()} />
        ) : (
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
        )}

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

/* ------------------------------------------------------------ ChatGPT plan */

const MANAGE_USAGE = "https://chatgpt.com/settings/usage";

/** The plan's models through the main process, which renews the sign-in first. */
async function testPlan(): Promise<{ ok: boolean; message: string; models?: ModelEntry[] }> {
  const api = window.desktop?.chatgpt;
  if (!api) return { ok: false, message: "A ChatGPT plan works in the desktop app only." };
  try {
    const models = await api.models();
    return { ok: true, message: `Using your ChatGPT plan · ${models.length} model${models.length === 1 ? "" : "s"}`, models };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error) };
  }
}

/** Clowder credits are tested in the main process, which holds the crew's key. */
async function testCredits(): Promise<{ ok: boolean; message: string; models?: ModelEntry[] }> {
  const api = window.desktop?.credits;
  if (!api) return { ok: false, message: "Clowder credits work in the desktop app." };
  try {
    const models = await api.test();
    return { ok: true, message: `Using your crew's credits · ${models.length} model${models.length === 1 ? "" : "s"}`, models };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error) };
  }
}

function useChatGPTStatus(): ChatGPTStatus | null {
  const [status, setStatus] = useState<ChatGPTStatus | null>(null);
  useEffect(() => {
    const api = window.desktop?.chatgpt;
    if (!api) return;
    void api.status().then(setStatus).catch(() => undefined);
    return api.onChange(setStatus);
  }, []);
  return status;
}

function ChatGPTConnect({ onBack, onDone }: { onBack: () => void; onDone: (id: string) => void }) {
  const api = window.desktop?.chatgpt;
  const preset = presetFor("chatgpt")!;
  const existing = useApp((s) => s.connections.find((c) => c.kind === "chatgpt"));
  const status = useChatGPTStatus();
  const [background, setBackground] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [welcome, setWelcome] = useState<string | null>(null);

  // one ChatGPT account per app: a second "add" shows the one already there
  useEffect(() => {
    if (existing && !welcome) onDone(existing.id);
  }, [existing, welcome, onDone]);

  const finish = async () => {
    const result = await testPlan();
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    const id = uid("conn");
    const models = result.models ?? [];
    // the welcome first, so the "already connected" redirect doesn't skip it
    setWelcome(id);
    addConnection({ id, kind: "chatgpt", name: preset.name, baseUrl: CHATGPT_BASE_URL, models, enabled: true, hasKey: true, createdAt: Date.now(), lastTest: { ok: true, at: Date.now(), message: result.message }, background });
    offerSwitch(id, models);
  };

  const signIn = async () => {
    if (!api) return;
    setBusy(true);
    setFailure(null);
    try {
      const after = await api.signIn();
      if (after.connected) await finish();
      else if (after.planDenied) setFailure("You signed in, but Clowder wasn't allowed to use your ChatGPT plan. Try again and allow it, or pick another provider.");
      else if (after.error) setFailure(after.error);
    } catch (error) {
      setFailure(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error));
    } finally {
      setBusy(false);
    }
  };

  if (welcome) {
    return (
      <div className="grid min-h-[420px] animate-rise-in place-items-center p-6">
        <div className="max-w-[420px] animate-pop-in rounded-[14px] bg-card p-5 text-center ring-1 ring-white/[0.06]">
          <span className="mx-auto grid size-11 place-items-center rounded-[12px] bg-white/[0.05] text-[20px] font-semibold" style={{ color: preset.color }}>
            {preset.glyph}
          </span>
          <h3 className="mt-3 text-[16px] font-medium text-ink">You're using your ChatGPT plan</h3>
          <p className="mt-1.5 text-[12.5px] leading-5 text-ink-secondary">
            Agents on these models now run on your ChatGPT plan and share its usage limits with your other apps. Clowder doesn't charge anything for it.
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <a href={MANAGE_USAGE} target="_blank" rel="noreferrer" className="flex h-9 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              Manage usage <ExternalLink size={11} />
            </a>
            <button type="button" onClick={() => onDone(welcome)} className="h-9 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110">
              Got it
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-rise-in p-4">
      <button type="button" onClick={() => { if (status?.signingIn) void api?.cancel(); onBack(); }} className="mb-3 flex items-center gap-1 text-[12px] text-ink-tertiary hover:text-ink">
        <ArrowLeft size={13} /> All providers
      </button>
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-[12px] bg-white/[0.05] text-[20px] font-semibold" style={{ color: preset.color }}>
          {preset.glyph}
        </span>
        <div>
          <h3 className="text-[16px] font-medium text-ink">Use your ChatGPT plan</h3>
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

      {!api ? (
        <p className="mt-5 max-w-[520px] text-[12.5px] text-ink-secondary">A ChatGPT plan works in the Clowder desktop app only, so your sign-in stays on your own computer.</p>
      ) : (
        <div className="mt-5 max-w-[520px] space-y-3.5">
          <BackgroundSwitch checked={background} onChange={setBackground} />

          {failure && (
            <div className="animate-pop-in rounded-[10px] bg-[#ff6b62]/[0.08] p-3 ring-1 ring-[#ff6b62]/25">
              <p className="text-[12.5px] font-medium text-[#ffb1ab]">Couldn't use your ChatGPT plan</p>
              <p className="mt-0.5 break-words text-[12px] text-ink-secondary">{failure}</p>
            </div>
          )}

          {status?.signingIn ? (
            <div className="animate-pop-in space-y-2 rounded-[10px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
              <p className="flex items-center gap-2 text-[12.5px] text-ink">
                <Loader2 size={14} className="animate-spin" /> Waiting for you to sign in in your browser…
              </p>
              <div className="flex gap-2">
                {status.link && (
                  <button type="button" onClick={() => void navigator.clipboard.writeText(status.link!).then(() => toast("Sign-in link copied"))} className="h-8 rounded-[8px] bg-white/[0.06] px-3 text-[12px] text-ink hover:bg-white/[0.1]">
                    Copy the sign-in link
                  </button>
                )}
                <button type="button" onClick={() => void api.cancel()} className="h-8 rounded-[8px] px-3 text-[12px] text-ink-secondary hover:bg-white/[0.06]">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void signIn()}
                className="flex h-9 items-center gap-2 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary"
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
                {busy ? "Checking your plan…" : "Sign in with ChatGPT"}
              </button>
              <span className="text-[11.5px] text-ink-tertiary">Your sign-in is kept encrypted on this computer and only sent to OpenAI.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Clowder credits: one connection with the fixed id "credits", added without a key. */
function CreditsConnect({ onBack, onDone }: { onBack: () => void; onDone: (id: string) => void }) {
  const preset = presetFor("credits")!;
  const existing = useApp((s) => s.connections.some((c) => c.id === CREDITS_VAULT_ID));
  const [out, setOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // a second "add" shows the one already there
  useEffect(() => {
    if (existing) onDone(CREDITS_VAULT_ID);
  }, [existing, onDone]);

  useEffect(() => {
    let live = true;
    void window.desktop?.credits
      ?.status()
      // the crew's credits and this person's own both count
      .then((s) => live && setOut(creditsLeft(s) <= 0))
      .catch((e) => live && setStatusError(creditsError(e)));
    return () => {
      live = false;
    };
  }, []);

  const use = async () => {
    setBusy(true);
    setFailure(null);
    const result = await testCredits();
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    const models = result.models ?? [];
    if (!getState().connections.some((c) => c.id === CREDITS_VAULT_ID)) {
      addConnection({ id: CREDITS_VAULT_ID, kind: "credits", name: preset.name, baseUrl: preset.baseUrl, models, enabled: true, hasKey: false, createdAt: Date.now(), lastTest: { ok: true, at: Date.now(), message: result.message } });
    }
    offerSwitch(CREDITS_VAULT_ID, models);
    toast("Clowder credits connected");
    onDone(CREDITS_VAULT_ID);
  };

  return (
    <div className="animate-rise-in p-4">
      <button type="button" onClick={onBack} className="mb-3 flex items-center gap-1 text-[12px] text-ink-tertiary hover:text-ink">
        <ArrowLeft size={13} /> All providers
      </button>
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-[12px] bg-white/[0.05] text-[20px] font-semibold" style={{ color: preset.color }}>
          {preset.glyph}
        </span>
        <div>
          <h3 className="text-[16px] font-medium text-ink">Use Clowder credits</h3>
          <p className="text-[12.5px] text-ink-secondary">{preset.blurb}</p>
        </div>
      </div>
      <div className="mt-5 max-w-[520px] space-y-3.5">
        {out && (
          <p role="status" className="rounded-[10px] bg-[#f5a524]/[0.08] p-3 text-[12.5px] text-ink-secondary ring-1 ring-[#f5a524]/25">
            {CREDITS_OUT_MESSAGE}
          </p>
        )}
        {statusError && !out && !failure && (
          <p role="alert" className="break-words rounded-[10px] bg-[#f5a524]/[0.08] p-3 text-[12.5px] text-ink-secondary ring-1 ring-[#f5a524]/25">
            {statusError}
          </p>
        )}
        {failure && (
          <div className="animate-pop-in rounded-[10px] bg-[#ff6b62]/[0.08] p-3 ring-1 ring-[#ff6b62]/25">
            <p className="text-[12.5px] font-medium text-[#ffb1ab]">Couldn't use Clowder credits</p>
            <p className="mt-0.5 break-words text-[12px] text-ink-secondary">{failure}</p>
          </div>
        )}
        <button
          type="button"
          disabled={busy || out}
          onClick={() => void use()}
          className="flex h-9 items-center gap-2 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} strokeWidth={2.4} />}
          {busy ? "Checking…" : "Use credits"}
        </button>
      </div>
    </div>
  );
}

/** Read-only card for Clowder credits: no address or key to edit. */
function CreditsAccount({ busy, onRetest }: { busy: boolean; onRetest: () => void }) {
  const [line, setLine] = useState("Checking your credits…");
  useEffect(() => {
    let live = true;
    const api = window.desktop?.credits;
    if (!api) {
      setLine("Clowder credits work in the desktop app.");
      return;
    }
    api
      .status()
      .then((s) => live && setLine(creditsLine(s)))
      .catch((e) => live && setLine(creditsError(e)));
    return () => {
      live = false;
    };
  }, []);
  return (
    <Card title="Clowder credits">
      <p className="text-[12.5px] text-ink">{line}</p>
      <p className="text-[11.5px] text-ink-tertiary">Your crew's credits first, then any you bought yourself. There is no API key to manage here.</p>
      <button
        type="button"
        onClick={onRetest}
        disabled={busy}
        className="flex h-8 items-center gap-2 rounded-[8px] bg-white/[0.06] px-3 text-[12.5px] text-ink transition hover:bg-white/[0.1] disabled:opacity-50"
      >
        <RefreshCw size={13} className={busy ? "animate-spin" : ""} />
        {busy ? "Testing…" : "Test & refresh models"}
      </button>
    </Card>
  );
}

const creditsDollars = (cents: number) => `$${(Math.max(0, Number.isFinite(cents) ? cents : 0) / 100).toFixed(2)}`;
const hasCrewCredits = (s: CreditsStatus) => typeof s.remainingCents === "number" || typeof s.balanceCents === "number";
/** Everything this person can spend: the crew's credits plus their own. */
const creditsLeft = (s: CreditsStatus) => Math.max(0, s.remainingCents ?? 0) + Math.max(0, s.own?.remainingCents ?? 0);
/** One line for a crew's credits, one's own, or both. */
function creditsLine(s: CreditsStatus): string {
  const crew = hasCrewCredits(s) ? `${creditsDollars(s.remainingCents ?? 0)} left of your crew's credits` : null;
  if (crew && s.own) return `${crew} · ${creditsDollars(s.own.remainingCents)} of your own`;
  if (crew) return crew;
  if (s.own) return `${creditsDollars(s.own.remainingCents)} left of your own credits`;
  return `${creditsDollars(0)} left`;
}
const creditsError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't load your credits.");

function BackgroundSwitch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-[10px] bg-white/[0.025] p-3 ring-1 ring-white/[0.06]">
      <span>
        <span className="block text-[12.5px] text-ink">Let automations use my plan while I'm away</span>
        <span className="mt-0.5 block text-[11.5px] leading-4 text-ink-tertiary">
          Off: scheduled automations and webhooks on this plan wait for you; Run now still works. Chats always work.
        </span>
      </span>
      <Switch label="Let automations use my ChatGPT plan while I'm away" checked={checked} onChange={onChange} />
    </div>
  );
}

function ChatGPTAccount({ connection, busy, onRetest }: { connection: ProviderConnection; busy: boolean; onRetest: () => void }) {
  const api = window.desktop?.chatgpt;
  const status = useChatGPTStatus();
  const [working, setWorking] = useState(false);

  const signIn = async () => {
    if (!api) return;
    setWorking(true);
    try {
      const after = await api.signIn();
      if (after.connected) onRetest();
      else if (after.error || after.planDenied) toast(after.error ?? "Clowder wasn't allowed to use your ChatGPT plan");
    } finally {
      setWorking(false);
    }
  };

  const signOut = async () => {
    if (!api) return;
    setWorking(true);
    try {
      const after = await api.signOut();
      updateConnection(connection.id, { lastTest: { ok: false, at: Date.now(), message: "Signed out of ChatGPT" } });
      toast(after.revoked ? "Signed out of ChatGPT" : "Signed out here. OpenAI didn't confirm it; you can also remove Clowder in ChatGPT's settings.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <Card title="ChatGPT account">
      {status?.connected ? (
        <>
          <p className="text-[12.5px] text-ink">
            Using your ChatGPT plan{status.email ? <span className="text-ink-tertiary"> · {status.email}</span> : null}
          </p>
          <a href={MANAGE_USAGE} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
            Manage usage <ExternalLink size={10} />
          </a>
        </>
      ) : (
        <p className="text-[12.5px] text-ink-secondary">
          {status?.signingIn ? "Waiting for you to sign in in your browser…" : status?.planDenied ? "Signed in, but Clowder isn't allowed to use your plan." : status?.error ?? "Not signed in. Agents on these models can't answer until you sign in."}
        </p>
      )}
      <BackgroundSwitch checked={!!connection.background} onChange={(v) => updateConnection(connection.id, { background: v })} />
      <div className="flex flex-wrap gap-2">
        {status?.connected ? (
          <>
            <button type="button" onClick={onRetest} disabled={busy} className="flex h-8 items-center gap-2 rounded-[8px] bg-white/[0.06] px-3 text-[12.5px] text-ink transition hover:bg-white/[0.1] disabled:opacity-50">
              <RefreshCw size={13} className={busy ? "animate-spin" : ""} />
              {busy ? "Checking…" : "Refresh models"}
            </button>
            <button type="button" onClick={() => void signOut()} disabled={working} className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink disabled:opacity-50">
              Sign out
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => (status?.signingIn ? void api?.cancel() : void signIn())}
            disabled={!api || (working && !status?.signingIn)}
            className="flex h-8 items-center gap-2 rounded-[8px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-50"
          >
            {status?.signingIn ? "Cancel" : "Sign in with ChatGPT"}
          </button>
        )}
      </div>
    </Card>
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
