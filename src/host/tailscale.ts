/**
 * Reach this computer's Clowder over Tailscale (stage 1 of the Tailscale plan).
 *
 * Clowder never joins a tailnet itself: it asks the Tailscale app already
 * installed and signed in on this computer to publish the Bot API to the
 * user's tailnet only (Tailscale Serve, HTTPS on port 8443). The Bot API keeps
 * listening on 127.0.0.1; Tailscale carries the traffic and adds HTTPS, and
 * every call still needs an agent key or webhook secret.
 *
 * The choice is per computer (userData/tailscale.json), never synced, and
 * Clowder only ever removes the serve entry it made itself.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** the HTTPS port on the tailnet; 443 stays free for whatever the user serves */
export const SERVE_PORT = 8443;

export type TailscaleState = "missing" | "stopped" | "signed-out" | "running";
export interface TailscaleStatus {
  state: TailscaleState;
  version?: string;
  /** this computer's name on the tailnet, e.g. home-pc.tail1234.ts.net */
  dnsName?: string;
  /** HTTPS certificates are turned on for the tailnet (Serve needs them) */
  https: boolean;
  /** the user asked to publish on this computer */
  wanted: boolean;
  /** Tailscale is serving the Bot API right now */
  published: boolean;
  /** the address other devices use */
  url?: string;
  /** something else already uses the port on the tailnet */
  portTaken?: boolean;
  error?: string;
}

interface Deps {
  dir: string;
  log: (line: string) => void;
  audit: (summary: string) => void;
}
interface Saved {
  publish: boolean;
  /** the Bot API port our serve entry points at, so we only ever remove our own */
  port?: number;
}
let deps: Deps | null = null;
let saved: Saved = { publish: false };
let lastError: string | undefined;

const file = () => path.join(deps!.dir, "tailscale.json");
const save = () => fs.writeFileSync(file(), JSON.stringify(saved));

export function initTailscale(d: Deps): void {
  deps = d;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<Saved>;
    saved = { publish: j.publish === true, port: typeof j.port === "number" ? j.port : undefined };
  } catch {
    /* first run */
  }
}

/** Where the Tailscale command line lives on this system. */
function cli(): string {
  const candidates =
    process.platform === "win32"
      ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")]
      : process.platform === "darwin"
        ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]
        : ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  return candidates.find((c) => fs.existsSync(c)) ?? "tailscale";
}

interface Run {
  code: number;
  out: string;
  err: string;
  missing?: boolean;
}

function run(args: string[], timeoutMs = 20_000): Promise<Run> {
  return new Promise((resolve) => {
    execFile(cli(), args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const e = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
      if (e && e.code === "ENOENT") return resolve({ code: -1, out: "", err: "", missing: true });
      resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: String(stdout), err: String(stderr) });
    });
  });
}

const firstLine = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 300);

interface Self {
  state: TailscaleState;
  version?: string;
  dnsName?: string;
  https: boolean;
  error?: string;
}

async function self(): Promise<Self> {
  const r = await run(["status", "--json"]);
  if (r.missing) return { state: "missing", https: false };
  let j: { BackendState?: string; Version?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null };
  try {
    j = JSON.parse(r.out);
  } catch {
    // installed, but its background service isn't answering
    return { state: "stopped", https: false, error: firstLine(r.err) ?? firstLine(r.out) };
  }
  const dnsName = j.Self?.DNSName?.replace(/\.$/, "") || undefined;
  const state: TailscaleState = j.BackendState === "Running" ? "running" : j.BackendState === "NeedsLogin" || j.BackendState === "NeedsMachineAuth" ? "signed-out" : "stopped";
  return { state, version: j.Version?.split("-")[0], dnsName, https: !!dnsName && !!j.CertDomains?.includes(dnsName) };
}

/** The local address Tailscale serves on our port, if anything. */
async function servedProxy(dnsName: string): Promise<string | null> {
  const r = await run(["serve", "status", "--json"]);
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out || "{}") as { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }> };
    if (!j.TCP?.[String(SERVE_PORT)]) return null;
    const h = j.Web?.[`${dnsName}:${SERVE_PORT}`]?.Handlers ?? {};
    const keys = Object.keys(h);
    // anything other than one proxy at "/" isn't something we made
    return keys.length === 1 && keys[0] === "/" && h["/"]?.Proxy ? h["/"].Proxy : "something else";
  } catch {
    return null;
  }
}

const isApi = (proxy: string | null, port: number | undefined) => !!proxy && port !== undefined && new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${port}/?$`).test(proxy);

export async function tailscaleStatus(apiPort: number): Promise<TailscaleStatus> {
  const s = await self();
  const base: TailscaleStatus = { state: s.state, version: s.version, dnsName: s.dnsName, https: s.https, wanted: saved.publish, published: false, error: s.error ?? lastError };
  if (s.state !== "running" || !s.dnsName) return base;
  const proxy = await servedProxy(s.dnsName);
  const published = isApi(proxy, apiPort);
  return { ...base, published, portTaken: !!proxy && !published && !isApi(proxy, saved.port), url: `https://${s.dnsName}:${SERVE_PORT}` };
}

