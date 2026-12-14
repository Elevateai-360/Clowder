import { useEffect, useRef, useState } from "react";
import type { ExternalWatch } from "../types";
import type { AppsStatus } from "../host/composio";
import { defaultWatch, watchApp } from "../lib/externalEvents";
import { AppConnectionSetup } from "./AppsPanel";

import { Select } from "./Select";
const field = "w-full rounded-[9px] bg-field px-3 py-2 text-[13px] text-ink ring-1 ring-white/[0.07] outline-none focus:ring-accent/50";
export function ExternalWatchFields({ value, botId, onChange }: { value?: ExternalWatch; botId: string; onChange: (v: ExternalWatch) => void }) {
  const w = value ?? defaultWatch("gmail");
  const app = watchApp(w), broker = window.desktop?.apps;
  const [status, setStatus] = useState<AppsStatus | null>(null);
  const [root, setRoot] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"checking" | "connecting" | null>(null);
  const [check, setCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const attempt = useRef(0);
  const checkKey = JSON.stringify(w);
  useEffect(() => { attempt.current++; setCheck(null); setBusy(null); return () => { attempt.current++; }; }, [checkKey]);
  useEffect(() => {
    let live = true;
    void broker?.refresh().then((s) => { if (live) setStatus(s); }).catch(() => { if (live) setError("Couldn't check app connections."); });
    const off = broker?.onStatus((s) => { if (live) setStatus(s); });
    return () => { live = false; off?.(); };
  }, [broker]);
  useEffect(() => { let live = true; void window.desktop?.files?.root(botId).then((v) => { if (live) setRoot(v); }); return () => { live = false; }; }, [botId]);
  const connected = status?.accounts.filter((a) => a.appId === app && a.status === "ACTIVE") ?? [];
  const checkConnection = async () => {
    const current = ++attempt.current;
    setBusy(connected.length ? "checking" : "connecting"); setCheck(null); setError("");
    try {
      if (!connected.length) {
        const next = await broker!.connect(app!);
        if (current !== attempt.current) return;
        setStatus(next);
        if (!next.accounts.some((a) => a.appId === app && a.status === "ACTIVE")) throw Error(next.error ?? "Sign-in is not complete. Connect and try again.");
        setBusy("checking");
      }
      if (!window.desktop?.events?.test) throw Error("Restart with the updated desktop app to check read access.");
      const result = await window.desktop.events.test(w);
      if (current === attempt.current) setCheck(result);
    } catch (e) { if (current === attempt.current) setCheck({ ok: false, message: e instanceof Error ? e.message : "Connection check failed. Retry." }); }
    finally { if (current === attempt.current) setBusy(null); }
  };
  const change = (patch: Partial<ExternalWatch>) => onChange({ ...w, ...patch } as ExternalWatch);
  const input = (label: string, val: string, update: (v: string) => void, placeholder?: string) => <label className="block space-y-1 text-[12.5px] text-ink-secondary"><span>{label}</span><input className={field} aria-label={label} value={val} placeholder={placeholder} onChange={(e) => update(e.target.value)} /></label>;
  return <div className="space-y-3">
    <label className="block space-y-1 text-[12.5px] text-ink-secondary"><span>Watch</span><Select className={field} aria-label="Watch source" value={w.kind} onChange={(e) => { setError(""); onChange(defaultWatch(e.target.value as ExternalWatch["kind"])); }}>
      <option value="gmail">Gmail · new messages</option><option value="calendar">Google Calendar · new or updated events</option><option value="github">GitHub · repository activity</option><option value="file">File · content changes</option>
    </Select></label>
    {w.kind === "gmail" && <>{input("Gmail search", w.query, (query) => change({ query }), "in:inbox from:someone@example.com")}<p className="text-[11.5px] leading-5 text-ink-tertiary">Use Gmail search terms. New matching messages trigger the task; marking an old message unread does not.</p></>}
    {w.kind === "calendar" && <>{input("Calendar ID", w.calendarId, (calendarId) => change({ calendarId }), "primary")}{input("Event search (optional)", w.query, (query) => change({ query }), "Project meeting")}</>}
    {w.kind === "github" && <><div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{input("Repository owner", w.owner, (owner) => change({ owner }), "your-team")}{input("Repository name", w.repo, (repo) => change({ repo }), "your-project")}</div><label className="block space-y-1 text-[12.5px] text-ink-secondary"><span>Activity</span><Select className={field} aria-label="GitHub activity" value={w.event} onChange={(e) => change({ event: e.target.value as "all" })}><option value="pull-request-opened">Pull request opened</option><option value="issue-opened">Issue opened</option><option value="push">Code pushed</option><option value="all">All repository activity</option></Select></label><p className="text-[11.5px] leading-5 text-ink-tertiary">GitHub may delay events for several minutes. Only activity visible to the connected account is available.</p></>}
    {w.kind === "file" ? <>{input("File path", w.path, (path) => change({ path }), "notes/report.md")}<p className="break-words text-[11.5px] leading-5 text-ink-tertiary">Working folder: {root ?? "Choose a folder in the agent's settings first."} Watches one existing text file up to 512 KB on this computer. The first check records its starting contents.</p></> : <div className="rounded-[10px] bg-sunken p-3 text-[12px] ring-1 ring-white/[0.06]">
      {!status?.configured ? <AppConnectionSetup status={status} onStatus={setStatus} pending={app} /> : <div className="flex flex-wrap items-center gap-2"><span className="flex-1 text-ink-secondary">{connected.length ? `${app === "calendar" ? "Google Calendar" : app === "gmail" ? "Gmail" : "GitHub"} signed in` : "Connect this app before saving."}</span><button type="button" disabled={!!busy} className="rounded-[8px] px-3 py-1.5 text-ink hover:bg-white/[0.06] disabled:opacity-40" onClick={() => void checkConnection()}>{busy === "connecting" ? "Connecting…" : busy === "checking" ? "Checking…" : check?.ok === false ? "Retry connection" : check?.ok ? "Check again" : connected.length ? "Check connection" : "Connect"}</button></div>}
      {check && <p role={check.ok ? "status" : "alert"} className={`mt-2 text-[12px] leading-5 ${check.ok ? "text-accent" : "text-danger"}`}>{check.ok ? check.message : `Failed · ${check.message}`}</p>}
      {status?.connecting.includes(app!) && <p className="mt-2 text-ink-secondary">Finish sign-in in your browser, then check the connection.</p>}
    </div>}
    <p className="text-[11.5px] leading-5 text-ink-tertiary">Checks {w.kind === "file" ? "about every 10 seconds" : "about every 2 minutes"} while Clowder is open. Saving starts from now; older changes are skipped. Changes found together share one run. Running the agent uses your selected AI provider.</p>
    {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
  </div>;
}
