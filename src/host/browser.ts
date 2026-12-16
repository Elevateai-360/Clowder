import path from "node:path";
import fs from "node:fs";
/// <reference types="node" />
/**
 * The agents' browser: one real Chromium page in a WebContentsView, shown
 * live in the Browser tab and driven by the browser_* tools. It keeps its own
 * session (persist:clowder-browser) so a site you sign into stays signed in,
 * and nothing in it can reach the app, the vault or the file system.
 */
import { WebContentsView, session, type BrowserWindow, type Rectangle } from "electron";

export interface BrowserState {
  /** "shared", or the id of an agent with its own logins */
  key: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  /** the user is driving; agent actions wait */
  userControl: boolean;
}

interface Deps {
  window: () => BrowserWindow | undefined;
  emit: (state: BrowserState) => void;
  log: (line: string) => void;
}

const PARTITION = "persist:clowder-browser";
const HIDDEN = { x: 0, y: 0, width: 1280, height: 800 };
export const SHARED = "shared";

interface Page {
  view: WebContentsView;
  attachedTo: BrowserWindow | null;
  userControl: boolean;
}

let deps: Deps | null = null;
const pages = new Map<string, Page>();
const sessionsReady = new Set<string>();

export function initBrowser(d: Deps): void {
  deps = d;
}

/** Agents share one browser unless an agent has its own logins (its id is the key). */
export function browserKey(key: unknown): string {
  return typeof key === "string" && /^[\w-]{1,80}$/.test(key) ? key : SHARED;
}

function partitionFor(key: string): string {
  return key === SHARED ? PARTITION : PARTITION + "-" + key;
}

function lockDown(partition: string): void {
  if (sessionsReady.has(partition)) return;
  sessionsReady.add(partition);
  const ses = session.fromPartition(partition);
  // a page in the agents' browser gets no camera, location, notifications…
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  void ses.setProxy(proxyConfig()).catch(() => undefined);
}

function page(key: string): Page {
  if (!deps) throw new Error("The browser isn't ready yet.");
  let p = pages.get(key);
  if (!p || p.view.webContents.isDestroyed()) {
    const partition = partitionFor(key);
    lockDown(partition);
    const view = new WebContentsView({
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    view.setBackgroundColor("#ffffff");
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void wc.loadURL(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      if (!/^(https?:|about:blank)/i.test(url)) event.preventDefault();
    });
    const update = () => publish(key);
    wc.on("did-start-loading", update);
    wc.on("did-stop-loading", update);
    wc.on("did-navigate", update);
    wc.on("did-navigate-in-page", update);
    wc.on("page-title-updated", update);
    view.setBounds(HIDDEN);
    view.setVisible(false);
    p = { view, attachedTo: null, userControl: p?.userControl ?? false };
    pages.set(key, p);
  }
  const win = deps.window();
  if (win && !win.isDestroyed() && p.attachedTo !== win) {
    win.contentView.addChildView(p.view);
    p.attachedTo = win;
  }
  return p;
}

function web(key: string): Electron.WebContents {
  return page(key).view.webContents;
}

export function browserState(key = SHARED): BrowserState {
  const p = pages.get(key);
  const wc = p && !p.view.webContents.isDestroyed() ? p.view.webContents : null;
  return {
    key,
    url: wc?.getURL() ?? "",
    title: wc?.getTitle() ?? "",
    loading: wc?.isLoading() ?? false,
    canBack: wc?.navigationHistory.canGoBack() ?? false,
    canForward: wc?.navigationHistory.canGoForward() ?? false,
    userControl: p?.userControl ?? false,
  };
}

function publish(key: string): void {
  deps?.emit(browserState(key));
}

/** Show one browser over the Browser tab (null hides them all: another tab, a dialog on top…). */
export function setBounds(rect: Rectangle | null, key = SHARED): void {
  const show = !!rect && rect.width > 20 && rect.height > 20;
  for (const [k, p] of pages) {
    if (k === key && show) continue;
    p.view.setVisible(false);
    p.view.setBounds(HIDDEN);
  }
  if (!show) return;
  const p = page(key);
  p.view.setBounds({ x: Math.round(rect!.x), y: Math.round(rect!.y), width: Math.round(rect!.width), height: Math.round(rect!.height) });
  p.view.setVisible(true);
}

export function setUserControl(on: boolean, key = SHARED): BrowserState {
  page(key).userControl = on;
  publish(key);
  return browserState(key);
}

export function normalizeUrl(input: string): string {
  const raw = input.trim();
  if (!raw) return "about:blank";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(raw)) return "https://" + raw;
  return "https://duckduckgo.com/?q=" + encodeURIComponent(raw);
}

