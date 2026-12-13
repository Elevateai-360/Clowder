import { useRef, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, Plug, ArrowRight } from "lucide-react";
import { appConnected } from "../lib/appConnections";
import { applyAppStatus, chatAppAvailable, continueWithApp } from "../state/appConnections";
import { useApp } from "../state/store";
import { AppConnectionSetup } from "./AppsPanel";
import type { AppsStatus } from "../host/composio";

const button = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";
const clean = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

export function AppConnectionCard({ appId, reason, threadId, botId }: { appId: string; reason?: string; threadId: string; botId: string }) {
  const app = useApp((s) => s.apps.find((a) => a.id === appId));
  const status = useApp((s) => s.appStatus);
  const bot = useApp((s) => s.bots.find((b) => b.id === botId));
  const running = useApp((s) => s.running[threadId]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [setup, setSetup] = useState(false);
  const [linkAction, setLinkAction] = useState<"open" | "copy" | null>(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const lock = useRef(false);
  const cancelled = useRef(false);
  const broker = window.desktop?.apps;
  if (!app) return null;
  const connected = appConnected(status, appId);
  const available = !!bot && !bot.disabledTools?.some((id) => id === appId || id === "composio");
  const signingIn = !!status?.connecting.includes(appId);
  const waiting = !!status?.awaitingSignIn?.includes(appId);
  const hasLink = !!status?.signInLinks?.includes(appId);
  const busy = pending || signingIn;

  const connect = async () => {
    if (!broker || lock.current) return;
    lock.current = true;
    cancelled.current = false;
    setPending(true);
    setError("");
    setCopied(false);
    try {
      if (!chatAppAvailable(appId, botId)) throw new Error("This app is disabled for this agent.");
      const before = await broker.status();
      applyAppStatus(before);
      if (appConnected(before, appId)) return;
      if (!before.configured) { setSetup(true); return; }
      if (before.connecting.includes(appId)) return;
      await broker.connect(appId);
      // connect() publishes its final state in finally; don't replay an earlier connecting snapshot.
      const after = await broker.status();
      applyAppStatus(after);
      if (!appConnected(after, appId) && !cancelled.current) setError(after.error || "Sign-in wasn't completed. You can try again when you're ready.");
    } catch (e) {
      setError(clean(e));
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  const setupDone = (next: AppsStatus) => {
    applyAppStatus(next);
    if (next.configured) { setSetup(false); void connect(); }
  };

  const cancel = async () => {
    if (!broker) return;
    cancelled.current = true;
    try { await broker.cancel(appId); applyAppStatus(await broker.status()); }
    catch (e) { setError(clean(e)); }
  };

  const resume = async () => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try { await continueWithApp(threadId, botId, appId); }
    catch (e) { setError(clean(e)); }
    finally { lock.current = false; setPending(false); }
  };

  const useLink = async (action: "open" | "copy") => {
    if (!broker || linkAction) return;
    setLinkAction(action);
    setError("");
    try {
      if (action === "open") await broker.openSignIn(appId);
      else { await broker.copySignInLink(appId); setCopied(true); }
    } catch (e) { setError(clean(e)); }
    finally { setLinkAction(null); }
  };

  const checkConnection = async () => {
    if (!broker || checking) return;
    setChecking(true);
    setError("");
    try {
      const next = await broker.refresh();
      applyAppStatus(next);
      if (!appConnected(next, appId)) setError(next.error || "Finish signing in in your browser, then check again.");
    } catch (e) { setError(clean(e)); }
    finally { setChecking(false); }
  };

  return (
    <section aria-label={`Connect ${app.name}`} className="my-3 min-w-0 rounded-[14px] bg-card p-4 ring-1 ring-white/[0.08]">
      <div className="flex items-start gap-3">
        <span style={{ background: app.tint }} className="grid size-9 shrink-0 place-items-center rounded-[10px] text-[12px] font-bold text-black/80">{app.glyph}</span>
        <div className="min-w-0 flex-1">
          <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">{app.name}
            {connected && <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent"><Check size={11} /> Connected</span>}
          </h3>
          <p className="mt-1 break-words text-[12px] leading-5 text-ink-secondary">{reason || app.description}</p>
          <p role="status" className="mt-1 text-[11px] leading-4 text-ink-tertiary">{!broker ? "App sign-in is available in the desktop app." : !available ? "This app is disabled for this agent." : connected ? "Connected through your account. Continue when you're ready; app actions still follow your permissions." : hasLink ? "If no page appears, copy the sign-in link and paste it into your browser. Return here after signing in." : signingIn ? "Getting a secure sign-in link from Composio. This can take up to 30 seconds." : "Sign in through Composio in your browser. Your passwords aren't sent to the agent."}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {connected ? <button type="button" disabled={!broker || !available || busy || running} onClick={() => void resume()} className={`${button} bg-accent text-accent-ink hover:brightness-110`}>{pending ? <Loader2 size={13} className="animate-spin" /> : <ArrowRight size={13} />} Continue in chat</button>
          : <button type="button" disabled={!broker || !available || busy} onClick={() => void connect()} className={`${button} bg-accent text-accent-ink hover:brightness-110`}>{busy ? <Loader2 size={13} className="animate-spin" /> : status?.configured ? <ExternalLink size={13} /> : <Plug size={13} />}{busy ? waiting ? "Waiting for sign-in…" : "Preparing sign-in…" : status?.configured ? `Connect ${app.name}` : "Set up to connect"}</button>}
        {hasLink && !connected && available && <>
          <button type="button" disabled={!!linkAction} onClick={() => void useLink("open")} className={`${button} text-accent hover:bg-accent/10`}><ExternalLink size={13} /> Open sign-in page</button>
          <button type="button" disabled={!!linkAction} onClick={() => void useLink("copy")} className={`${button} text-ink-secondary hover:bg-white/[0.06] hover:text-ink`}><Copy size={13} /> {copied ? "Link copied" : "Copy sign-in link"}</button>
          {!signingIn && <button type="button" disabled={checking} onClick={() => void checkConnection()} className={`${button} text-ink-secondary hover:bg-white/[0.06] hover:text-ink`}>{checking ? "Checking…" : "Check connection"}</button>}
        </>}
        {signingIn && !connected && <button type="button" onClick={() => void cancel()} className={`${button} text-ink-secondary hover:bg-white/[0.06] hover:text-ink`}>Cancel sign-in</button>}
      </div>
      {copied && !connected && <p role="status" className="mt-2 text-[12px] leading-5 text-ink-secondary">Link copied. Paste it into your browser to sign in, then return here.</p>}
      {setup && !status?.configured && <AppConnectionSetup status={status ?? null} onStatus={setupDone} pending={app.name} />}
      {error && <p role="alert" className="mt-2 break-words text-[12px] leading-5 text-danger">{error}</p>}
    </section>
  );
}
