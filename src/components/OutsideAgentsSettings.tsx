import { useEffect, useState } from "react";
import { Check, KeyRound, Loader2 } from "lucide-react";
import type { OutsideActivity, OutsideInstallPlan, OutsideInstallTarget, OutsideStatus } from "../desktop";
import { toast } from "../state/actions";
import { Switch } from "./Sheet";

type RowCmp = (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement;

const smallBtn = "h-8 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

const TARGETS: { id: OutsideInstallTarget; label: string }[] = [
  { id: "claude-code", label: "Add to Claude Code" },
  { id: "claude-desktop", label: "Add to Claude desktop" },
  { id: "codex", label: "Add to Codex" },
];

const time = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const TONE: Record<OutsideActivity["result"], string> = { ok: "text-[#3ecf8e]", failed: "text-[#f5c46b]", refused: "text-danger" };

/** Shows the exact config change; applies it only on Apply. */
function InstallPreview({ plan, onClose }: { plan: OutsideInstallPlan; onClose: () => void }) {
  const api = window.desktop?.outside;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = TARGETS.find((t) => t.id === plan.target)?.label ?? "";
  return (
    <div className="mx-3.5 mb-3 space-y-2 rounded-[10px] bg-white/[0.03] p-2.5 ring-1 ring-white/[0.08]">
      <p className="text-[12.5px] text-ink">{label}</p>
      {plan.state === "refused" ? (
        <p className="text-[12px] text-danger">{plan.reason}</p>
      ) : (
        <>
          {plan.state === "ready" && !result && <p className="text-[11.5px] text-ink-tertiary">This is the exact change. The entry starts Clowder's MCP server; it holds no token or key. A backup is kept next to the file.</p>}
          <pre className="max-h-[240px] overflow-auto whitespace-pre-wrap break-all rounded-[8px] bg-black/30 p-2 text-[11px] leading-4 text-ink-secondary">{result ?? plan.preview}</pre>
        </>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-8 px-2 text-[12px] text-ink-tertiary hover:text-ink">
          {plan.state === "ready" && !result ? "Cancel" : "Close"}
        </button>
        {plan.state === "ready" && !result && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!api) return;
              setBusy(true);
              setError(null);
              void api
                .apply(plan.target, plan.fingerprint)
                .then((r) => {
                  setResult(r.preview);
                  toast("Clowder added");
                })
                .catch((e: unknown) => setError(cleanError(e)))
                .finally(() => setBusy(false));
            }}
            className={`${smallBtn} flex items-center gap-1.5`}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Apply
          </button>
        )}
      </div>
    </div>
  );
}

/** Settings → Outside agents (MCP): Claude Code, Claude desktop or Codex can read, draft and stop. */
export function OutsideAgentsSettings({ Row }: { Row: RowCmp }) {
  const api = window.desktop?.outside;
  const [status, setStatus] = useState<OutsideStatus | null>(null);
  const [log, setLog] = useState<OutsideActivity[]>([]);
  const [plan, setPlan] = useState<OutsideInstallPlan | null>(null);
  const [loading, setLoading] = useState<OutsideInstallTarget | null>(null);
  useEffect(() => {
    if (!api) return;
    void api.status().then(setStatus).catch(() => undefined);
    void api.activity().then(setLog).catch(() => undefined);
    return api.onActivity((entry) => setLog((l) => [entry, ...l].slice(0, 200)));
  }, [api]);
  if (!api) return null;
  const enabled = !!status?.enabled;
  return (
    <>
      <Row
        label="Let outside agents use Clowder"
        hint="Claude Code, Claude desktop or Codex can read your threads, tasks and automations, draft messages, propose tasks, and stop runs or pause automations. They can never send, start or approve anything. Off: every call is refused."
      >
        <Switch label="Let outside agents use Clowder" checked={enabled} onChange={(on) => void api.enable(on).then(setStatus).catch((e: unknown) => toast(cleanError(e)))} />
      </Row>
      <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
        {TARGETS.map((t) => (
          <button
            key={t.id}
            type="button"
            disabled={loading !== null}
            onClick={() => {
              setLoading(t.id);
              void api
                .preview(t.id)
                .then(setPlan)
                .catch((e: unknown) => toast(cleanError(e)))
                .finally(() => setLoading(null));
            }}
            className={`${smallBtn} flex items-center gap-1.5`}
          >
            {loading === t.id && <Loader2 size={12} className="animate-spin" />}
            {t.label}
          </button>
        ))}
      </div>
      {plan && <InstallPreview key={`${plan.target}:${plan.fingerprint}`} plan={plan} onClose={() => setPlan(null)} />}
      <Row label="Revoke and rotate token" hint="Makes a new token for the connection. Any outside app that's still running must restart to reconnect.">
        <button
          type="button"
          disabled={!enabled}
          onClick={() => void api.rotate().then((s) => { setStatus(s); toast("New token made"); }).catch((e: unknown) => toast(cleanError(e)))}
          className={`${smallBtn} flex items-center gap-1.5`}
        >
          <KeyRound size={12} /> Rotate
        </button>
      </Row>
      <div className="px-3.5 py-3">
        <p className="mb-1.5 text-[12.5px] text-ink">Activity</p>
        {log.length === 0 ? (
          <p className="text-[11.5px] text-ink-tertiary">No calls yet. Every call, allowed or refused, shows here (the last 200).</p>
        ) : (
          <div className="max-h-[260px] overflow-auto rounded-[8px] ring-1 ring-white/[0.06]">
            <table className="w-full text-left text-[11.5px]">
              <thead className="text-ink-tertiary">
                <tr>
                  <th className="px-2 py-1 font-normal">Time</th>
                  <th className="px-2 py-1 font-normal">From</th>
                  <th className="px-2 py-1 font-normal">Tool</th>
                  <th className="px-2 py-1 font-normal">Arguments</th>
                  <th className="px-2 py-1 font-normal">Result</th>
                </tr>
              </thead>
              <tbody>
                {log.map((l, i) => (
                  <tr key={`${l.at}-${i}`} className="border-t border-white/[0.05] text-ink-secondary">
                    <td className="whitespace-nowrap px-2 py-1">{time(l.at)}</td>
                    <td className="whitespace-nowrap px-2 py-1">{l.client ?? ""}</td>
                    <td className="px-2 py-1 font-mono">{l.tool}</td>
                    <td className="max-w-[180px] truncate px-2 py-1" title={l.args}>
                      {l.args}
                    </td>
                    <td className={`px-2 py-1 ${TONE[l.result]}`} title={l.note}>
                      {l.result}
                      {l.note ? ` · ${l.note}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
