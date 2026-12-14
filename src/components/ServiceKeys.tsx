import { useEffect, useId, useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import type { ServiceKey } from "../host/serviceKeys";
import { toast } from "../state/actions";

import { Select } from "./Select";
type GroupCmp = (p: { title: string; children: React.ReactNode }) => React.ReactElement;

const btn = "h-8 shrink-0 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const field = "h-8 w-full min-w-0 rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] placeholder:text-ink-tertiary focus:ring-white/25 disabled:opacity-50";
const label = "text-[11.5px] text-ink-secondary";

// ipc errors arrive as "Error invoking remote method '…': Error: <message>"
const clean = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^.*Error: /, "");

const EMPTY = { name: "", url: "", key: "", header: "Authorization", scheme: "bearer" as "bearer" | "raw", note: "" };

/** Settings → Vault → Service keys: keys for any API, used by agents through call_api. */
export function ServiceKeysGroup({ Group }: { Group: GroupCmp }) {
  const api = window.desktop?.serviceKeys;
  const [keys, setKeys] = useState<ServiceKey[]>([]);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();

  useEffect(() => {
    api
      ?.list()
      .then(setKeys)
      .catch((e: unknown) => setError(clean(e)));
  }, [api]);

  const set = (patch: Partial<typeof EMPTY>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError("");
  };

  const save = async () => {
    if (!api || busy) return;
    setBusy(true);
    try {
      const added = await api.add(draft);
      setKeys((k) => [...k, added]);
      setDraft(EMPTY);
      setAdding(false);
      toast(`${added.name} saved. Agents with web tools can use it, and ask you before each call unless you allow it in Permissions.`);
    } catch (e) {
      setError(clean(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (k: ServiceKey) => {
    if (!api) return;
    try {
      await api.remove(k.id);
    } catch (e) {
      return toast(clean(e));
    }
    setKeys((all) => all.filter((x) => x.id !== k.id));
    toast(`Key for ${k.name} removed`);
  };

  return (
    <Group title={`Service keys · ${keys.length}`}>
      <p className="px-3.5 pt-3 text-[12px] leading-5 text-ink-tertiary">
        Keys for any API (Stripe, Notion, your own service). Agents with web tools can call the API with them; the key is added to requests to
        its own address only, and agents never see it.
      </p>
      {!api && <p className="px-3.5 py-3 text-[12.5px] text-ink-tertiary">Service keys work in the desktop app.</p>}
      {error && !adding && (
        <p role="alert" className="px-3.5 py-3 text-[12px] text-[#ff8a80]">
          {error}
        </p>
      )}
      {api && keys.length === 0 && !adding && !error && <p className="px-3.5 py-3 text-[12.5px] text-ink-tertiary">No service keys yet.</p>}
      {keys.map((k) => (
        <div key={k.id} className="flex items-center gap-3 px-3.5 py-2.5">
          <KeyRound size={14} className="shrink-0 text-ink-tertiary" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] text-ink">{k.name}</p>
            <p className="truncate text-[11.5px] text-ink-tertiary" title={k.note || undefined}>
              {k.origin.replace(/^https:\/\//, "")} · {k.header}
              {k.note ? ` · ${k.note}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void remove(k)}
            className="grid size-7 shrink-0 place-items-center rounded-md text-ink-tertiary transition hover:bg-[#ff6b62]/12 hover:text-[#ff6b62]"
            aria-label={`Remove key for ${k.name}`}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      {api && !adding && (
        <div className="px-3.5 py-3">
          <button type="button" className={btn} onClick={() => setAdding(true)}>
            Add a service key
          </button>
        </div>
      )}
      {api && adding && (
        <form
          className="grid grid-cols-1 gap-3 px-3.5 py-3 sm:grid-cols-2"
          aria-describedby={error ? `${id}-err` : undefined}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="flex flex-col gap-1">
            <span className={label}>Name</span>
            <input className={field} value={draft.name} maxLength={40} placeholder="Stripe" onChange={(e) => set({ name: e.target.value })} disabled={busy} required autoFocus />
          </label>
          <label className="flex flex-col gap-1">
            <span className={label}>API address</span>
            <input className={field} value={draft.url} placeholder="https://api.stripe.com" inputMode="url" aria-describedby={`${id}-url`} onChange={(e) => set({ url: e.target.value })} disabled={busy} required />
            <span id={`${id}-url`} className="text-[11px] leading-4 text-ink-tertiary">
              Use the API's own address. On a shared host, any page there could receive the key.
            </span>
          </label>
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className={label}>Key</span>
            <input className={field} type="password" autoComplete="off" value={draft.key} placeholder="Paste the key; it won't be shown again" onChange={(e) => set({ key: e.target.value })} disabled={busy} required />
          </label>
          <label className="flex flex-col gap-1">
            <span className={label}>Header</span>
            <input className={field} value={draft.header} maxLength={60} onChange={(e) => set({ header: e.target.value })} disabled={busy} />
          </label>
          <label className="flex flex-col gap-1">
            <span className={label}>Format</span>
            <Select className={field} value={draft.scheme} onChange={(e) => set({ scheme: e.target.value as "bearer" | "raw" })} disabled={busy}>
              <option value="bearer">Bearer &lt;key&gt;</option>
              <option value="raw">The key as is</option>
            </Select>
          </label>
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className={label}>Note for agents (optional)</span>
            <input className={field} value={draft.note} maxLength={200} placeholder="Test-mode account; read-only" onChange={(e) => set({ note: e.target.value })} disabled={busy} />
          </label>
          {error && (
            <p id={`${id}-err`} role="alert" className="text-[12px] text-[#ff8a80] sm:col-span-2">
              {error}
            </p>
          )}
          <div className="flex gap-2 sm:col-span-2">
            <button type="submit" className={btn} disabled={busy || !draft.name.trim() || !draft.url.trim() || !draft.key.trim()}>
              {busy ? "Saving…" : "Save key"}
            </button>
            <button
              type="button"
              className="h-8 rounded-[8px] px-3 text-[12px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink"
              onClick={() => {
                setAdding(false);
                setDraft(EMPTY);
                setError("");
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </Group>
  );
}