export async function navigate(input: string, key = SHARED): Promise<BrowserState> {
  const url = normalizeUrl(input);
  if (!/^(https?:|about:blank)/i.test(url)) throw new Error("Only web pages (http and https) can be opened.");
  const wc = web(key);
  try {
    await wc.loadURL(url);
  } catch (error) {
    // a redirect or an aborted sub-load still leaves a page worth reading
    if (!wc.getURL()) throw error;
  }
  publish(key);
  return browserState(key);
}

export function go(action: "back" | "forward" | "reload" | "stop", key = SHARED): BrowserState {
  const wc = web(key);
  if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  if (action === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  if (action === "reload") wc.reload();
  if (action === "stop") wc.stop();
  publish(key);
  return browserState(key);
}

/* ------------------------------------------------------- agent actions */

function assertAgentTurn(key: string): void {
  if (pages.get(key)?.userControl) throw new Error("The user has taken control of the browser. Wait, and ask them to hand it back when they're done.");
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function settle(wc: Electron.WebContents): Promise<void> {
  const until = Date.now() + 15_000;
  while (wc.isLoading() && Date.now() < until) await wait(150);
  await wait(250);
}

/** Runs in the page: numbers what can be clicked or typed into and returns the readable text. */
const READ_SCRIPT = `(() => {
  const sel = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[contenteditable=""],[contenteditable=true]';
  const out = [];
  let n = 0;
  document.querySelectorAll('[data-clowder-idx]').forEach((el) => el.removeAttribute('data-clowder-idx'));
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (r.width < 4 || r.height < 4 || style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none' || Number(style.opacity) === 0) continue;
    if (el.closest('[aria-hidden="true"],[inert]')) continue;
    if (n >= 150) break;
    n++;
    el.setAttribute('data-clowder-idx', String(n));
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'textarea' ? 'textbox' : tag === 'input' ? (el.type || 'text') : tag);
    const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.name || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 80) : '';
    const inView = r.bottom > 0 && r.top < innerHeight;
    out.push('[' + n + '] ' + role + (label ? ' "' + label + '"' : '') + (href ? ' -> ' + href : '') + (inView ? '' : ' (scroll to see)'));
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim();
  return { title: document.title, url: location.href, text: text.slice(0, 12000), more: text.length > 12000, elements: out, scroll: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight };
})()`;

/** The numbered elements from each session's last browser_read, so an approval card can say what a click hits. */
const elementNames = new Map<string, Map<number, string>>();

/** What element [index] was in the last browser_read of this session. */
export function elementName(index: number, key = SHARED): string | undefined {
  return elementNames.get(key)?.get(index);
}

export async function readPage(key = SHARED): Promise<string> {
  assertAgentTurn(key);
  const wc = web(key);
  if (!wc.getURL() || wc.getURL() === "about:blank") return "The browser is empty. Open a page with browser_open first.";
  await settle(wc);
  const page = (await wc.executeJavaScript(READ_SCRIPT, true)) as {
    title: string;
    url: string;
    text: string;
    more: boolean;
    elements: string[];
    scroll: number;
    height: number;
    viewport: number;
  };
  const names = new Map<number, string>();
  for (const line of page.elements) {
    const m = line.match(/^\[(\d+)\]\s*(.+)$/);
    if (m) names.set(Number(m[1]), m[2]!);
  }
  elementNames.set(key, names);
  const where = page.height > page.viewport ? ` · scrolled ${Math.round((page.scroll / Math.max(1, page.height - page.viewport)) * 100)}%` : "";
  return [
    `${page.title || "(untitled)"}\n${page.url}${where}`,
    "",
    page.text + (page.more ? "\n…(more below)" : ""),
    "",
    page.elements.length ? `Things you can click or type into (use the number):\n${page.elements.join("\n")}` : "Nothing clickable found.",
  ].join("\n");
}

/**
 * Bring an element into view and find a point that really hits it. Pages
 * with smooth scrolling move after scrollIntoView, so the position is taken
 * once scrolling has stopped; `hit` is false when something covers it.
 */
async function target(wc: Electron.WebContents, index: number): Promise<{ x: number; y: number; hit: boolean }> {
  const sel = `document.querySelector('[data-clowder-idx="${Number(index)}"]')`;
  const found = (await wc.executeJavaScript(`(() => { const el = ${sel}; if (!el) return false; el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); return true; })()`, true)) as boolean;
  if (!found) throw new Error(`There's no element [${index}] on this page any more. Read the page again to get fresh numbers.`);
  let last = "";
  for (let i = 0; i < 10; i++) {
    await wait(60);
    const pos = (await wc.executeJavaScript(
      `(() => { const el = ${sel}; if (!el) return null; const r = el.getBoundingClientRect(); const x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2; const at = document.elementFromPoint(x, y); return { x, y, hit: !!at && (el === at || el.contains(at) || at.contains(el)) }; })()`,
      true,
    )) as { x: number; y: number; hit: boolean } | null;
    if (!pos) break;
    const key = `${Math.round(pos.x)},${Math.round(pos.y)}`;
    if (key === last) return pos;
    last = key;
  }
  const pos = (await wc.executeJavaScript(`(() => { const el = ${sel}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, hit: false }; })()`, true)) as {
    x: number;
    y: number;
    hit: boolean;
  } | null;
  if (!pos) throw new Error(`There's no element [${index}] on this page any more. Read the page again to get fresh numbers.`);
  return pos;
}

function mouseClick(wc: Electron.WebContents, x: number, y: number): void {
  const at = { x: Math.round(x), y: Math.round(y) };
  // input only reaches a focused page
  wc.focus();
  wc.sendInputEvent({ type: "mouseMove", ...at });
  wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...at });
  wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...at });
}

