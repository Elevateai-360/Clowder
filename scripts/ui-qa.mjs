// Exercises the controls that were inert: new thread, Automations, Plugins,
// Settings, profile menu — then reloads to prove the state persists.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL_BASE = process.env.QA_URL ?? "http://127.0.0.1:5212/";
const PORT = 9241;
const OUT = "D:\\personal-projects\\tombot\\.ref\\shots";
const [, , wArg = "1440", hArg = "900", tag = "ui"] = process.argv;

mkdirSync(OUT, { recursive: true });
const profile = `${process.env.TEMP}\\uiqa-${Date.now()}`;
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { resolve: res, reject: rej }));
  }
}

const evaluate = (cdp, expression) =>
  cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }).then((r) => {
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  });

const clickText = (cdp, text, sel = "button") =>
  evaluate(cdp, `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})]
    .find((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())}));
    if (!b) return false; b.click(); return true; })()`);

const report = {};
let cdp;
let ws;

async function shoot(name) {
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}\\${tag}-${name}.png`, Buffer.from(shot.data, "base64"));
}

try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
    await sleep(150);
  }
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
  cdp = new Cdp(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: Number(wArg), height: Number(hArg), deviceScaleFactor: Number(wArg) < 700 ? 2 : 1, mobile: Number(wArg) < 700,
  });
  await cdp.send("Page.navigate", { url: URL_BASE });
  await sleep(1500);

  // --- 1. new thread
  report.threadsBefore = await evaluate(cdp, `document.querySelectorAll('[role="log"] [data-author]').length`);
  await evaluate(cdp, `document.querySelector('aside button[aria-label="New chat"]')?.click()`);
  await sleep(500);
  report.emptyStateAfterNew = await evaluate(
    cdp,
    `document.body.textContent.includes('Send a message to start the conversation')`,
  );
  await shoot("new-thread");

  // --- 2. send inside the new thread
  await evaluate(cdp, `(() => { const ta = document.querySelector('textarea');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(ta, 'Draft the launch plan'); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  await evaluate(cdp, `document.querySelector('button[aria-label="Send message"]')?.click()`);
  await sleep(1700);
  report.newThreadTranscript = await evaluate(
    cdp,
    `[...document.querySelectorAll('[role="log"] [data-author]')].map((n) => n.textContent.slice(0, 40))`,
  );
  report.threadTitleUpdated = await evaluate(
    cdp,
    `document.querySelector('header button[aria-haspopup="menu"]')?.textContent?.includes('Draft the launch plan')`,
  );

  // --- 3. automations
  report.automationsOpened = await clickText(cdp, "automations", "aside button");
  await sleep(500);
  const autoBefore = await evaluate(cdp, `document.querySelectorAll('[role="dialog"] [role="switch"]').length`);
  await evaluate(cdp, `(() => { const inp = document.querySelector('[role="dialog"] input[aria-label="Automation name"]');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(inp, 'Weekly investor update'); inp.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  await clickText(cdp, "add", '[role="dialog"] button');
  await sleep(400);
  const autoAfter = await evaluate(cdp, `document.querySelectorAll('[role="dialog"] [role="switch"]').length`);
  report.automations = { before: autoBefore, after: autoAfter, added: autoAfter === autoBefore + 1 };
  await shoot("automations");
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[aria-label^="Close"]')?.click()`);
  await sleep(300);

  // --- 4. plugins
  report.pluginsOpened = await clickText(cdp, "plugins", "aside button");
  await sleep(500);
  const connectedBefore = await evaluate(cdp, `[...document.querySelectorAll('[role="dialog"] button[aria-pressed]')].filter(b => b.getAttribute('aria-pressed') === 'true').length`);
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[aria-label="Connect GitHub"]')?.click()`);
  await sleep(300);
  const connectedAfter = await evaluate(cdp, `[...document.querySelectorAll('[role="dialog"] button[aria-pressed]')].filter(b => b.getAttribute('aria-pressed') === 'true').length`);
  report.plugins = { connectedBefore, connectedAfter, toggled: connectedAfter === connectedBefore + 1 };
  await shoot("plugins");
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[aria-label^="Close"]')?.click()`);
  await sleep(300);

  // --- 5. settings
  report.settingsOpened = await evaluate(cdp, `document.querySelector('aside button[aria-label="Settings"]')?.click(); true`);
  await sleep(500);
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[aria-label="Accent #7c5cff"]')?.click()`);
  await sleep(300);
  report.accentApplied = await evaluate(
    cdp,
    `getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim()`,
  );
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[role="switch"][aria-label="Reduce motion"]')?.click()`);
  await sleep(300);
  report.reduceMotionClass = await evaluate(cdp, `document.documentElement.classList.contains('reduce-motion')`);
  await shoot("settings");
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[aria-label^="Close"]')?.click()`);
  await sleep(300);

  // --- 6. profile menu
  report.profileOpened = await evaluate(cdp, `document.querySelector('aside button[aria-label="Your profile"]')?.click(); true`);
  await sleep(400);
  report.profileMenuVisible = await evaluate(cdp, `!!document.querySelector('[role="menu"][aria-label="Your profile"]')`);
  await shoot("profile");
  await clickText(cdp, "settings", '[role="menu"] button');
  await sleep(400);
  report.settingsFromProfile = await evaluate(cdp, `!!document.querySelector('[role="dialog"]')`);
  await evaluate(cdp, `document.querySelector('[role="dialog"] button[aria-label^="Close"]')?.click()`);

  // --- 7. persistence across reload
  await sleep(400);
  await cdp.send("Page.reload");
  await sleep(1600);
  report.persisted = await evaluate(
    cdp,
    `(() => {
      const raw = localStorage.getItem('tombot:state:v1');
      if (!raw) return { stored: false };
      const s = JSON.parse(raw);
      return {
        stored: true,
        automations: s.automations?.length ?? 0,
        githubConnected: s.plugins?.find((p) => p.id === 'github')?.connected ?? null,
        accent: s.prefs?.accent ?? null,
        reduceMotion: s.prefs?.reduceMotion ?? null,
        threads: Object.values(s.threads ?? {}).flat().length,
      };
    })()`,
  );
  report.documentScroll = await evaluate(cdp, `document.documentElement.scrollWidth`);
  report.innerWidth = await evaluate(cdp, `innerWidth`);
  await shoot("after-reload");

  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.log(JSON.stringify({ error: String(error), report }, null, 2));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
}
