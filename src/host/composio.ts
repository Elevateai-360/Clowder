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
import { setTimeout as pause } from "node:timers/promises";
import { callTool, forgetSession, listTools, type McpTool } from "../lib/mcp";
import type { McpServer } from "../types";
import { APP_TOOLKITS as SLUGS } from "../lib/appConnections";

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
  /** The browser launch completed; account authorization is still pending. */
  awaitingSignIn?: string[];
  /** App ids with an unexpired sign-in link held only in the main process. */
  signInLinks?: string[];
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
  openExternal: (url: string) => void | Promise<void>;
  emit: (status: AppsStatus) => void;
  audit: (summary: string) => void;
  log: (line: string) => void;
}

let deps: ComposioDeps;
let cache: Cache = { slugs: {}, authConfigs: {} };
let accounts: AppAccount[] = [];
let lastError: string | undefined;
const connecting = new Map<string, AbortController>();
const awaitingSignIn = new Set<string>();
const signInLinks = new Map<string, { url: string; expiresAt: number }>();
const REQUEST_TIMEOUT = 30_000;
const SIGN_IN_TIMEOUT = 5 * 60_000;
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
const watchAccountsChecked = new WeakMap<AbortSignal, Set<string>>();

/** Watch readers supply fixed GET endpoints. No credentials leave this process. */
export async function readWatchApi(appId: string, accountId: string, endpoint: string, query: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const url = new URL(endpoint);
  const allowed = appId === "gmail" ? url.origin === "https://gmail.googleapis.com" && url.pathname.startsWith("/gmail/v1/users/me/messages")
    : appId === "calendar" ? url.origin === "https://www.googleapis.com" && /^\/calendar\/v3\/calendars\/[^/]+\/events$/.test(url.pathname)
    : appId === "github" && url.origin === "https://api.github.com" && /^\/repos\/[\w-]+\/[\w.-]+\/events$/.test(url.pathname);
  if (!allowed || url.search || url.hash || url.username || url.password) throw Error("Unsupported watch endpoint.");
  const slug = cache.slugs[appId] ?? SLUGS[appId]?.[0];
  if (!slug) throw Error("Unsupported app.");
  const parameters = Object.entries(query).map(([name, value]) => ({ name, value, type: "query" }));
  let result: unknown;
  if (usingConnect()) {
    const checked = watchAccountsChecked.get(signal) ?? new Set<string>();
    if (!checked.has(`${appId}:${accountId}`)) {
      const active = await listToolkit(appId, slug, signal);
      const ids = [...new Set(active.map((a) => a.accountId))];
      if (ids.length !== 1 || ids[0] !== accountId) throw Error(`Reconnect ${appId} and edit this watch. Watches require one active account per app.`);
      checked.add(`${appId}:${accountId}`); watchAccountsChecked.set(signal, checked);
    }
    const r = await callTool(connectServer(), "COMPOSIO_PROXY_EXECUTE", { toolkit_slug: slug, endpoint, method: "GET", parameters }, signal, 2_000_000);
    if (r.isError) throw Error(`Couldn't read ${appId}. Check its connection and permissions.`);
    try { result = JSON.parse(r.text); } catch { throw Error("The app returned an incomplete response. Try a narrower filter."); }
  } else {
    if (!accounts.some((a) => a.appId === appId && a.accountId === accountId && a.status === "ACTIVE")) throw Error(`Reconnect ${appId} and edit this watch.`);
    result = await api("POST", "/tools/execute/proxy", { connected_account_id: accountId, user_id: USER_ID, endpoint, method: "GET", parameters }, undefined, signal);
  }
  return unwrapWatchResponse(result);
}

export function unwrapWatchResponse(input: unknown): unknown {
  let value = input;
  for (let i = 0; i < 5; i++) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const r = value as Record<string, unknown>;
    if (r.status === 401 || r.status_code === 401) throw Error("The app's sign-in has expired or was rejected. Reconnect it in Apps, then edit and save this watch.");
    if (r.status === 403 || r.status_code === 403) throw Error("The app denied read access. Reconnect it with the required permissions, then edit and save this watch.");
    if (r.successful === false || r.success === false || r.error || (typeof r.status === "number" && r.status >= 400) || (typeof r.status_code === "number" && r.status_code >= 400)) throw Error("The app rejected the read request. Check the connection and filter.");
    if ("data" in r) value = r.data;
    else if ("response_data" in r) value = r.response_data;
    else return value;
    if (typeof value === "string") { try { value = JSON.parse(value); } catch { throw Error("The app returned an unreadable response."); } }
  }
  throw Error("Unexpected app response.");
}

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
    const tools = await listTools(probe, AbortSignal.timeout(REQUEST_TIMEOUT));
    if (!tools.length) throw new Error("Composio Connect answered but offered no tools.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(/401|403|unauthor|forbidden/i.test(message) ? "Composio rejected the key." : `Couldn't reach Composio Connect: ${message}`);
  } finally {
    forgetSession(probe.id);
  }
}