export async function click(index: number, key = SHARED): Promise<string> {
  assertAgentTurn(key);
  const wc = web(key);
  const before = wc.getURL();
  const { x, y, hit } = await target(wc, index);
  if (hit) mouseClick(wc, x, y);
  // covered by a banner or overlay: click the element itself
  else await wc.executeJavaScript(`(() => { const el = document.querySelector('[data-clowder-idx="${Number(index)}"]'); if (el) el.click(); })()`, true);
  // sites that navigate in-page (GitHub, most apps) change the address a moment later
  for (let i = 0; i < 12 && wc.getURL() === before; i++) await wait(150);
  await settle(wc);
  publish(key);
  const after = wc.getURL();
  return after !== before ? `Clicked [${index}]. The page is now ${after}. Read it to see what changed.` : `Clicked [${index}]. Read the page to see what changed.`;
}

export async function typeInto(index: number, text: string, submit: boolean, key = SHARED): Promise<string> {
  assertAgentTurn(key);
  const wc = web(key);
  const { x, y } = await target(wc, index);
  mouseClick(wc, x, y);
  // clear what's there, then type like a person would
  await wc.executeJavaScript(
    `(() => { const el = document.querySelector('[data-clowder-idx="${Number(index)}"]'); if (!el) return; el.focus(); if ('value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); } else if (el.isContentEditable) { el.textContent = ''; } })()`,
    true,
  );
  await wc.insertText(text);
  if (submit) {
    const before = wc.getURL();
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    wc.sendInputEvent({ type: "char", keyCode: "\r" });
    wc.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    for (let i = 0; i < 10 && wc.getURL() === before && !wc.isLoading(); i++) await wait(150);
    // some pages ignore a synthetic Enter: submit the field's form instead
    if (wc.getURL() === before && !wc.isLoading()) {
      await wc.executeJavaScript(
        `(() => { const el = document.querySelector('[data-clowder-idx="${Number(index)}"]'); const form = el && el.form; if (form) { form.requestSubmit ? form.requestSubmit() : form.submit(); return true; } return false; })()`,
        true,
      );
      await wait(300);
    }
    await settle(wc);
  }
  publish(key);
  return `Typed ${text.length} characters into [${index}]${submit ? " and pressed Enter" : ""}.`;
}

