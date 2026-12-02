/**
 * Your own computers as a workplace (stage 2 of the Tailscale plan).
 *
 * An agent runs shell commands on a Linux or Mac machine on the user's tailnet
 * over Tailscale SSH: the tailnet decides who may log in, so there are no SSH
 * keys to copy. Clowder only connects to machines Tailscale lists right now,
 * checks the machine's own SSH host key (from Tailscale), and logs in as the
 * user named in the agent's setup. Each command goes through the agent's
 * Permissions ("cloud.act"), which ask first by default.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tailnetPeers, type TailnetPeer } from "./tailscale";

/** how a run names the machine: "remote:<user>@<host.tailnet.ts.net>" */
export const REMOTE_PREFIX = "remote:";
const USER_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

let dir = "";
export function initRemoteComputers(d: { dir: string }): void {
  dir = d.dir;
}

export function parseRemote(id: unknown): { user: string; host: string } | null {
  if (typeof id !== "string" || !id.startsWith(REMOTE_PREFIX)) return null;
  const m = /^([^@]+)@(.+)$/.exec(id.slice(REMOTE_PREFIX.length));
  if (!m || !USER_RE.test(m[1]!) || !HOST_RE.test(m[2]!)) return null;
  return { user: m[1]!, host: m[2]!.toLowerCase() };
}

function sshPath(): string {
  if (process.platform === "win32") {
    const builtIn = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe");
    if (fs.existsSync(builtIn)) return builtIn;
  }
  return "ssh";
}

/** The machine as Tailscale lists it now, ready for SSH, or why it isn't. */
async function reachable(host: string): Promise<TailnetPeer> {
  const peer = (await tailnetPeers()).find((p) => p.dnsName.toLowerCase() === host);
  if (!peer) throw new Error(`${host.split(".")[0]} isn't on your tailnet now. Check that Tailscale is connected on both computers.`);
  if (!/^(linux|macos|freebsd|openbsd)$/i.test(peer.os)) throw new Error(`${peer.name} runs ${peer.os || "an unknown system"}; agents can work on Linux and Mac computers.`);
  if (!peer.online) throw new Error(`${peer.name} is offline. Turn it on, or check Tailscale there.`);
  if (!peer.ssh) throw new Error(`Tailscale SSH is off on ${peer.name}. Turn it on there with: sudo tailscale set --ssh`);
  return peer;
}

interface Ran {
  code: number;
  out: string;
  err: string;
  timedOut: boolean;
  /** Tailscale wants the user to confirm in a browser first (an SSH "check" rule) */
  checkUrl?: string;
}

/** Run a script on the machine over Tailscale SSH, with its host key pinned. */
async function ssh(user: string, host: string, script: string, timeoutSec: number): Promise<Ran> {
  const peer = await reachable(host);
  // known hosts = exactly this machine's keys, as Tailscale reports them; no other SSH settings apply
  const knownHosts = path.join(dir, "tailnet-known-hosts");
  const config = path.join(dir, "tailnet-ssh-config");
  fs.writeFileSync(knownHosts, peer.hostKeys.map((k) => `${peer.dnsName} ${k}`).join("\n") + "\n");
  if (!fs.existsSync(config)) fs.writeFileSync(config, "");
  const args = [
    "-F", config,
    "-T",
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=15",
    "-o", "StrictHostKeyChecking=yes",
    // quoted, with forward slashes: ssh splits an option's value at spaces ("C:\Users\ANIL B\…")
    "-o", `UserKnownHostsFile="${knownHosts.replace(/\\/g, "/")}"`,
    "-o", "LogLevel=ERROR",
    "-l", user,
    peer.dnsName,
    // a login shell reading the script from stdin: bash where there is one, else sh
    "command -v bash >/dev/null 2>&1 && exec bash -l -s || exec sh -s",
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(sshPath(), args, { windowsHide: true });
    let out = "";
    let err = "";
    let timedOut = false;
    let checkUrl: string | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutSec * 1000);
    child.stdout.on("data", (c: Buffer) => {
      if (out.length < 200_000) out += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      err += c.toString("utf8");
      // a "check" rule waits until the user confirms in a browser: say so instead of hanging
      const m = /https:\/\/login\.tailscale\.com\/\S+/.exec(err);
      if (m && !checkUrl) {
        checkUrl = m[0];
        child.kill();
      }
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "No SSH client found on this computer. On Windows, add the OpenSSH Client in Settings → Optional features." : e.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out, err, timedOut, checkUrl });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(script.endsWith("\n") ? script : script + "\n");
  });
}

const lastLine = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()
    ?.slice(0, 300);

function sshTrouble(r: Ran, host: string): string | null {
  const name = host.split(".")[0];
  if (r.checkUrl) return `Tailscale wants you to confirm this login first. Open ${r.checkUrl} in a browser, then try again.`;
  // 255 = ssh itself failed (could not connect, or was refused)
  if (r.code === 255 && !r.timedOut) {
    const why = lastLine(r.err) ?? "";
    if (/host key verification failed/i.test(why)) return `${name}'s identity didn't match what Tailscale reports, so Clowder stopped. Turn Tailscale SSH off and on there, then try again.`;
    if (/permission denied|policy|not allowed|denied/i.test(why)) return `${name} turned the login down: ${why}. Check the SSH rules in your Tailscale access controls, and the user name.`;
    return `Couldn't reach ${name} over SSH: ${why || "no answer"}.`;
  }
  return null;
}

/** The agent's shell tool: run a command, get its output and exit code. */
export async function runRemote(user: string, host: string, command: string, timeout = 120): Promise<string> {
  const t = Math.min(300, Math.max(5, Math.round(timeout)));
  const r = await ssh(user, host, command, t);
  const trouble = sshTrouble(r, host);
  if (trouble) throw new Error(trouble);
  const out = (r.out + (r.err ? (r.out ? "\n" : "") + r.err : "")).trim();
  const clipped = out.length > 12_000 ? `${out.slice(0, 6000)}\n…(${out.length - 12_000} characters cut)…\n${out.slice(-6000)}` : out;
  return `${r.timedOut ? "Stopped (timed out)." : `Exit code ${r.code}.`}\n${clipped || "(no output)"}`;
}

/** The "Test" button: log in, say who we are and what the machine runs. */
export async function testRemote(user: unknown, host: unknown): Promise<{ ok: boolean; text: string; checkUrl?: string }> {
  const target = parseRemote(`${REMOTE_PREFIX}${String(user)}@${String(host)}`);
  if (!target) return { ok: false, text: "Pick a computer and type a user name on it (letters, digits, - _ .)." };
  try {
    // the very first Tailscale SSH login to a machine can take most of a minute; later ones take seconds
    const r = await ssh(target.user, target.host, 'echo "$(whoami) on $(uname -sr)"', 90);
    if (r.checkUrl) return { ok: false, text: "Tailscale wants you to confirm this login first. Open the link, then test again.", checkUrl: r.checkUrl };
    const trouble = sshTrouble(r, target.host);
    if (trouble) return { ok: false, text: trouble };
    if (r.timedOut) return { ok: false, text: "No answer in 90 seconds. The first connection to a computer can be slow; test again, and check that Tailscale is running there." };
    return r.code === 0 ? { ok: true, text: `Connected: ${lastLine(r.out) ?? "ok"}` } : { ok: false, text: lastLine(r.err) ?? `Exit code ${r.code}` };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}
