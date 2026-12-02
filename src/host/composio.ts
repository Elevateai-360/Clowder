/// <reference types="node" />
/**
 * App connections through Composio (https://docs.composio.dev, API v3.1).
 *
 * The Composio API key lives in the main-process vault and never reaches the
 * page. Connecting an app creates (once) a Composio-managed auth config for its
 * toolkit, asks Composio for a hosted sign-in link, opens it in the user's
 * browser and polls until the account is ACTIVE. Agents then reach the
 * connected apps through a Composio session's MCP endpoint, which the agent
 * host treats like any other MCP server: behind the permission engine
 * (`mcp.composio`) and the audit log.
 */
import fs from "node:fs";
import path from "node:path";
import { callTool, forgetSession, listTools, type McpTool } from "../lib/mcp";
import type { McpServer } from "../types";

const BASE = "https://backend.composio.dev/api/v3.1";
export const COMPOSIO_ORIGIN = "https://backend.composio.dev";
export const COMPOSIO_VAULT_ID = "composio";
/**
 * Composio Connect ("For You") hands out consumer keys (ck_…) that only work
 * with its hosted MCP server, sent in x-consumer-api-key. Apps are connected
 * through that server's COMPOSIO_MANAGE_CONNECTIONS tool, which returns a
 * sign-in link (https://docs.composio.dev/docs/composio-connect).
 */
export const CONNECT_ORIGIN = "https://connect.composio.dev";
export const CONNECT_MCP_URL = "https://connect.composio.dev/mcp";
export const CONNECT_VAULT_ID = "composio-connect";
/** one person per install; the same key on another device sees the same connections */
const USER_ID = "clowder";

/** Clowder's app ids → Composio toolkit slugs to try, in order. */
const SLUGS: Record<string, string[]> = {
  gmail: ["gmail"],
  calendar: ["googlecalendar", "google_calendar"],
  drive: ["googledrive", "google_drive"],
  slack: ["slack"],
  notion: ["notion"],
  github: ["github"],
  linear: ["linear"],
  supabase: ["supabase"],
  firecrawl: ["firecrawl"],
  serpapi: ["serpapi"],
  exa: ["exa"],
  snowflake: ["snowflake"],
  pdl: ["peopledatalabs", "people_data_labs"],
  x: ["twitter", "x"],
  hubspot: ["hubspot"],
};

export interface AppAccount {
  appId: string;
  slug: string;
  accountId: string;
  status: string;
}

export interface AppsStatus {
  configured: boolean;
  /** platform: project key (ak_…) and REST; connect: consumer key (ck_…) and hosted MCP */
  mode?: "platform" | "connect";
  accounts: AppAccount[];
  connecting: string[];
  error?: string;
}

interface Cache {
  slugs: Record<string, string>;
  authConfigs: Record<string, string>;
}

export interface ComposioDeps {
  dir: string;
  getKey: () => string;
  getConsumerKey: () => string;
  openExternal: (url: string) => void;
  emit: (status: AppsStatus) => void;
  audit: (summary: string) => void;
  log: (line: string) => void;
}

let deps: ComposioDeps;
let cache: Cache = { slugs: {}, authConfigs: {} };
let accounts: AppAccount[] = [];
let lastError: string | undefined;
const connecting = new Map<string, AbortController>();
let session: { key: string; url: string; at: number } | null = null;

const cacheFile = () => path.join(deps.dir, "composio.json");

export function initComposio(d: ComposioDeps): void {
  deps = d;
  try {
    cache = { slugs: {}, authConfigs: {}, ...(JSON.parse(fs.readFileSync(cacheFile(), "utf8")) as Partial<Cache>) };
  } catch {
    cache = { slugs: {}, authConfigs: {} };
  }
  if (deps.getKey() || deps.getConsumerKey()) void refresh().catch(() => undefined);
}

const usingConnect = () => !!deps.getConsumerKey();

function connectServer(key = deps.getConsumerKey()): McpServer {
  return {
    id: "composio",
    name: "Apps",
    url: CONNECT_MCP_URL,
    enabled: true,
    hasToken: false,
    extraHeaders: { "x-consumer-api-key": key },
  };
}