async function publish(apiPort: number): Promise<void> {
  const s = await self();
  if (s.state === "missing") throw new Error("Install Tailscale on this computer and sign in first.");
  if (s.state !== "running" || !s.dnsName) throw new Error("Tailscale isn't connected. Open the Tailscale app and sign in.");
  if (!s.https) throw new Error("Turn on HTTPS certificates for your tailnet first: Tailscale admin console → DNS → HTTPS Certificates.");
  const proxy = await servedProxy(s.dnsName);
  if (isApi(proxy, apiPort)) return;
  // our own entry from an earlier Bot API port is replaced; anyone else's is left alone
  if (proxy && !isApi(proxy, saved.port)) throw new Error(`Port ${SERVE_PORT} on your tailnet already serves something else on this computer. Clowder won't replace it.`);
  const r = await run(["serve", "--bg", "--yes", `--https=${SERVE_PORT}`, `http://127.0.0.1:${apiPort}`], 60_000);
  if (r.code !== 0 || !isApi(await servedProxy(s.dnsName), apiPort)) throw new Error(firstLine(r.err) ?? firstLine(r.out) ?? "Tailscale didn't publish it.");
  saved.port = apiPort;
  save();
  deps?.log(`tailscale: serving the Bot API at https://${s.dnsName}:${SERVE_PORT}`);
  // Tailscale fetches the HTTPS certificate on the first request (about a minute);
  // ask once now so the user's first real call doesn't wait for it
  void fetch(`https://${s.dnsName}:${SERVE_PORT}/v1/health`, { signal: AbortSignal.timeout(150_000) }).catch(() => undefined);
}

/** Take our entry away; anything else the user serves stays as it is. */
async function unpublish(apiPort: number): Promise<void> {
  const s = await self();
  if (s.state !== "running" || !s.dnsName) return;
  const proxy = await servedProxy(s.dnsName);
  if (!isApi(proxy, apiPort) && !isApi(proxy, saved.port)) return;
  const r = await run(["serve", "--yes", `--https=${SERVE_PORT}`, "off"]);
  if (r.code !== 0) throw new Error(firstLine(r.err) ?? "Tailscale didn't stop serving it.");
  deps?.log("tailscale: stopped serving the Bot API");
}

/** The switch in Settings: publish or stop, then remember the choice. */
export async function setPublish(on: boolean, api: { running: boolean; port: number }): Promise<TailscaleStatus> {
  if (on && !api.running) throw new Error("Turn on the Bot API first: it's what Tailscale makes reachable.");
  lastError = undefined;
  if (on) await publish(api.port);
  else await unpublish(api.port);
  saved.publish = on;
  save();
  deps?.audit(on ? `Bot API published to your tailnet (port ${SERVE_PORT})` : "Bot API no longer published to your tailnet");
  return tailscaleStatus(api.port);
}

/**
 * Keep Tailscale in step with the Bot API: at start-up and whenever the Bot
 * API is turned on or off or moves port. Never throws; a problem shows in status.
 */
export async function syncTailscale(api: { running: boolean; port: number }): Promise<void> {
  if (!deps || !saved.publish) return;
  try {
    lastError = undefined;
    if (api.running) await publish(api.port);
    else await unpublish(api.port);
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
    deps.log(`tailscale: ${lastError}`);
  }
}

/** Another machine on the user's tailnet. */
export interface TailnetPeer {
  /** its short name, e.g. home-server */
  name: string;
  /** its full tailnet name, e.g. home-server.tail1234.ts.net */
  dnsName: string;
  /** linux, macOS, windows, iOS, android… as Tailscale reports it */
  os: string;
  online: boolean;
  /** Tailscale SSH is on there (it publishes its SSH host keys) */
  ssh: boolean;
  /** its SSH host keys ("ssh-ed25519 AAAA…"), to check we reach the right machine */
  hostKeys: string[];
}

/** The other machines on the tailnet; empty when Tailscale isn't running here. */
export async function tailnetPeers(): Promise<TailnetPeer[]> {
  const r = await run(["status", "--json"]);
  if (r.missing || r.code !== 0) return [];
  try {
    const j = JSON.parse(r.out) as { Peer?: Record<string, { HostName?: string; DNSName?: string; OS?: string; Online?: boolean; sshHostKeys?: string[] | null }> };
    return Object.values(j.Peer ?? {})
      .map((p) => {
        const dnsName = (p.DNSName ?? "").replace(/\.$/, "");
        const hostKeys = (p.sshHostKeys ?? []).filter((k) => typeof k === "string" && /^[\w@.-]+ [A-Za-z0-9+/=]+$/.test(k.trim())).map((k) => k.trim());
        return { name: dnsName.split(".")[0] || p.HostName || "?", dnsName, os: p.OS ?? "", online: p.Online === true, ssh: hostKeys.length > 0, hostKeys };
      })
      .filter((p) => p.dnsName)
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Who called, when the call came through Tailscale Serve (it adds this for tailnet users). */
export function tailnetCaller(headers: Record<string, string | string[] | undefined>): string | undefined {
  const login = headers["tailscale-user-login"];
  return typeof login === "string" && login ? login.slice(0, 120) : undefined;
}