async function manageTool(signal?: AbortSignal): Promise<McpTool> {
  const tools = await listTools(connectServer(), signal);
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
  const bounded = signal ?? AbortSignal.timeout(REQUEST_TIMEOUT);
  const tool = await manageTool(bounded);
  return callTool(connectServer(), tool.name, { toolkits: ops }, bounded);
}

const URL_RE = /https:\/\/[^\s"'<>)\]\\]+/g;
let loggedListShape = false;

/** Bound even operations (such as browser launch) that don't accept an AbortSignal. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason ?? new Error("Cancelled."));
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    work.then((value) => { signal.removeEventListener("abort", aborted); resolve(value); }, (error) => { signal.removeEventListener("abort", aborted); reject(error); });
  });
}

async function request<T>(signal: AbortSignal, work: (bounded: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]);
  bounded.throwIfAborted();
  try { return await abortable(work(bounded), bounded); }
  catch (error) {
    if (!signal.aborted && bounded.aborted) throw new Error("Composio didn't respond within 30 seconds. Try connecting again.");
    throw error;
  }
}

export function signInLink(appId: string): string {
  const link = signInLinks.get(appId);
  if (!link || link.expiresAt <= Date.now()) throw new Error("This sign-in link expired. Click Connect to get a new one.");
  return link.url;
}

export async function openSignIn(appId: string): Promise<void> {
  const url = signInLink(appId);
  await abortable(Promise.resolve(deps.openExternal(url)), AbortSignal.timeout(REQUEST_TIMEOUT));
}

async function launchSignIn(appId: string, url: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (new URL(url).protocol !== "https:") throw new Error("Composio returned an unexpected sign-in link.");
  signInLinks.set(appId, { url, expiresAt: Date.now() + SIGN_IN_TIMEOUT });
  publish();
  try { await request(signal, async () => { await deps.openExternal(url); }); }
  catch (error) {
    if (signal.aborted) throw error;
    throw new Error("Couldn't open your browser. Use Open sign-in page or Copy sign-in link on the card.");
  }
  signal.throwIfAborted();
  awaitingSignIn.add(appId);
  publish();
  deps.audit(`Opened sign-in for ${appId} in the browser`);
}

/** Active accounts for one toolkit, from a "list" answer (JSON, or text as a fallback). */
async function listToolkit(appId: string, slug: string, signal?: AbortSignal): Promise<AppAccount[]> {
  const result = await manage([{ name: slug, action: "list" }], signal);
  if (!loggedListShape) {
    loggedListShape = true;
    // shape only, to keep the parser honest; account ids and aliases, no secrets
    deps.log(`composio: received account status for ${slug}`);
  }
  if (result.isError) throw new Error(`Composio couldn't check the ${appId} connection. Try again.`);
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
  const result = await request(signal, (bounded) => manage([{ name: slug, action: "add" }], bounded));
  const links = result.text.match(URL_RE) ?? [];
  const link = links.find((u) => /composio|oauth|auth|connect|accounts\.google|github\.com\/login/i.test(u)) ?? links[0];
  if (!link) {
    deps.log(`composio: no HTTPS sign-in link returned for ${slug}`);
    throw new Error("Composio didn't return a sign-in link. Try connecting again.");
  }
  await launchSignIn(appId, link, signal);
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    await pause(3_000, undefined, { signal });
    if (signal.aborted) throw new Error("Cancelled.");
    const mine = await request(signal, (bounded) => listToolkit(appId, slug, bounded));
    signal.throwIfAborted();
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
    awaitingSignIn: [...awaitingSignIn],
    signInLinks: [...signInLinks.entries()].filter(([, link]) => link.expiresAt > Date.now()).map(([id]) => id),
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
    signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT),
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
  for (const controller of connecting.values()) controller.abort();
  awaitingSignIn.clear();
  signInLinks.clear();
  cache = { slugs: {}, authConfigs: {} };
  accounts = [];
  session = null;
  lastError = undefined;
  saveCache();
}

