import { useEffect, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import type { SlackStatus } from "../host/slackChannel";
import { slackManifest, tokenProblem } from "../lib/slackChannel";
import { toast } from "../state/actions";
import { useApp } from "../state/store";
import { confirmDialog } from "./ConfirmDialog";
import { Select } from "./Select";

const btn = "flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const primary = "flex h-8 items-center gap-1.5 rounded-[8px] bg-accent px-3 text-[12px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary";
const input = "h-9 w-full rounded-[9px] bg-white/[0.04] px-3 font-mono text-[12px] text-ink ring-1 ring-white/[0.08] outline-none focus:ring-accent/60";
const clean = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong");

/** Settings → Slack: talk to one agent from Slack (a DM, or an @mention in a channel). */
export function SlackSection({
  Title,
  Group,
}: {
  Title: (p: { title: string; sub?: string }) => React.ReactElement;
  Group: (p: { title: string; children: React.ReactNode }) => React.ReactElement;
}) {
  const api = window.desktop?.slack;
  const bots = useApp((s) => s.bots).filter((b) => !b.hidden);
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [botToken, setBotToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const [agent, setAgent] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!api) return;
    void api.status().then(setStatus, () => undefined);
    return api.onStatus(setStatus);
  }, [api]);

  const chosen = agent || status?.botId || bots.find((b) => b.chief)?.id || bots[0]?.id || "";
  const agentName = bots.find((b) => b.id === chosen)?.name ?? "Clowder";

  if (!api) {
    return (
      <>
        <Title title="Slack" sub="Message an agent from Slack." />
        <p className="text-[12.5px] text-ink-secondary">Slack works in the desktop app.</p>
      </>
    );
  }

  const connect = async () => {
    const p = tokenProblem(botToken, appToken);
    if (p) return setProblem(p);
    setBusy(true);
    setProblem("");
    try {
      setStatus(await api.setTokens(botToken, appToken, chosen));
      setBotToken("");
      setAppToken("");
    } catch (e) {
      setProblem(clean(e));
    } finally {
      setBusy(false);
    }
  };

  const copyManifest = () => {
    void navigator.clipboard?.writeText(slackManifest(agentName)).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast("Couldn't copy. Try again."),
    );
  };

  const agentPicker = (
    <label className="block">
      <span className="mb-1 block text-[12px] text-ink-secondary">Agent Slack talks to</span>
      <Select
        value={chosen}
        onChange={(e) => {
          setAgent(e.target.value);
          if (status && status.state !== "off") void api.setAgent(e.target.value).then(setStatus);
        }}
        className="h-9 w-full max-w-[280px] rounded-[9px] bg-white/[0.04] px-3 text-[13px] text-ink ring-1 ring-white/[0.08]"
      >
        {bots.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
    </label>
  );

  // a refused token: the fields come back so fresh ones can be pasted
  const on = status && status.state !== "off" && !(status.state === "error" && /token/.test(status.message));

  return (
    <>
      <Title title="Slack" sub="DM your agent in Slack, or @mention it in a channel. It works with its tools and memory, replies there, and asks there before anything risky." />

      {!on && (
        <Group title="Connect">
          <ol className="space-y-3 text-[12.5px] leading-5 text-ink-secondary">
            <li>
              <span className="text-ink">1. Create the Slack app.</span> Copy the manifest, then on{" "}
              <a href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noreferrer" className="text-accent hover:underline">
                api.slack.com/apps
              </a>{" "}
              choose <em>From a manifest</em>, pick your workspace, paste it, and <em>Install to Workspace</em>.
              <div className="mt-2">
                <button type="button" onClick={copyManifest} className={btn}>
                  {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy the manifest"}
                </button>
              </div>
            </li>
            <li>
              <span className="text-ink">2. Paste the two tokens.</span> The bot token is under <em>OAuth &amp; Permissions</em>. The app token is under{" "}
              <em>Basic Information → App-Level Tokens</em>: generate one with the <code>connections:write</code> scope.
              <div className="mt-2 grid max-w-[460px] gap-2">
                <input value={botToken} onChange={(e) => setBotToken(e.target.value)} placeholder="xoxb-…" aria-label="Bot token" autoComplete="off" spellCheck={false} className={input} />
                <input value={appToken} onChange={(e) => setAppToken(e.target.value)} placeholder="xapp-…" aria-label="App token" autoComplete="off" spellCheck={false} className={input} />
              </div>
            </li>
            <li>{agentPicker}</li>
          </ol>
          {(problem || status?.state === "error") && (
            <p role="alert" className="mt-2 text-[12px] text-[#ef4444]">
              {problem || status?.message}
            </p>
          )}
          <div className="mt-3 flex items-center gap-2">
            <button type="button" disabled={busy || !botToken || !appToken} onClick={() => void connect()} className={primary}>
              {busy && <Loader2 size={13} className="animate-spin" />} Connect
            </button>
            <span className="text-[11.5px] text-ink-tertiary">The tokens stay in the vault on this PC and are only sent to slack.com.</span>
          </div>
        </Group>
      )}

      {on && status && (
        <Group title={status.team ? `Connected to ${status.team}` : "Slack"}>
          {status.state === "pairing" && status.pairCode && (
            <div className="mb-3 rounded-[12px] bg-accent/10 p-4 ring-1 ring-accent/30">
              <p className="text-[12.5px] text-ink-secondary">Send this code to the bot in Slack as a direct message. Only the person who sends it can use the agent.</p>
              <p className="mt-2 font-mono text-[26px] tracking-[0.2em] text-ink" aria-live="polite">
                {status.pairCode}
              </p>
            </div>
          )}
          {status.state === "connected" && <p className="mb-3 text-[12.5px] text-ink-secondary">Ready. DM the bot, or @mention it in a channel it&apos;s in. Its conversations show up as 💬 Slack threads.</p>}
          {(status.state === "connecting" || status.state === "error") && (
            <p role={status.state === "error" ? "alert" : "status"} className={`mb-3 text-[12.5px] ${status.state === "error" ? "text-[#ef4444]" : "text-ink-secondary"}`}>
              {status.message}
            </p>
          )}
          {agentPicker}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => void api.repair().then(setStatus)} className={btn}>
              Pair again
            </button>
            <button
              type="button"
              onClick={() =>
                void confirmDialog({ title: "Disconnect Slack?", body: "The tokens are removed from this PC. The Slack app stays in your workspace until you delete it there.", confirmLabel: "Disconnect", danger: true }).then(
                  (ok) => ok && void api.remove().then(setStatus),
                )
              }
              className={btn}
            >
              Disconnect
            </button>
          </div>
        </Group>
      )}
    </>
  );
}
