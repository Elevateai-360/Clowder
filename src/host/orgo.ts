/// <reference types="node" />
/**
 * Cloud computers on Orgo (orgo.ai): Settings → Devices → Other computers, and
 * the "Cloud computer" workplace agents can work on.
 *
 * Each user connects their own Orgo account. The API key lives in the
 * main-process vault, bound to https://www.orgo.ai, and never reaches the page.
 * Neither does a computer's VNC password (it is root on that computer).
 */
import fs from "node:fs";
import path from "node:path";

export const ORGO_ORIGIN = "https://www.orgo.ai";
export const ORGO_VAULT_ID = "orgo";
const API = `${ORGO_ORIGIN}/api`;
const TIMEOUT = 60_000;

export interface OrgoComputer {
  id: string;
  name: string;
  os: string;
  ram: number;
  cpu: number;
  /** creating · running · restarting · suspending · suspended · resuming · frozen (stopped) · stopped · error · deleted */
  status: string;
}

export interface OrgoStatus {
  connected: boolean;
  workspaces: { id: string; name: string }[];
  workspaceId: string | null;
  computers: OrgoComputer[];
  /** the Orgo plan, e.g. "free" */
  plan?: string;
  error?: string;
}

export type OrgoSize = "small" | "medium" | "large";
const SIZES: Record<OrgoSize, { ram: number; cpu: number }> = {
  small: { ram: 4, cpu: 1 },
  medium: { ram: 8, cpu: 2 },
  large: { ram: 16, cpu: 4 },
};

export interface OrgoDeps {
  dir: string;
  secretFor: (id: string, url: string) => string;
  hasSecret: (id: string) => boolean;
  setSecret: (id: string, value: string, forUrl: string) => void;
  removeSecret: (id: string) => void;
  log: (line: string) => void;
}

let deps: OrgoDeps | null = null;
const configFile = () => path.join(deps!.dir, "orgo.json");

function readConfig(): { workspaceId?: string } {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8")) as { workspaceId?: string };
  } catch {
    return {};
  }
}
function writeConfig(c: { workspaceId?: string }): void {
  fs.writeFileSync(configFile(), JSON.stringify(c), { encoding: "utf8", mode: 0o600 });
}

export function initOrgo(d: OrgoDeps): void {
  deps = d;
}

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
export const isComputerId = isUuid;

/** Orgo's error codes, in words people can act on. */
function friendly(status: number, body: Record<string, unknown>): string {
  const code = String(body.code ?? body.error_type ?? "");
  const raw = String(body.error ?? body.message ?? "");
  if (status === 401) return "Orgo didn't accept the API key. Check it at orgo.ai → Settings → API keys.";
  if (code === "HOURLY_LIMIT") return "Your Orgo plan includes 1 computer, and you already have it. Delete it or upgrade your plan at orgo.ai to add another.";
  if (code === "FREE_HOURLY_BUSY") return "Orgo's free computers are all busy right now. Try again in a few minutes.";
  if (/insufficient.*credit|INSUFFICIENT_COMPUTE_CREDIT/i.test(code)) return "Your Orgo account is out of credit. Add credit at orgo.ai, then try again.";
  if (code === "upgrade_required" || code === "HOURLY_NEEDS_BILLING" || code === "NEEDS_CARD") return "Orgo needs billing set up for this. Finish it at orgo.ai, then try again.";
  if (code === "computer_waking" || code === "resume_required") return "That computer is still starting. Try again in a moment.";
  if (code === "rate_limited" || status === 429) return "Orgo is rate-limiting requests. Wait a moment and try again.";
  if (/Desktop instance not available/i.test(raw)) return "That computer is stopped. Start it in Settings → Devices first.";
  if (status === 404) return "Orgo couldn't find that computer. It may have been deleted.";
  if (status === 403) return raw || "Your Orgo key isn't allowed to do that.";
  if (status >= 500) return "Orgo had a server error. Try again shortly.";
  return raw || `Orgo refused the request (${status}).`;
}

