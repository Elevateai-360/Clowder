// QA for the cat icon studio: layout metrics, SVG id scoping, the workflow
// player, copy feedback, real downloads and screenshots — all over CDP.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL_BASE = process.env.QA_URL ?? "http://127.0.0.1:5311/";
const PORT = 9231;
const OUT = process.env.QA_OUT ?? "D:\\personal-projects\\tombot\\.ref\\cat-shots";
const DOWNLOADS = "D:\\personal-projects\\tombot\\.ref\\cat-downloads";

const [, , wArg = "1440", hArg = "950", name = "desktop", mode = "full"] = process.argv;
const width = Number(wArg);
const height = Number(hArg);

mkdirSync(OUT, { recursive: true });
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const profile = `${process.env.TEMP}\\catqa-${Date.now()}`;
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
      /* not up */
    }
    await sleep(150);
  }
  throw new Error("devtools never started");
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
        throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      }
      return r.result?.value;
    });

let result = {};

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
  await cdp.send("Browser.grantPermissions", {
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
    origin: new URL(URL_BASE).origin,
  });
  await cdp.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: DOWNLOADS,
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: width < 700 ? 2 : 1,
    mobile: width < 700,
  });
  await cdp.send("Page.navigate", { url: URL_BASE });
  await sleep(1500);

  result = await evaluate(
    cdp,
    `(() => {
      const ids = [...document.querySelectorAll('svg [id]')].map((el) => el.id);
      const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
      const svgCount = document.querySelectorAll('svg[viewBox="0 0 120 120"]').length;
      const animated = [...document.querySelectorAll('svg[viewBox="0 0 120 120"]')]
        .filter((s) => { const st = s.querySelector('style'); return st && /@keyframes/.test(st.textContent); }).length;
      const overflowing = [...document.querySelectorAll('body *')]
        .filter((el) => !el.closest('.rail__list'))
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1).length;
      return {
        tiles: document.querySelectorAll('.tile').length,
        cards: document.querySelectorAll('.card').length,
        coreCards: document.querySelectorAll('#grid-core .card').length,
        bonusCards: document.querySelectorAll('#grid-bonus .card').length,
        svgCount, animatedWithKeyframes: animated,
        duplicateIds: [...new Set(dup)].length,
        docScroll: document.documentElement.scrollWidth,
        innerWidth,
        overflowing,
        badge: document.getElementById('demo-badge')?.textContent,
        columns: getComputedStyle(document.getElementById('grid-core')).gridTemplateColumns.split(' ').length,
      };
    })()`,
  );

  if (mode === "full") {
    // workflow player: play, then confirm it advances and pauses
    const before = await evaluate(cdp, `document.getElementById('demo-badge').textContent`);
    await evaluate(cdp, `document.getElementById('play').click()`);
    await sleep(2700);
    const during = await evaluate(cdp, `document.getElementById('demo-badge').textContent`);
    const pressed = await evaluate(
      cdp,
      `document.getElementById('play').getAttribute('aria-pressed')`,
    );
    await evaluate(cdp, `document.getElementById('play').click()`);
    await sleep(300);
    const afterPause1 = await evaluate(cdp, `document.getElementById('demo-badge').textContent`);
    await sleep(2700);
    const afterPause2 = await evaluate(cdp, `document.getElementById('demo-badge').textContent`);

    // step next
    await evaluate(cdp, `document.getElementById('step').click()`);
    await sleep(250);
    const stepped = await evaluate(cdp, `document.getElementById('demo-badge').textContent`);

    // copy feedback on the first card — with a real pointer gesture, because
    // clipboard writes require transient user activation
    const box = await evaluate(
      cdp,
      `(() => { const b = document.querySelector('#grid-core .card .btn'); const r = b.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
    );
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
    await sleep(450);
    const copyLabel = await evaluate(
      cdp,
      `document.querySelector('#grid-core .card .btn').textContent`,
    );
    const clip = await evaluate(
      cdp,
      `navigator.clipboard.readText().then((t) => ({ ok: true, len: t.length, head: t.slice(0, 40) })).catch((e) => ({ ok: false, error: String(e) }))`,
    );

    // download the second card's SVG and check the file lands
    await evaluate(
      cdp,
      `document.querySelectorAll('#grid-core .card')[1].querySelectorAll('.btn')[1].click()`,
    );
    await sleep(1200);
    const files = readdirSync(DOWNLOADS);

    // sidebar tile click downloads too
    await evaluate(cdp, `document.querySelectorAll('.tile')[3].click()`);
    await sleep(1200);
    const filesAfterTile = readdirSync(DOWNLOADS);

    // exported markup must parse and stay self-contained
    const exportCheck = await evaluate(
      cdp,
      `(async () => {
        const mod = await import('./cat-icons.js');
        const out = [];
        for (const state of mod.STATES) {
          const svg = mod.buildCatSvg(state, 'ci-' + state.id, { size: 512 });
          const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
          const err = doc.querySelector('parsererror');
          out.push({
            id: state.id,
            parses: !err,
            width: doc.documentElement.getAttribute('width'),
            viewBox: doc.documentElement.getAttribute('viewBox'),
            hasStyle: /<style>/.test(svg),
            hasKeyframes: /@keyframes/.test(svg),
            hasDefs: /<defs>/.test(svg),
            hasXmlns: /xmlns="http:\\/\\/www.w3.org\\/2000\\/svg"/.test(svg),
            externalRefs: /(href|src)=["'](?!http:\\/\\/www\\.w3\\.org)/.test(svg),
          });
        }
        return out;
      })()`,
    );

    result.workflow = {
      before,
      during,
      pressed,
      advanced: before !== during,
      pausedStable: afterPause1 === afterPause2,
      stepped: before !== stepped ? stepped : stepped,
      copyLabel,
      clipboard: clip,
      downloadedFiles: files,
      tileDownloadFiles: filesAfterTile,
    };
    result.exports = exportCheck;
  }

  const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(`${OUT}\\${name}.png`, Buffer.from(shot.data, "base64"));

  console.log(JSON.stringify(result, null, 2));
  ws.close();
} finally {
  chrome.kill();
}