/** Check a consumer key by opening an MCP session and listing the tools. */
export async function testConsumerKey(key: string): Promise<void> {
  const probe = { ...connectServer(key), id: "composio-probe" };
  try {
    const tools = await listTools(probe);
    if (!tools.length) throw new Error("Composio Connect answered but offered no tools.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(/401|403|unauthor|forbidden/i.test(message) ? "Composio rejected the key." : `Couldn't reach Composio Connect: ${message}`);
  } finally {
    forgetSession(probe.id);
  }
}

async function manageTool(): Promise<McpTool> {
  const tools = await listTools(connectServer());
  const tool = tools.find((t) => t.name === "COMPOSIO_MANAGE_CONNECTIONS");
  if (!tool) throw new Error("Composio Connect didn't offer its connection tool.");
  return tool;
}

/**
 * COMPOSIO_MANAGE_CONNECTIONS takes a list of operations, one per toolkit:
 *   { toolkits: [{ name: "github", action: "add" | "list" | "remove", account_id? }] }
 * ("add" always creates a new sign-in link; "list" has no side effects).
 */
type ManageOp = { name: string; action: "add" | "list" | "remove"; account_id?: string };

async function manage(ops: ManageOp[], signal?: AbortSignal): Promise<{ text: string; isError: boolean }> {
  const tool = await manageTool();
  return callTool(connectServer(), tool.name, { toolkits: ops }, signal);
}

const URL_RE = /https:\/\/[^\s"'<>)\]\\]+/g;
let loggedListShape = false;

/** Active accounts for one toolkit, from a "list" answer (JSON, or text as a fallback). */
async function listToolkit(appId: string, slug: string, signal?: AbortSignal): Promise<AppAccount[]> {
  const result = await manage([{ name: slug, action: "list" }], signal);
  if (!loggedListShape) {
    loggedListShape = true;
    // shape only, to keep the parser honest; account ids and aliases, no secrets
    deps.log(`composio: list answer for ${slug}: ${result.text.replace(/\s+/g, " ").slice(0, 600)}`);
  }
  if (result.isError) return [];
  const found: AppAccount[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const state = typeof o.status === "string" ? o.status.toUpperCase() : "";
    const id = o.id ?? o.account_id ?? o.connected_account_id;
    if (state === "ACTIVE" && typeof id === "string") found.push({ appId, slug, accountId: id, status: "ACTIVE" });
    Object.values(o).forEach(walk);
  };
  try {
    walk(JSON.parse(result.text));
  } catch {
    // not JSON: one ACTIVE status with an id next to it counts as connected
    const match = /"?(?:id|account_id)"?\s*[:=]\s*"?([A-Za-z0-9_-]{4,})"?[^\n]{0,120}\bACTIVE\b|\bACTIVE\b[^\n]{0,120}"?(?:id|account_id)"?\s*[:=]\s*"?([A-Za-z0-9_-]{4,})/i.exec(result.text);
    if (match) found.push({ appId, slug, accountId: match[1] ?? match[2]!, status: "ACTIVE" });
  }
  return found;
}

async function connectViaConnect(appId: string, signal: AbortSignal): Promise<void> {
  const slug = SLUGS[appId]?.[0];
  if (!slug) throw new Error("Clowder doesn't know how to connect that app yet.");
  const result = await manage([{ name: slug, action: "add" }], signal);
  const links = result.text.match(URL_RE) ?? [];
  const link = links.find((u) => /composio|oauth|auth|connect|accounts\.google|github\.com\/login/i.test(u)) ?? links[0];
  if (!link) {
    deps.log(`composio: no sign-in link for ${slug}: ${result.text.slice(0, 600)}`);
    throw new Error(result.isError ? `Composio: ${result.text.slice(0, 200)}` : "Composio didn't return a sign-in link.");
  }
  deps.openExternal(link);
  deps.audit(`Opened sign-in for ${slug} in the browser`);
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3_000));
    if (signal.aborted) throw new Error("Cancelled.");
    const mine = await listToolkit(appId, slug, signal).catch(() => []);
    if (mine.length) {
      accounts = [...accounts.filter((a) => a.appId !== appId), ...mine.slice(0, 1)];
      deps.audit(`Connected ${slug} through Composio Connect`);
      return;
    }
  }
  throw new Error("Sign-in timed out. Try again when you're ready.");
}

/**
 * Which apps are connected. One "list" call covers every app; the answer is
 * keyed by toolkit (data.results.<slug>.accounts[]). If Composio rejects the
 * batch (an unknown toolkit name), fall back to one call per app.
 */
async function refreshConnect(): Promise<void> {
  const entries = Object.entries(SLUGS).map(([appId, slugs]) => ({ appId, slug: slugs[0]! }));
  try {
    const result = await manage(entries.map((e) => ({ name: e.slug, action: "list" as const })));
    const parsed = JSON.parse(result.text) as { data?: { results?: Record<string, { accounts?: { id?: string; status?: string }[] }> } };
    const results = parsed.data?.results;
    if (result.isError || !results) throw new Error("unexpected list answer");
    accounts = entries.flatMap((e) => {
      const active = (results[e.slug]?.accounts ?? []).find((a) => String(a.status).toUpperCase() === "ACTIVE" && a.id);
      return active ? [{ appId: e.appId, slug: e.slug, accountId: String(active.id), status: "ACTIVE" }] : [];
    });
    return;
  } catch {
    /* fall through to one call per app */
  }
  const results = await Promise.all(entries.map((e) => listToolkit(e.appId, e.slug).catch(() => [] as AppAccount[])));
  accounts = results.map((list) => list[0]).filter((a): a is AppAccount => !!a);
}

