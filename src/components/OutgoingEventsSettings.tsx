import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Copy, Plus, Send, Trash2 } from "lucide-react";
import type { OutgoingEndpoint, OutgoingEventType } from "../desktop";
import { toast } from "../state/actions";
import { Switch } from "./Sheet";
import { NODE_SNIPPET, PY_SNIPPET } from "../lib/webhookSnippets";

type RowCmp = (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement;

const smallBtn = "h-8 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const field = "h-8 w-full rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07] placeholder:text-ink-tertiary focus:ring-white/20";
const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

export const EVENT_LABELS: Record<OutgoingEventType, string> = {
  "run.finished": "A run finished",
  "approval.needed": "An approval is waiting",
  "task.changed": "A task changed status",
  "automation.failed": "An automation failed",
};
const ALL_EVENTS = Object.keys(EVENT_LABELS) as OutgoingEventType[];

const copy = (text: string, what: string) =>
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast(`${what} copied`))
    .catch(() => undefined);

function VerifyHelp() {
  const [lang, setLang] = useState<"node" | "python">("node");
  const code = lang === "node" ? NODE_SNIPPET : PY_SNIPPET;
  return (
    <div className="space-y-1.5 rounded-[10px] bg-white/[0.03] p-2.5 ring-1 ring-white/[0.06]">
      <p className="text-[11.5px] leading-4 text-ink-tertiary">
        Each delivery is a POST of {"{"}id, type, at, data{"}"} with a <code className="text-ink-secondary">Clowder-Signature: t=…,v1=…</code> header: an HMAC-SHA256 of
        "&lt;t&gt;.&lt;body&gt;" with your signing secret. Check it before trusting the event. Failed deliveries are retried for about two days.
      </p>
      <div className="flex items-center gap-1.5">
        {(["node", "python"] as const).map((l) => (
          <button key={l} type="button" onClick={() => setLang(l)} aria-pressed={lang === l} className={`h-7 rounded-[7px] px-2.5 text-[11.5px] transition ${lang === l ? "bg-white/[0.08] text-ink" : "text-ink-tertiary hover:text-ink"}`}>
            {l === "node" ? "Node" : "Python"}
          </button>
        ))}
        <button type="button" onClick={() => copy(code, "Snippet")} className="ml-auto flex h-7 items-center gap-1 px-2 text-[11.5px] text-ink-secondary hover:text-ink">
          <Copy size={11} /> Copy
        </button>
      </div>
      <pre className="max-h-[180px] overflow-auto rounded-[8px] bg-black/30 p-2 text-[11px] leading-4 text-ink-secondary">{code}</pre>
    </div>
  );
}

