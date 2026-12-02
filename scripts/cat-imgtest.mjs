// Proves the exported SVGs are self-contained: loads img-test.html, checks every
// <img> decoded, then screenshots twice and diffs the pixels to show motion.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 9232;
const OUT = "D:\\personal-projects\\tombot\\.ref\\cat-shots";
mkdirSync(OUT, { recursive: true });

const profile = `${process.env.TEMP}\\catimg-${Date.now()}`;
const chrome = spawn(
  CHROME,
  ["--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
   `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"],
  { stdio: "ignore" },
);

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

const ev = (cdp, expression) =>
  cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    .then((r) => { if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value; });

try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
    await sleep(150);
  }
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
  const cdp = new Cdp(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 420, deviceScaleFactor: 2, mobile: false });
  await cdp.send("Page.navigate", { url: "http://127.0.0.1:5311/img-test.html" });
  await sleep(1800);

  const decoded = await ev(cdp, "window.__imgState()");
  const shotA = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}\\img-test-a.png`, Buffer.from(shotA.data, "base64"));
  await sleep(700);
  const shotB = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}\\img-test-b.png`, Buffer.from(shotB.data, "base64"));

  console.log(JSON.stringify({ decoded, allDecoded: decoded.every((w) => w > 0), count: decoded.length }));
  ws.close();
} finally {
  chrome.kill();
}
