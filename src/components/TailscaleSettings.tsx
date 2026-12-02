import { useEffect, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import type { TailscaleStatus } from "../desktop";
import { toast } from "../state/actions";
import { Switch } from "./Sheet";

type RowCmp = (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement;

const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

/** Settings → Other apps: reach this computer's Bot API from your other devices over Tailscale. */
export function TailscaleSettings({ Row }: { Row: RowCmp }) {
  const api = window.desktop?.botApi;
  const [ts, setTs] = useState<TailscaleStatus | null>(null);
  const [apiOn, setApiOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    if (!api?.tailscale) return;
    void Promise.all([api.tailscale(), api.status()])
      .then(([t, a]) => {
        setTs(t);
        setApiOn(a.running);
      })
      .catch(() => undefined);
  };
  useEffect(() => {
    refresh();
    // the Tailscale app and the Bot API switch both change outside this row
    const t = window.setInterval(refresh, 10_000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!api?.tailscale || !api.publishToTailnet) return null;

  const flip = (on: boolean) => {
    setBusy(true);
    setError(null);
    void api.publishToTailnet!(on)
      .then((t) => {
        setTs(t);
        toast(on ? "Reachable from your tailnet" : "No longer on your tailnet");
      })
      .catch((e: unknown) => setError(cleanError(e)))
      .finally(() => setBusy(false));
  };

  const ready = ts?.state === "running" && ts.https;
  const blocked = busy || (!!ts && !ts.published && (!ready || !apiOn));
  const hint = !ts
    ? "Checking Tailscale on this computer…"
    : ts.state === "missing"
      ? "Lets your phone and other computers reach the Bot API from anywhere, privately. Needs Tailscale on this computer."
      : ts.state !== "running"
        ? "Tailscale is installed but not connected. Open the Tailscale app and sign in."
        : !ts.https
          ? "Turn on HTTPS certificates for your tailnet first: Tailscale admin console → DNS → HTTPS Certificates."
          : !apiOn && !ts.published
            ? "Turn on the Bot API above first; this makes it reachable from devices on your tailnet."
            : "Only devices on your tailnet can reach it, and every call still needs an agent key or webhook secret.";

  return (
    <>
      <Row label="Reach from your devices · Tailscale" hint={hint}>
        {!ts ? (
          <Loader2 size={14} className="animate-spin text-ink-tertiary" />
        ) : ts.state === "missing" ? (
          <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" className="text-[12px] text-accent hover:underline">
            Get Tailscale
          </a>
        ) : (
          <span className={blocked ? "pointer-events-none opacity-40" : ""} aria-disabled={blocked}>
            <Switch label="Reach from your devices over Tailscale" checked={ts.published} onChange={flip} />
          </span>
        )}
      </Row>
      {ts?.published && ts.url && (
        <div className="space-y-1 px-3.5 pb-3">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-[7px] bg-field px-2 py-1.5 font-mono text-[11.5px] text-ink ring-1 ring-white/[0.07]">{ts.url}</code>
            <button
              type="button"
              aria-label="Copy the address"
              title="Copy the address"
              onClick={() =>
                void navigator.clipboard
                  .writeText(ts.url!)
                  .then(() => toast("Address copied"))
                  .catch(() => toast("Couldn't copy"))
              }
              className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.06] hover:text-ink"
            >
              <Copy size={12} />
            </button>
          </div>
          <p className="text-[11px] leading-4 text-ink-tertiary">
            On a device on your tailnet, use this address instead of http://127.0.0.1 and the port: agent messages go to /v1/bots/&lt;agent&gt;/messages, webhooks to
            /v1/hooks/&lt;hook&gt;. The very first connection can take a minute while Tailscale gets its certificate. Calls show in the Audit log with who made them.
          </p>
        </div>
      )}
      {ts?.wanted && !ts.published && !error && ts.error && <p className="px-3.5 pb-3 text-[11.5px] text-danger">{ts.error}</p>}
      {ts?.portTaken && !ts.published && <p className="px-3.5 pb-3 text-[11.5px] text-ink-tertiary">Port 8443 on your tailnet already serves something else on this computer; Clowder leaves it alone.</p>}
      {error && (
        <p role="alert" className="px-3.5 pb-3 text-[11.5px] text-danger">
          {error}
        </p>
      )}
    </>
  );
}