function AddEndpoint({ onAdded, onCancel }: { onAdded: (secret: string) => void; onCancel: () => void }) {
  const api = window.desktop?.outgoing;
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<OutgoingEventType[]>(["run.finished", "automation.failed"]);
  const [includeResult, setIncludeResult] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (e: OutgoingEventType) => setEvents((list) => (list.includes(e) ? list.filter((x) => x !== e) : [...list, e]));
  const save = () => {
    if (!api) return;
    setBusy(true);
    setError(null);
    void api
      .add({ url: url.trim(), events, includeResult })
      .then((r) => onAdded(r.secret))
      .catch((e: unknown) => setError(cleanError(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="space-y-2.5 px-3.5 pb-3">
      <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.example.com/clowder" aria-label="Endpoint address" className={field} autoFocus />
      <div className="grid grid-cols-2 gap-1.5">
        {ALL_EVENTS.map((e) => (
          <label key={e} className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-secondary">
            <input type="checkbox" checked={events.includes(e)} onChange={() => toggle(e)} className="accent-[var(--color-accent)]" />
            {EVENT_LABELS[e]}
          </label>
        ))}
      </div>
      <label className="flex items-start justify-between gap-3">
        <span>
          <span className="block text-[12.5px] text-ink">Include the result text</span>
          <span className="block text-[11.5px] leading-4 text-ink-tertiary">Adds the first line of each finished run's reply. Off: only ids, names and outcomes leave this computer.</span>
        </span>
        <Switch label="Include the result text" checked={includeResult} onChange={setIncludeResult} />
      </label>
      <VerifyHelp />
      {error && <p className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-8 px-2 text-[12px] text-ink-tertiary hover:text-ink">
          Cancel
        </button>
        <button type="button" disabled={busy || !url.trim() || !events.length} onClick={save} className={smallBtn}>
          Add endpoint
        </button>
      </div>
    </div>
  );
}

function SecretReveal({ secret, onDone }: { secret: string; onDone: () => void }) {
  return (
    <div className="mx-3.5 mb-3 space-y-1.5 rounded-[9px] bg-accent/10 p-2 ring-1 ring-accent/30">
      <p className="text-[11.5px] text-ink">Signing secret: copy it now, it won't be shown again.</p>
      <div className="flex gap-1.5">
        <code className="min-w-0 flex-1 truncate rounded-[7px] bg-black/30 px-2 py-1.5 text-[11.5px] text-ink">{secret}</code>
        <button type="button" aria-label="Copy signing secret" onClick={() => copy(secret, "Signing secret")} className={smallBtn}>
          <Copy size={12} />
        </button>
      </div>
      <button type="button" onClick={onDone} className="text-[11.5px] text-ink-secondary hover:text-ink">
        I've saved it
      </button>
    </div>
  );
}

const time = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const STATUS_TONE: Record<OutgoingEndpoint["log"][number]["status"], string> = {
  delivered: "text-[#3ecf8e]",
  retrying: "text-[#f5c46b]",
  failed: "text-danger",
  dropped: "text-danger",
};

function EndpointRow({ e, onChange }: { e: OutgoingEndpoint; onChange: (list: OutgoingEndpoint[]) => void }) {
  const api = window.desktop?.outgoing;
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  if (!api) return null;
  const refresh = () => void api.list().then(onChange).catch(() => undefined);
  return (
    <div className="px-3.5 py-2.5">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {open ? <ChevronDown size={13} className="shrink-0 text-ink-tertiary" /> : <ChevronRight size={13} className="shrink-0 text-ink-tertiary" />}
          <span className="min-w-0">
            <span className="block truncate text-[12.5px] text-ink" title={e.display}>
              {e.display}
            </span>
            <span className="block truncate text-[11px] text-ink-tertiary">
              {e.events.map((x) => EVENT_LABELS[x]).join(" · ")}
              {e.includeResult ? " · with result text" : ""}
              {e.pending ? ` · ${e.pending} waiting to retry` : ""}
            </span>
          </span>
        </button>
        <button
          type="button"
          title="Send test event"
          aria-label="Send test event"
          disabled={testing}
          onClick={() => {
            setTesting(true);
            void api
              .test(e.id)
              .then((line) => toast(line.status === "delivered" ? "Test event delivered" : `Test event failed: ${line.note ?? "no answer"}`))
              .catch((err: unknown) => toast(cleanError(err)))
              .finally(() => {
                setTesting(false);
                refresh();
              });
          }}
          className="flex h-8 items-center gap-1 rounded-[8px] px-2 text-[12px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink disabled:opacity-40"
        >
          <Send size={12} /> Test
        </button>
        <Switch label={`Send events to ${e.display}`} checked={e.enabled} onChange={(on) => void api.update(e.id, { enabled: on }).then(onChange).catch((err: unknown) => toast(cleanError(err)))} />
        <button
          type="button"
          aria-label={`Remove ${e.display}`}
          onClick={() => {
            if (!window.confirm(`Stop sending events to ${e.display}? Waiting deliveries are dropped.`)) return;
            void api.remove(e.id).then(onChange).catch((err: unknown) => toast(cleanError(err)));
          }}
          className="flex size-8 items-center justify-center rounded-[8px] text-ink-tertiary transition hover:bg-white/[0.06] hover:text-danger"
        >
          <Trash2 size={13} />
        </button>
      </div>
      {open && (
        <div className="mt-2 space-y-2 pl-5">
          <label className="flex items-center justify-between gap-3 text-[12px] text-ink-secondary">
            Include the result text
            <Switch label="Include the result text" checked={e.includeResult} onChange={(on) => void api.update(e.id, { includeResult: on }).then(onChange).catch((err: unknown) => toast(cleanError(err)))} />
          </label>
          <p className="text-[11.5px] text-ink-tertiary">Last {Math.min(50, e.log.length)} deliveries</p>
          {e.log.length === 0 ? (
            <p className="text-[11.5px] text-ink-tertiary">Nothing sent yet.</p>
          ) : (
            <div className="max-h-[220px] overflow-auto rounded-[8px] ring-1 ring-white/[0.06]">
              <table className="w-full text-left text-[11.5px]">
                <thead className="text-ink-tertiary">
                  <tr>
                    <th className="px-2 py-1 font-normal">Time</th>
                    <th className="px-2 py-1 font-normal">Event</th>
                    <th className="px-2 py-1 font-normal">Status</th>
                    <th className="px-2 py-1 font-normal">Tries</th>
                  </tr>
                </thead>
                <tbody>
                  {e.log.map((l, i) => (
                    <tr key={`${l.eventId}-${l.attempts}-${i}`} className="border-t border-white/[0.05] text-ink-secondary">
                      <td className="whitespace-nowrap px-2 py-1">{time(l.at)}</td>
                      <td className="px-2 py-1">{l.event}</td>
                      <td className={`px-2 py-1 ${STATUS_TONE[l.status]}`} title={l.note}>
                        {l.status}
                        {l.note ? ` · ${l.note}` : ""}
                      </td>
                      <td className="px-2 py-1">{l.attempts}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Settings → Other apps → Outgoing events: tell other apps when things happen here. */
export function OutgoingEventsSettings({ Row }: { Row: RowCmp }) {
  const api = window.desktop?.outgoing;
  const [list, setList] = useState<OutgoingEndpoint[]>([]);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState("");
  useEffect(() => {
    if (!api) return;
    const load = () => void api.list().then(setList).catch(() => undefined);
    load();
    // deliveries and retries change the log in the background
    const t = window.setInterval(load, 15_000);
    return () => window.clearInterval(t);
  }, [api]);
  if (!api) return null;
  return (
    <>
      <Row label="Outgoing events" hint="Signed POSTs to another app (Zapier, n8n, your own script) when a run finishes, an approval waits, a task changes or an automation fails.">
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className={`${smallBtn} flex items-center gap-1.5`}>
            <Plus size={12} /> Add endpoint
          </button>
        )}
      </Row>
      {adding && (
        <AddEndpoint
          onCancel={() => setAdding(false)}
          onAdded={(s) => {
            setAdding(false);
            setSecret(s);
            void api.list().then(setList);
          }}
        />
      )}
      {secret && <SecretReveal secret={secret} onDone={() => setSecret("")} />}
      {list.map((e) => (
        <EndpointRow key={e.id} e={e} onChange={setList} />
      ))}
    </>
  );
}