async function call<T>(route: string, init: { method?: string; body?: unknown; key?: string; timeout?: number } = {}): Promise<T> {
  const url = `${API}${route}`;
  const key = init.key ?? deps?.secretFor(ORGO_VAULT_ID, url) ?? "";
  if (!key) throw new Error("Connect your Orgo account in Settings → Devices first.");
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: { Authorization: `Bearer ${key}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeout ?? TIMEOUT),
    });
  } catch (error) {
    throw new Error(error instanceof Error && error.name === "TimeoutError" ? "Orgo took too long to answer." : "Couldn't reach Orgo. Check your connection.");
  }
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new Error(friendly(res.status, body));
  return body as T;
}

const computerOf = (d: Record<string, unknown>): OrgoComputer => ({
  id: String(d.id),
  name: String(d.name ?? "Computer"),
  os: String(d.os ?? "linux"),
  ram: Number(d.ram ?? 0),
  cpu: Number(d.cpu ?? 0),
  status: String(d.status ?? "unknown"),
});

/** Whether an account is connected, its workspaces, and the chosen workspace's computers. */
export async function orgoStatus(): Promise<OrgoStatus> {
  const none: OrgoStatus = { connected: false, workspaces: [], workspaceId: null, computers: [] };
  if (!deps?.hasSecret(ORGO_VAULT_ID)) return none;
  try {
    // Orgo answers { workspaces: [...] }; a bare array is accepted too
    const list = await call<unknown>("/workspaces");
    const rows = Array.isArray(list) ? list : Array.isArray((list as { workspaces?: unknown })?.workspaces) ? (list as { workspaces: unknown[] }).workspaces : [];
    const workspaces = (rows as Record<string, unknown>[]).filter((w) => w && w.id).map((w) => ({ id: String(w.id), name: String(w.name ?? "Workspace") }));
    const saved = readConfig().workspaceId;
    const workspaceId = workspaces.find((w) => w.id === saved)?.id ?? workspaces[0]?.id ?? null;
    if (!workspaceId) return { ...none, connected: true };
    const ws = await call<Record<string, unknown>>(`/workspaces/${workspaceId}`);
    const desktops = Array.isArray(ws.desktops) ? (ws.desktops as Record<string, unknown>[]) : [];
    return {
      connected: true,
      workspaces,
      workspaceId,
      computers: desktops.filter((d) => d.status !== "deleted").map(computerOf),
      plan: typeof ws.owner_tier === "string" ? ws.owner_tier : undefined,
    };
  } catch (error) {
    return { ...none, connected: true, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Check a key against Orgo before saving it. */
export async function setOrgoKey(key: unknown): Promise<OrgoStatus> {
  const clean = typeof key === "string" ? key.trim() : "";
  if (!/^sk_[A-Za-z0-9_]{10,200}$/.test(clean)) throw new Error("That doesn't look like an Orgo API key (it starts with sk_).");
  await call("/workspaces", { key: clean });
  deps!.setSecret(ORGO_VAULT_ID, clean, `${API}/workspaces`);
  deps!.log("orgo: account connected");
  return orgoStatus();
}

export function removeOrgoKey(): void {
  deps!.removeSecret(ORGO_VAULT_ID);
  try {
    fs.rmSync(configFile(), { force: true });
  } catch {
    /* nothing saved */
  }
  deps!.log("orgo: account disconnected");
}

export async function setOrgoWorkspace(id: unknown): Promise<OrgoStatus> {
  if (!isUuid(id)) throw new Error("Unknown workspace.");
  writeConfig({ workspaceId: id });
  return orgoStatus();
}

export async function createComputer(input: { name?: unknown; size?: unknown }): Promise<OrgoComputer> {
  const status = await orgoStatus();
  if (!status.workspaceId) throw new Error("Your Orgo account has no workspace yet. Create one at orgo.ai.");
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : `clowder-${Date.now().toString(36)}`;
  const sizeKey: OrgoSize = input.size === "small" || input.size === "large" ? input.size : "medium";
  const size = SIZES[sizeKey];
  const made = await call<Record<string, unknown>>("/computers", {
    body: { workspace_id: status.workspaceId, name, os: "linux", ram: size.ram, cpu: size.cpu },
    timeout: 120_000,
  });
  deps!.log(`orgo: created computer ${String(made.id)}`);
  return computerOf(made);
}

export async function computerAction(id: unknown, action: unknown): Promise<void> {
  if (!isComputerId(id)) throw new Error("Unknown computer.");
  if (action === "delete") await call(`/computers/${id}`, { method: "DELETE" });
  // async: Orgo answers at once and the computer's status moves on its own
  else if (action === "start" || action === "stop") await call(`/computers/${id}/${action}?async=true`, { body: { async: true } });
  else throw new Error("Unknown action.");
  deps!.log(`orgo: ${String(action)} ${id}`);
}

export interface Screenshot {
  data: string;
  mediaType: "image/jpeg";
  width: number;
  height: number;
}

/** A JPEG of the screen; Orgo re-encodes it, so it stays small. */
export async function screenshot(id: unknown, opts: { quality?: number; scale?: number } = {}): Promise<Screenshot> {
  if (!isComputerId(id)) throw new Error("Unknown computer.");
  const quality = Math.min(90, Math.max(30, Math.round(opts.quality ?? 70)));
  const scale = Math.min(1, Math.max(0.1, opts.scale ?? 1));
  const r = await call<{ image?: string; width?: number; height?: number }>(
    `/computers/${id}/screenshot?response_format=base64&format=jpeg&quality=${quality}&scale=${scale}`,
  );
  const image = String(r.image ?? "").replace(/^data:[^,]*,/, "");
  if (!image) throw new Error("Orgo returned no screenshot.");
  return { data: image, mediaType: "image/jpeg", width: Number(r.width ?? 0), height: Number(r.height ?? 0) };
}

/* ------------------------------------------------------- agent actions */

export async function click(id: string, x: number, y: number, button: "left" | "right" | "middle" = "left", double = false): Promise<string> {
  await call(`/computers/${id}/click`, { body: { x: Math.round(x), y: Math.round(y), button, double } });
  const what = double ? "Double-clicked" : button === "left" ? "Clicked" : `${button === "right" ? "Right" : "Middle"}-clicked`;
  return `${what} at ${Math.round(x)}, ${Math.round(y)}.`;
}

export async function typeText(id: string, text: string): Promise<string> {
  // Orgo waits at most 30 s per call (about 2,500 characters), so long text goes in parts
  for (let i = 0; i < text.length; i += 1500) await call(`/computers/${id}/type`, { body: { text: text.slice(i, i + 1500) } });
  return `Typed ${text.length} character${text.length === 1 ? "" : "s"}.`;
}

export async function pressKey(id: string, key: string): Promise<string> {
  await call(`/computers/${id}/key`, { body: { key } });
  return `Pressed ${key}.`;
}

export async function scroll(id: string, x: number, y: number, direction: "up" | "down", amount: number): Promise<string> {
  const n = Math.min(20, Math.max(1, Math.round(amount)));
  await call(`/computers/${id}/scroll`, { body: { x: Math.round(x), y: Math.round(y), direction, amount: n } });
  return `Scrolled ${direction} ${n} at ${Math.round(x)}, ${Math.round(y)}.`;
}

export async function bash(id: string, command: string, timeout = 120): Promise<string> {
  const t = Math.min(300, Math.max(5, Math.round(timeout)));
  const r = await call<{ output?: string; exit_code?: number }>(`/computers/${id}/bash`, { body: { command, timeout: t }, timeout: (t + 30) * 1000 });
  const out = String(r.output ?? "");
  const clipped = out.length > 12_000 ? `${out.slice(0, 6000)}\n…(${out.length - 12_000} characters cut)…\n${out.slice(-6000)}` : out;
  const code = typeof r.exit_code === "number" ? r.exit_code : 0;
  return `${code === -1 ? "Stopped (timed out or killed)." : `Exit code ${code}.`}\n${clipped || "(no output)"}`;
}