export async function scroll(direction: "down" | "up" | "top" | "bottom", key = SHARED): Promise<string> {
  assertAgentTurn(key);
  const wc = web(key);
  const js =
    direction === "top"
      ? "scrollTo(0, 0)"
      : direction === "bottom"
        ? "scrollTo(0, document.documentElement.scrollHeight)"
        : `scrollBy(0, ${direction === "down" ? "" : "-"}Math.round(innerHeight * 0.85))`;
  await wc.executeJavaScript(`${js}; Math.round(scrollY)`, true);
  return `Scrolled ${direction}. Read the page to see what's there now.`;
}

export async function back(key = SHARED): Promise<string> {
  assertAgentTurn(key);
  const wc = web(key);
  if (!wc.navigationHistory.canGoBack()) return "There's no previous page.";
  wc.navigationHistory.goBack();
  await wait(300);
  await settle(wc);
  publish(key);
  return `Went back to ${wc.getURL()}.`;
}

export async function open(url: string, key = SHARED): Promise<string> {
  assertAgentTurn(key);
  const state = await navigate(url, key);
  await settle(web(key));
  return `Opened ${state.url || url}${state.title ? ` — "${state.title}"` : ""}. Read the page to see it.`;
}

/* ------------------------------------------------------------ proxy and cleanup */

let proxyRules = "";
// local and private addresses never go through the proxy
const proxyConfig = () =>
  proxyRules ? { proxyRules, proxyBypassRules: "<local>;localhost;127.0.0.1;::1;10.0.0.0/8;172.16.0.0/12;192.168.0.0/16" } : { mode: "direct" as const };

/** Erase a browser's logins and cache (a deleted profile). The shared browser can't be erased this way. */
export async function forgetBrowser(key: unknown): Promise<void> {
  const k = browserKey(key);
  if (k === SHARED) throw new Error("The shared browser can't be removed.");
  const ses = session.fromPartition(partitionFor(k));
  await ses.clearStorageData();
  await ses.clearCache();
}

/** Route the agents' browser through a SOCKS5 proxy ("" = straight to the internet). */
export async function applyProxy(rule: string): Promise<void> {
  proxyRules = rule;
  await Promise.all([...sessionsReady].map((p) => session.fromPartition(p).setProxy(proxyConfig()).catch(() => undefined)));
}

/** Clear the agents' browser cache, or sign them out of every site (cookies and site data). */
export async function clearBrowserData(userData: string, what: "cache" | "signout"): Promise<void> {
  const partitions = new Set<string>([...sessionsReady, PARTITION]);
  try {
    for (const f of fs.readdirSync(path.join(userData, "Partitions"))) if (f.startsWith("clowder-browser")) partitions.add(`persist:${f}`);
  } catch {
    /* nothing stored yet */
  }
  for (const p of partitions) {
    const ses = session.fromPartition(p);
    if (what === "cache") await ses.clearCache();
    else await ses.clearStorageData();
  }
}