/** Remove a Connect account by id. */
async function disconnectViaConnect(appId: string): Promise<void> {
  const account = accounts.find((a) => a.appId === appId);
  if (!account) return;
  const result = await manage([{ name: account.slug, action: "remove", account_id: account.accountId }]);
  if (result.isError) throw new Error(`Composio: ${result.text.slice(0, 200)}`);
  deps.audit(`Disconnected ${account.slug}`);
}

function saveCache(): void {
  try {
    fs.writeFileSync(cacheFile(), JSON.stringify(cache), { encoding: "utf8", mode: 0o600 });
  } catch {
    /* only a cache */
  }
}

export function status(): AppsStatus {
  return {
    configured: !!(deps.getKey() || deps.getConsumerKey()),
    mode: usingConnect() ? "connect" : deps.getKey() ? "platform" : undefined,
    accounts,
    connecting: [...connecting.keys()],
    error: lastError,
  };
}

function publish(): void {
  deps.emit(status());
}

class ComposioError extends Error {
  status: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.status = statusCode;
  }
}

async function api<T>(method: string, route: string, body?: unknown, key = deps.getKey(), signal?: AbortSignal): Promise<T> {
  if (!key) throw new ComposioError("Add your Composio API key first.", 401);
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: { "x-api-key": key, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    redirect: "error",
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = json as { error?: { message?: string } | string; message?: string } | null;
    const message =
      (typeof err?.error === "object" ? err.error?.message : typeof err?.error === "string" ? err.error : undefined) ??
      err?.message ??
      `${res.status} ${res.statusText}`;
    throw new ComposioError(res.status === 401 ? "Composio rejected the API key." : `Composio: ${message}`, res.status);
  }
  return json as T;
}

const itemsOf = <T>(value: unknown): T[] => {
  const v = value as { items?: T[]; data?: T[] } | T[] | null;
  if (Array.isArray(v)) return v;
  return v?.items ?? v?.data ?? [];
};

/* ------------------------------------------------------------------- key */

export async function testKey(key: string): Promise<void> {
  await api("GET", "/toolkits?limit=1", undefined, key);
}

/** Forget cached ids that belonged to another Composio project. */
export function resetForNewKey(): void {
  cache = { slugs: {}, authConfigs: {} };
  accounts = [];
  session = null;
  lastError = undefined;
  saveCache();
}

/* -------------------------------------------------------------- accounts */

async function slugFor(appId: string): Promise<string> {
  const cached = cache.slugs[appId];
  if (cached) return cached;
  const candidates = SLUGS[appId];
  if (!candidates) throw new Error("Clowder doesn't know how to connect that app yet.");
  for (const slug of candidates) {
    try {
      await api("GET", `/toolkits/${encodeURIComponent(slug)}`);
      cache.slugs[appId] = slug;
      saveCache();
      return slug;
    } catch (error) {
      if (error instanceof ComposioError && error.status === 404) continue;
      throw error;
    }
  }
  throw new Error("Composio doesn't offer this app.");
}

const appIdForSlug = (slug: string): string | undefined =>
  Object.keys(SLUGS).find((id) => cache.slugs[id] === slug || SLUGS[id]!.includes(slug));