/* -------------------------------------------------------------- accounts */

async function slugFor(appId: string, signal?: AbortSignal): Promise<string> {
  const cached = cache.slugs[appId];
  if (cached) return cached;
  const candidates = SLUGS[appId];
  if (!candidates) throw new Error("Clowder doesn't know how to connect that app yet.");
  for (const slug of candidates) {
    try {
      await api("GET", `/toolkits/${encodeURIComponent(slug)}`, undefined, undefined, signal);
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

async function authConfigFor(slug: string, signal?: AbortSignal): Promise<string> {
  const cached = cache.authConfigs[slug];
  if (cached) return cached;
  const existing = itemsOf<{ id: string; toolkit?: { slug?: string }; status?: string }>(
    await api("GET", `/auth_configs?toolkit_slug=${encodeURIComponent(slug)}`, undefined, undefined, signal),
  ).find((c) => c.toolkit?.slug === slug && c.status !== "DISABLED");
  let id = existing?.id;
  if (!id) {
    const created = await api<{ auth_config?: { id?: string } }>("POST", "/auth_configs", {
      toolkit: { slug },
      auth_config: { type: "use_composio_managed_auth", credentials: {} },
    }, undefined, signal);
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
  if (!Object.hasOwn(SLUGS, appId)) throw new Error("Clowder doesn't know how to connect that app yet.");
  if (connecting.has(appId)) return status();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(SIGN_IN_TIMEOUT)]);
  connecting.set(appId, controller);
  signInLinks.delete(appId);
  lastError = undefined;
  publish();
  try {
    await abortable(usingConnect() ? connectViaConnect(appId, signal) : connectPlatform(appId, signal), signal);
  } catch (error) {
    lastError = controller.signal.aborted ? undefined : signal.aborted ? "Sign-in timed out. Click Connect to try again." : error instanceof Error ? error.message : String(error);
    if (lastError) deps.log(`composio: connect ${appId} failed: ${lastError}`);
  } finally {
    if (connecting.get(appId) === controller) connecting.delete(appId);
    awaitingSignIn.delete(appId);
    if (accounts.some((a) => a.appId === appId && a.status === "ACTIVE")) signInLinks.delete(appId);
    publish();
  }
  return status();
}

async function connectPlatform(appId: string, signal: AbortSignal): Promise<void> {
    const slug = await request(signal, (bounded) => slugFor(appId, bounded));
    const authConfigId = await request(signal, (bounded) => authConfigFor(slug, bounded));
    const link = await request(signal, (bounded) => api<{ redirect_url?: string; connected_account_id?: string }>("POST", "/connected_accounts/link", {
      auth_config_id: authConfigId,
      user_id: USER_ID,
    }, undefined, bounded));
    if (!link.redirect_url || !link.connected_account_id) throw new Error("Composio didn't return a sign-in link.");
    const accountId = link.connected_account_id;
    const url = new URL(link.redirect_url);
    if (url.protocol !== "https:") throw new Error("Composio returned an unexpected sign-in link.");
    await launchSignIn(appId, url.toString(), signal);

    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      await pause(2_000, undefined, { signal });
      signal.throwIfAborted();
      const account = await request(signal, (bounded) => api<{ status?: string; status_reason?: string }>(
        "GET",
        `/connected_accounts/${encodeURIComponent(accountId)}`,
        undefined,
        undefined,
        bounded,
      ));
      signal.throwIfAborted();
      if (account.status === "ACTIVE") {
        deps.audit(`Connected ${slug} through Composio`);
        session = null;
        await refresh();
        return;
      }
      if (account.status && !["INITIALIZING", "INITIATED"].includes(account.status)) {
        throw new Error(`Sign-in ended: ${account.status_reason || account.status.toLowerCase()}.`);
      }
    }
    throw new Error("Sign-in timed out. Try again when you're ready.");
}

export function cancelConnect(appId: string): void {
  connecting.get(appId)?.abort();
  signInLinks.delete(appId);
  awaitingSignIn.delete(appId);
  publish();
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
