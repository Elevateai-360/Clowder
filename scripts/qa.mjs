// Local QA harness: drives headless Chrome over CDP so desktop and mobile
// layouts can be measured and screenshotted without adding test dependencies.
// Usage: node scripts/qa.mjs <width> <height> <outfile> [scenario]
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL_BASE = process.env.QA_URL ?? "http://127.0.0.1:5211/";
const PORT = 9223;

const [, , wArg = "1440", hArg = "900", outArg = "shot.png", scenario = "none"] = process.argv;
const width = Number(wArg);
const height = Number(hArg);

const profile = `${process.env.TEMP}\\dsh-qa-${Date.now()}`;
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function waitForDevtools() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  throw new Error("devtools endpoint never came up");
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

const evaluate = (cdp, expression) =>
  cdp
    .send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    .then((r) => {
      if (r.exceptionDetails) {
        throw new Error(
          `evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
        );
      }
      return r.result?.value;
    });

try {
  await waitForDevtools();
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  const cdp = new Cdp(ws);

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: width < 700 ? 2 : 1,
    mobile: width < 700,
  });
  await cdp.send("Page.navigate", { url: URL_BASE });
  await sleep(1800);

  if (scenario === "interact" && width >= 700) {
    // open the model picker, then move to the Atlas thread
    await evaluate(cdp, `document.querySelectorAll('header button')[1]?.click()`);
    await sleep(500);
    await evaluate(cdp, `document.querySelector('button[aria-haspopup="dialog"]')?.click()`);
    await sleep(600);
  }

  if (scenario === "atlas") {
    await evaluate(
      cdp,
      `[...document.querySelectorAll('aside button')].find(b => b.textContent?.includes('Atlas'))?.click()`,
    );
    await sleep(700);
  }

  if (scenario === "panel") {
    await evaluate(
      cdp,
      `[...document.querySelectorAll('aside button')].find(b => b.textContent?.includes('Atlas'))?.click()`,
    );
    await sleep(500);
    await evaluate(cdp, `document.querySelector('button[aria-label="Computer panel"]')?.click()`);
    await sleep(800);
  }

  if (scenario === "menu") {
    await evaluate(
      cdp,
      `(() => { const b = [...document.querySelectorAll('aside button')].find(b => b.textContent?.includes('Emailly'));
        if (!b) return false;
        const r = b.getBoundingClientRect();
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 40, clientY: r.top + 20 }));
        return true; })()`,
    );
    await sleep(600);
  }

  if (scenario === "drawer") {
    await evaluate(cdp, `document.querySelector('button[aria-label="Open bots"]')?.click()`);
    await sleep(700);
  }

  if (scenario === "question") {
    await evaluate(
      cdp,
      `[...document.querySelectorAll('aside button')].find(b => b.textContent?.includes('Emailly'))?.click()`,
    );
    await sleep(900);
  }

  let state = null;

  if (scenario === "typing") {
    await evaluate(
      cdp,
      `(() => {
        const ta = document.querySelector('textarea');
        if (!ta) return false;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        set.call(ta, 'Summarise the sheet');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
    );
    await sleep(250);
    await evaluate(cdp, `document.querySelector('button[aria-label="Send message"]')?.click()`);
    await sleep(450);
  }

  if (scenario === "actions") {
    const order = () =>
      evaluate(
        cdp,
        `[...document.querySelectorAll('aside button')].map(b => (b.textContent||'').split('\\n')[0].trim()).filter(Boolean).slice(0, 9)`,
      );
    const before = await order();
    await evaluate(
      cdp,
      `(() => { const b = [...document.querySelectorAll('aside button')].find(b => b.textContent?.includes('Pixel'));
        const r = b.getBoundingClientRect();
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 40, clientY: r.top + 20 }));
        return true; })()`,
    );
    await sleep(500);
    const pinned = await evaluate(
      cdp,
      `(() => { const item = [...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent?.trim() === 'Pin'); if (!item) return false; item.click(); return true; })()`,
    );
    await sleep(700);
    const after = await order();
    state = { before, after, pinned, toast: await evaluate(cdp, `document.querySelector('[role="status"]')?.textContent ?? null`) };
  }

  if (scenario === "scroll") {
    await evaluate(cdp, `(() => { const l = document.querySelector('[role="log"]'); if (!l) return false; l.scrollTop = 0; l.dispatchEvent(new Event('scroll')); return true; })()`);
    await sleep(600);
    state = await evaluate(
      cdp,
      `(() => { const b = document.querySelector('button[aria-label="Scroll to latest"]'); return { scrollTop: document.querySelector('[role="log"]')?.scrollTop, buttonClass: b ? b.className : null, buttonVisible: b ? getComputedStyle(b).opacity : null }; })()`,
    );
    await evaluate(cdp, `document.querySelector('button[aria-label="Scroll to latest"]')?.click()`);
    await sleep(900);
    state.afterClickScrollTop = await evaluate(cdp, `document.querySelector('[role="log"]')?.scrollTop`);
    state.scrollHeight = await evaluate(cdp, `(() => { const l = document.querySelector('[role="log"]'); return l ? l.scrollHeight - l.clientHeight : null; })()`);
  }

  if (scenario === "flow") {
    const steps = [];
    const clickByText = async (text) => {
      const ok = await evaluate(
        cdp,
        `(() => { const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').replace(/\\s+/g,'').includes(${JSON.stringify(
          text.replace(/\s+/g, ""),
        )})); if (!b) return false; b.click(); return true; })()`,
      );
      steps.push(`${text}:${ok}`);
      return ok;
    };

    await clickByText("Atlas");
    await sleep(500);
    await clickByText("CLisbon");
    await sleep(1600);
    steps.push(`bubblesAfterAnswer:${await evaluate(cdp, `document.querySelectorAll('[role="log"] [data-author]').length`)}`);

    await evaluate(
      cdp,
      `(() => {
        const ta = document.querySelector('textarea');
        if (!ta) return false;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        set.call(ta, 'Ship the 977 row sheet and tell me what changed');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
    );
    await sleep(300);
    const typed = await evaluate(cdp, `document.querySelector('textarea')?.value ?? ''`);
    await evaluate(cdp, `document.querySelector('button[aria-label="Send message"]')?.click()`);
    await sleep(1700);

    await evaluate(cdp, `document.querySelector('button[aria-haspopup="dialog"]')?.click()`);
    await sleep(500);
    await clickByText("Claude Sonnet 4.5");
    await sleep(600);

    state = await evaluate(
      cdp,
      `(() => {
        const bubbles = [...document.querySelectorAll('[role="log"] [data-author]')].map(b => ({
          author: b.dataset.author,
          text: (b.textContent || '').slice(0, 70),
        }));
        return {
          bubbleCount: bubbles.length,
          lastThree: bubbles.slice(-3),
          headerModel: document.querySelector('button[aria-haspopup="dialog"]')?.textContent?.trim(),
          answered: !!document.querySelector('[role="log"] button[aria-pressed]'),
          toast: document.querySelector('[role="status"]')?.textContent ?? null,
        };
      })()`,
    );
    if (state) state.steps = steps;
    if (state) state.typed = typed;
  }

  const diagnostics = await evaluate(
    cdp,
    `(() => {
      const out = { innerWidth, innerHeight, docScroll: document.documentElement.scrollWidth, docClient: document.documentElement.clientWidth };
      const pick = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), right: Math.round(r.right), scrollW: el.scrollWidth }; };
      out.main = pick('main');
      out.header = pick('header');
      out.log = pick('[role="log"]');
      out.column = pick('[role="log"] > div');
      out.bubble = pick('[role="log"] [data-author] > div');
      out.composerForm = pick('form');
      out.sidebar = pick('aside');
      out.overflowing = [...document.querySelectorAll('body *')]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 8)
        .map((el) => ({ tag: el.tagName, cls: (el.className || '').toString().slice(0, 70), right: Math.round(el.getBoundingClientRect().right) }));
      return out;
    })()`,
  );

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  mkdirSync(outArg.replace(/[^/\\\\]+$/, ""), { recursive: true });
  writeFileSync(outArg, Buffer.from(shot.data, "base64"));

  console.log(JSON.stringify({ scenario, width, height, state, diagnostics }, null, 2));
  ws.close();
} finally {
  chrome.kill();
}