/** Re-read this user's connected accounts from Composio. */
export async function refresh(): Promise<AppsStatus> {
  if (usingConnect()) {
    try {
      await refreshConnect();
      lastError = undefined;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    publish();
    return status();
  }
  if (!deps.getKey()) {
    accounts = [];
    publish();
    return status();
  }
  try {
    const rows = itemsOf<{
      id: string;
      status: string;
      user_id?: string;
      toolkit?: { slug?: string };
      is_disabled?: boolean;
    }>(await api("GET", `/connected_accounts?user_ids=${USER_ID}&limit=100`));
    accounts = rows
      .filter((r) => (r.user_id === undefined || r.user_id === USER_ID) && r.status === "ACTIVE" && !r.is_disabled)
      .map((r) => {
        const slug = r.toolkit?.slug ?? "";
        return { appId: appIdForSlug(slug) ?? slug, slug, accountId: r.id, status: r.status };
      });
    lastError = undefined;
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  }
  publish();
  return status();
}

async function authConfigFor(slug: string): Promise<string> {
  const cached = cache.authConfigs[slug];
  if (cached) return cached;
  const existing = itemsOf<{ id: string; toolkit?: { slug?: string }; status?: string }>(
    await api("GET", `/auth_configs?toolkit_slug=${encodeURIComponent(slug)}`),
  ).find((c) => c.toolkit?.slug === slug && c.status !== "DISABLED");
  let id = existing?.id;
  if (!id) {
    const created = await api<{ auth_config?: { id?: string } }>("POST", "/auth_configs", {
      toolkit: { slug },
      auth_config: { type: "use_composio_managed_auth", credentials: {} },
    });
    id = created.auth_config?.id;
    if (!id) throw new Error("Composio didn't return an auth config.");
  }
  cache.authConfigs[slug] = id;
  saveCache();
  return id;
}

/**
 * Connect one app: open Composio's hosted sign-in page in the browser and wait
 * (up to 5 minutes) for the account to turn ACTIVE.
 */
export async function connect(appId: string): Promise<AppsStatus> {
  if (connecting.has(appId)) return status();
  const controller = new AbortController();
  connecting.set(appId, controller);
  lastError = undefined;
  publish();
  if (usingConnect()) {
    try {
      await connectViaConnect(appId, controller.signal);
      return status();
    } catch (error) {
      lastError = controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error);
      if (lastError) deps.log(`composio: connect ${appId} failed: ${lastError}`);
      return status();
    } finally {
      connecting.delete(appId);
      publish();
    }
  }
  try {
    const slug = await slugFor(appId);
    const authConfigId = await authConfigFor(slug);
    const link = await api<{ redirect_url?: string; connected_account_id?: string }>("POST", "/connected_accounts/link", {
      auth_config_id: authConfigId,
      user_id: USER_ID,
    });
    if (!link.redirect_url || !link.connected_account_id) throw new Error("Composio didn't return a sign-in link.");
    const url = new URL(link.redirect_url);
    if (url.protocol !== "https:") throw new Error("Composio returned an unexpected sign-in link.");
    deps.openExternal(url.toString());
    deps.audit(`Opened sign-in for ${slug} in the browser`);

    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2_000));
      if (controller.signal.aborted) throw new Error("Cancelled.");
      const account = await api<{ status?: string; status_reason?: string }>(
        "GET",
        `/connected_accounts/${encodeURIComponent(link.connected_account_id)}`,
        undefined,
        undefined,
        controller.signal,
      );
      if (account.status === "ACTIVE") {
        deps.audit(`Connected ${slug} through Composio`);
        session = null;
        return await refresh();
      }
      if (account.status && !["INITIALIZING", "INITIATED"].includes(account.status)) {
        throw new Error(`Sign-in ended: ${account.status_reason || account.status.toLowerCase()}.`);
      }
    }
    throw new Error("Sign-in timed out. Try again when you're ready.");
  } catch (error) {
    lastError = controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error);
    if (lastError) deps.log(`composio: connect ${appId} failed: ${lastError}`);
    return status();
  } finally {
    connecting.delete(appId);
    publish();
  }
}

export function cancelConnect(appId: string): void {
  connecting.get(appId)?.abort();
}

export async function disconnect(appId: string): Promise<AppsStatus> {
  if (usingConnect()) {
    await disconnectViaConnect(appId);
    return refresh();
  }
  const account = accounts.find((a) => a.appId === appId);
  if (account) {
    await api("DELETE", `/connected_accounts/${encodeURIComponent(account.accountId)}`);
    deps.audit(`Disconnected ${account.slug}`);
    session = null;
  }
  return refresh();
}

/* ------------------------------------------------------------------- mcp */

/**
 * An MCP server for the agent host covering the given connected apps, or null
 * when none of them is actually connected. The key is attached here, in main,
 * and only for a composio.dev address.
 */
export async function mcpServerFor(appIds: string[]): Promise<McpServer | null> {
  // Connect: one hosted server covers every app the user connected, and lets
  // agents connect more (they share the sign-in link in chat)
  if (usingConnect()) return connectServer();
  const key = deps.getKey();
  if (!key) return null;
  const slugs = [...new Set(accounts.filter((a) => appIds.includes(a.appId)).map((a) => a.slug))].sort();
  if (!slugs.length) return null;
  const cacheKey = slugs.join(",");
  if (!session || session.key !== cacheKey || Date.now() - session.at > 30 * 60_000) {
    const created = await api<{ mcp?: { url?: string } }>("POST", "/tool_router/session", {
      user_id: USER_ID,
      toolkits: { enable: slugs },
    });
    const url = created.mcp?.url;
    if (!url) throw new Error("Composio didn't return an MCP address.");
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !(parsed.hostname === "composio.dev" || parsed.hostname.endsWith(".composio.dev"))) {
      throw new Error("Composio returned an MCP address outside composio.dev.");
    }
    session = { key: cacheKey, url, at: Date.now() };
  }
  return {
    id: "composio",
    name: "Apps",
    url: session.url,
    enabled: true,
    hasToken: false,
    extraHeaders: { "x-api-key": key },
  };
}
