import { useEffect, useState } from "react";
import { Loader2, RefreshCw, TerminalSquare } from "lucide-react";
import type { TailnetMachines } from "../desktop";
import { updateBot } from "../state/actions";
import type { Bot } from "../types";

import { Select } from "./Select";
const btn = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const field = "h-8 min-w-0 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25";
const USER_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const usable = (os: string) => /^(linux|macos|freebsd|openbsd)$/i.test(os);

/** Screen tab → "My computer": pick a machine on the tailnet and the user to log in as. */
export function RemoteComputerPicker({ bot }: { bot: Bot }) {
  const api = window.desktop?.tailnet;
  const [list, setList] = useState<TailnetMachines | null>(null);
  const [host, setHost] = useState(bot.remoteComputer?.host ?? "");
  const [user, setUser] = useState(bot.remoteComputer?.user ?? "");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; checkUrl?: string } | null>(null);

  const load = () => {
    setList(null);
    void api
      ?.machines()
      .then(setList)
      .catch(() => setList({ state: "stopped", machines: [] }));
  };
  useEffect(load, [api]);

  if (!api) return <p className="text-[11.5px] text-ink-tertiary">Needs the Clowder desktop app.</p>;
  if (!list)
    return (
      <p className="flex items-center gap-2 text-[11.5px] text-ink-tertiary">
        <Loader2 size={12} className="animate-spin" /> Looking at your tailnet…
      </p>
    );
  if (list.state === "missing")
    return (
      <p className="text-[11.5px] leading-4 text-ink-tertiary">
        Needs Tailscale on this computer and on the one the agent works on.{" "}
        <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" className="text-accent hover:underline">
          Get Tailscale
        </a>
      </p>
    );
  if (list.state !== "running") return <p className="text-[11.5px] text-ink-tertiary">Tailscale isn't connected on this computer. Open the Tailscale app and sign in.</p>;

  const picked = list.machines.find((m) => m.dnsName === host);
  const saved = bot.remoteComputer;
  const changed = !saved || saved.host !== host || saved.user !== user.trim();
  const valid = !!picked && usable(picked.os) && USER_RE.test(user.trim());

  const test = () => {
    setTesting(true);
    setResult(null);
    void api
      .test(host, user.trim())
      .then(setResult)
      .catch((e: unknown) => setResult({ ok: false, text: e instanceof Error ? e.message : "The test failed." }))
      .finally(() => setTesting(false));
  };

  return (
    <div className="space-y-2">
      {list.machines.length === 0 ? (
        <p className="text-[11.5px] text-ink-tertiary">No other computers on your tailnet yet. Install Tailscale on the computer the agent should work on, and sign in with the same account.</p>
      ) : (
        <>
          <div className="flex gap-1.5">
            <Select
              value={host}
              onChange={(e) => {
                setHost(e.target.value);
                setResult(null);
              }}
              aria-label="Computer"
              className={`${field} flex-1`}
            >
              <option value="">Pick a computer…</option>
              {list.machines.map((m) => (
                <option key={m.dnsName} value={m.dnsName} disabled={!usable(m.os)}>
                  {m.name} · {m.os || "?"}
                  {!m.online ? " · offline" : ""}
                  {usable(m.os) && !m.ssh ? " · SSH off" : ""}
                </option>
              ))}
            </Select>
            <button type="button" aria-label="Look again" title="Look again" onClick={load} className="grid size-8 place-items-center rounded-[8px] text-ink-tertiary ring-1 ring-white/[0.1] hover:text-ink">
              <RefreshCw size={12} />
            </button>
          </div>
          <input
            value={user}
            onChange={(e) => {
              setUser(e.target.value);
              setResult(null);
            }}
            placeholder="User name on that computer"
            aria-label="User name on that computer"
            maxLength={32}
            className={`${field} w-full`}
          />
          {picked && usable(picked.os) && !picked.ssh && (
            <p className="text-[11.5px] leading-4 text-ink-tertiary">
              Tailscale SSH is off on {picked.name}. Turn it on there: <code className="rounded bg-white/[0.06] px-1 font-mono">sudo tailscale set --ssh</code>, then look again.
            </p>
          )}
          {user.trim() === "root" && <p className="text-[11.5px] leading-4 text-[#f5c46b]">As root, the agent can change anything on that computer. A normal user is safer.</p>}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={btn} disabled={!valid || !picked?.ssh || testing} onClick={test}>
              {testing ? <Loader2 size={12} className="animate-spin" /> : null} Test
            </button>
            <button type="button" className={btn} disabled={!valid || !changed} onClick={() => updateBot(bot.id, { remoteComputer: { host, user: user.trim(), name: picked!.name } })}>
              {saved && !changed ? "In use" : "Use this computer"}
            </button>
          </div>
          {result && (
            <p role={result.ok ? undefined : "alert"} className={`text-[11.5px] leading-4 ${result.ok ? "text-[#7fd49a]" : "text-danger"}`}>
              {result.text}{" "}
              {result.checkUrl && (
                <a href={result.checkUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  Confirm in the browser
                </a>
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The Screen tab's picture for "My computer": it has no screen in Clowder (yet), so say where commands go. */
export function RemotePreview({ bot }: { bot: Bot }) {
  const rc = bot.remoteComputer;
  return (
    <div className="absolute inset-0 grid place-items-center bg-black p-4 text-center">
      <div className="space-y-1.5">
        <TerminalSquare size={22} className="mx-auto text-ink-tertiary" />
        <p className="text-[12.5px] text-ink">{rc ? `${rc.name} · ${rc.user}` : "No computer picked yet"}</p>
        <p className="text-[11px] leading-4 text-ink-tertiary">{rc ? "Commands run there over Tailscale SSH. It has no screen in Clowder yet." : "Pick one of your computers below."}</p>
      </div>
    </div>
  );
}
