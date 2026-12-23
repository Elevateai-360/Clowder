const { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, powerMonitor, powerSaveBlocker, safeStorage, shell, Tray } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { assertProfileWritable } = require("./profile-storage.cjs");
// keys out of the startup log (and the crash box): the same helper the host uses
const { redact } = require("./redact.cjs");

const DEV_URL = process.env.ELECTRON_START_URL ?? "http://127.0.0.1:5211";

// Cloud desktop: the same app, headless in Docker. No window on screen, no
// GPU, keys and database from the host's secret settings, and nobody there to
// approve actions (those are declined with a reason).
const WORKER = process.env.CLOWDER_WORKER === "1";
if (WORKER) app.disableHardwareAcceleration();

// QA runs can point the app at a throwaway profile so real data is never touched
if (process.env.TOMBOT_USER_DATA) app.setPath("userData", process.env.TOMBOT_USER_DATA);

// `Clowder --mcp-server`: an outside agent (Claude Code, Claude desktop, Codex) started us as
// its stdio MCP server. Only that runs: no window, no host, no data move, no tray, and
// nothing that could stop the real app from starting. It talks to the running app.
// The entries Settings → Outside agents writes run the same script with ELECTRON_RUN_AS_NODE
// instead, because Electron's main process gets no usable stdin on Windows; this switch is
// for hand-made configs on macOS and Linux.
if (process.argv.includes("--mcp-server")) {
  if (app.dock) app.dock.hide();
  require("./outside-mcp.cjs").run({ dir: app.getPath("userData"), version: app.getVersion(), onEnd: () => app.exit(0) });
  return;
}

// Tombot was renamed Clowder, which moves the data folder (%APPDATA%\Tombot ->
// %APPDATA%\Clowder). On first launch, copy agents, chats, settings and the
// key vault across, including "Local State", which holds the OS-encrypted key
// the vault needs. Caches are skipped, nothing is overwritten, it runs once,
// and a failure never blocks startup.
// QA: TOMBOT_APPDATA stands in for %APPDATA% so the move can be tested safely
if (process.env.TOMBOT_APPDATA && !process.env.TOMBOT_USER_DATA) {
  app.setPath("userData", path.join(process.env.TOMBOT_APPDATA, app.getName()));
}
if (!process.env.TOMBOT_USER_DATA) {
  try {
    const dir = app.getPath("userData");
    const legacy = path.join(process.env.TOMBOT_APPDATA || app.getPath("appData"), "Tombot");
    const marker = path.join(dir, ".migrated-from-tombot");
    if (dir !== legacy && fs.existsSync(legacy) && !fs.existsSync(marker) && !fs.existsSync(path.join(dir, "Local Storage"))) {
      const skip = new Set(["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "Crashpad", "blob_storage", "Shared Dictionary"]);
      fs.mkdirSync(dir, { recursive: true });
      for (const entry of fs.readdirSync(legacy)) {
        if (skip.has(entry) || /^Singleton|^lockfile$|\.log$/i.test(entry)) continue;
        fs.cpSync(path.join(legacy, entry), path.join(dir, entry), { recursive: true, force: false, errorOnExist: false });
      }
      fs.writeFileSync(marker, new Date().toISOString());
    }
  } catch {
    /* the app still starts; the old folder is left untouched */
  }
}
const captureArg = process.argv.find((a) => a.startsWith("--capture="));

/* ------------------------------------------------------------------ logging */

let logFile = null;
try {
  const dir = app.getPath("userData");
  fs.mkdirSync(dir, { recursive: true });
  logFile = path.join(dir, "startup.log");
} catch {
  logFile = path.join(process.env.TEMP ?? ".", "tombot-startup.log");
}

function log(message) {
  const line = `${new Date().toISOString()}  ${redact(message)}\n`;
  try {
    fs.appendFileSync(logFile, line, "utf8");
  } catch {
    /* logging must never take the app down */
  }
  if (!app.isPackaged || WORKER) process.stdout.write(line);
}

function fatal(error) {
  const text = redact(error && error.stack ? error.stack : String(error));
  log(`FATAL ${text}`);
  try {
    dialog.showErrorBox(
      "Clowder could not start",
      `${text}\n\nA log was written to:\n${logFile}`,
    );
  } catch {
    /* no display yet */
  }
  app.exit(1);
}

process.on("uncaughtException", fatal);
process.on("unhandledRejection", (reason) => fatal(reason));

/* ------------------------------------------------------------------ window */

/**
 * Mirrors the shipped app's chrome: macOS keeps native traffic lights inset into
 * a hidden title bar; Windows and Linux hide it and the renderer draws the
 * caption buttons.
 */
function chromeOptions() {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 18, y: 16 },
    };
  }
  return { titleBarStyle: "hidden" };
}

let mainWindow = null;
const meetingCapture = require("./meeting-capture.cjs").installMeetingCapture({ ipcMain, desktopCapturer, powerSaveBlocker, getWindow: () => mainWindow });

/* --------------------------------------------------------- always-on home */
// This computer as the 24/7 home: opens at sign-in (hidden), stays awake while
// plugged in, keeps running in the tray when the window is closed.
const alwaysOnFile = () => path.join(app.getPath("userData"), "always-on.json");
let alwaysOn = false;
let quitting = false;
let tray = null;
let voiceTray = { label: "Voice is off", actions: [] };
let plugBlocker = null;
let reloads = [];

function readAlwaysOn() {
  try {
    return JSON.parse(fs.readFileSync(alwaysOnFile(), "utf8")).on === true;
  } catch {
    return false;
  }
}
const startHidden = () => process.argv.includes("--hidden") && readAlwaysOn();

function syncPlugBlocker() {
  const want = alwaysOn && !powerMonitor.isOnBatteryPower();
  if (want && plugBlocker === null) plugBlocker = powerSaveBlocker.start("prevent-app-suspension");
  if (!want && plugBlocker !== null) {
    powerSaveBlocker.stop(plugBlocker);
    plugBlocker = null;
  }
}

function showWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
  } else createWindow().catch(fatal);
}

function trayIcon() {
  for (const p of [path.join(__dirname, "..", "dist", "icon.png"), path.join(__dirname, "..", "public", "icon.png"), path.join(__dirname, "..", "build", "icon.ico")]) {
    if (!fs.existsSync(p)) continue;
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
  }
  return nativeImage.createEmpty();
}

function applyAlwaysOn(on) {
  alwaysOn = on === true && !WORKER;
  if (app.isPackaged && !WORKER) {
    try {
      app.setLoginItemSettings({ openAtLogin: alwaysOn, args: alwaysOn ? ["--hidden"] : [] });
    } catch (error) {
      log(`always-on: login item failed: ${error}`);
    }
  }
  syncPlugBlocker();
  syncTray();
}

// Voice controls are also available while the window is open with Always On disabled.
// Creating this tray does not change the login item, sleep policy or close behaviour.
function syncTray() {
  const windows = process.platform === "win32";
  if (WORKER || quitting || (!alwaysOn && !(windows && voiceTray.actions.length))) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (!tray) {
    tray = new Tray(trayIcon());
    tray.on("click", showWindow);
  }
  tray.setToolTip(windows ? "Clowder - " + voiceTray.label : "Clowder is running");
  const items = [{ label: "Open Clowder", click: showWindow }, { type: "separator" }];
  if (windows) {
    items.push({ label: voiceTray.label, enabled: false });
    for (const { action, label } of voiceTray.actions) {
      items.push({ label, click: () => hostApi?.voiceAction(action).catch((error) => log("Voice tray: " + error)) });
    }
    items.push({
      label: "Voice settings",
      click: () => {
        showWindow();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("voice-listen:settings");
      },
    }, { type: "separator" });
  }
  items.push({ label: "Quit Clowder", click: () => { quitting = true; app.quit(); } });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

const alwaysOnState = () => ({ on: alwaysOn, loginItem: app.isPackaged, onBattery: powerMonitor.isOnBatteryPower(), awake: plugBlocker !== null });

ipcMain.handle("alwaysOn:get", () => alwaysOnState());
ipcMain.handle("alwaysOn:set", (_event, on) => {
  if (WORKER) return alwaysOnState();
  fs.writeFileSync(alwaysOnFile(), JSON.stringify({ on: on === true }), "utf8");
  applyAlwaysOn(on === true);
  log(`always-on: ${on === true ? "on" : "off"}`);
  return alwaysOnState();
});
app.on("before-quit", () => {
  quitting = true;
});

function errorPage(title, detail) {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:grid;place-items:center;background:#070707;color:#efefef;font:14px/1.6 system-ui,sans-serif">
  <div style="max-width:640px;padding:32px">
    <h1 style="font-size:18px;margin:0 0 8px">${title}</h1>
    <p style="color:#a1a1a1;margin:0 0 16px">The window opened, but the interface could not load.</p>
    <pre style="white-space:pre-wrap;background:#15161b;border:1px solid #252938;border-radius:10px;padding:12px;color:#ffb4b4;font-family:ui-monospace,Consolas,monospace;font-size:12px">${detail}</pre>
    <p style="color:#6e6e6e;margin:16px 0 0">Log: ${logFile}</p>
  </div></body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function createWindow() {
  log("createWindow: begin");

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 760,
    minHeight: 520,
    // shown straight away: a slow or failed load must never look like "nothing happened"
    show: !WORKER && !startHidden(),
    backgroundColor: "#070707",
    // the packaged exe has the icon embedded; from source, point at it directly
    ...(app.isPackaged ? {} : { icon: path.join(__dirname, "..", "build", "icon.ico") }),
    autoHideMenuBar: true,
    ...chromeOptions(),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: !WORKER,
      // a hidden window must keep its timers running: the scheduler lives there
      backgroundThrottling: !WORKER,
      additionalArguments: [`--tombot-platform=${process.platform}`, ...(WORKER ? ["--clowder-worker=1"] : [])],
    },
  });

  mainWindow = win;
  log(`createWindow: created (packaged=${app.isPackaged})`);

  win.once("ready-to-show", () => log("event: ready-to-show"));
  win.on("closed", () => {
    mainWindow = null;
    // the hidden microphone window would keep the app alive (window-all-closed never fires)
    if (hostApi) hostApi.stopVoiceListen();
    log("event: closed");
  });
  // always-on: closing the window keeps Clowder and its agents running in the tray
  win.on("close", (event) => {
    if (meetingCapture.active(win.webContents)) {
      event.preventDefault();
      win.webContents.send("meetings:request-stop");
      return;
    }
    if (alwaysOn && !quitting) {
      event.preventDefault();
      win.hide();
    }
  });

  const notify = () => win.webContents.send("window:maximized", win.isMaximized());
  win.on("maximize", notify);
  win.on("unmaximize", notify);

  win.webContents.on("did-fail-load", (_event, code, description, url) => {
    const detail = `did-fail-load ${code} ${description}\n${url}`;
    log(detail);
    void win.loadURL(errorPage("Content failed to load", detail));
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    log(`render-process-gone ${JSON.stringify(details)}`);
    // reload a crashed window, at most 3 times in 10 minutes
    if (details.reason === "clean-exit" || win.isDestroyed()) return;
    const now = Date.now();
    reloads = reloads.filter((t) => now - t < 600_000);
    if (reloads.length >= 3) return;
    reloads.push(now);
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload();
    }, 1500);
  });
  // always-on: a window frozen for 30 s is restarted (then reloaded above)
  let hung = null;
  win.on("unresponsive", () => {
    log("window unresponsive");
    if (!alwaysOn || hung) return;
    hung = setTimeout(() => {
      hung = null;
      if (!win.isDestroyed()) win.webContents.forcefullyCrashRenderer();
    }, 30_000);
  });
  win.on("responsive", () => {
    if (hung) clearTimeout(hung);
    hung = null;
  });

  win.webContents.on("console-message", (_event, level, message) => {
    log(`renderer console[${level}] ${message}`);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Only the app itself may use the microphone (dictation) or write to the
  // clipboard; pages inside the agent browser panel get nothing.
  const fromApp = (url) => !!url && (url.startsWith(DEV_URL) || url.startsWith("file://"));
  const ALLOWED_PERMISSIONS = new Set(["media", "clipboard-sanitized-write"]);
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(fromApp(details && details.requestingUrl) && (ALLOWED_PERMISSIONS.has(permission) || permission === "display-capture" && meetingCapture.allowed(_wc)));
  });
  win.webContents.session.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    fromApp(requestingOrigin) && (ALLOWED_PERMISSIONS.has(permission) || permission === "display-capture" && meetingCapture.allowed(_wc)),
  );
  meetingCapture.attach(win);
  win.webContents.on("will-navigate", (event, url) => {
    const ok = url.startsWith(DEV_URL) || url.startsWith("file://") || url.startsWith("data:");
    if (!ok) event.preventDefault();
  });

  // load either the bundled UI or the dev server
  if (app.isPackaged || process.env.ELECTRON_LOAD === "dist") {
    const indexHtml = path.join(__dirname, "..", "dist", "index.html");
    log(`loadFile ${indexHtml} exists=${fs.existsSync(indexHtml)}`);
    try {
      await win.loadFile(indexHtml);
      log("loadFile: done");
    } catch (error) {
      const detail = `${error && error.stack ? error.stack : error}`;
      log(`loadFile failed: ${detail}`);
      await win.loadURL(errorPage("Interface missing", detail));
    }
  } else {
    log(`loadURL ${DEV_URL}`);
    for (let attempt = 1; attempt <= 40; attempt++) {
      try {
        await win.loadURL(DEV_URL);
        log(`loadURL: done on attempt ${attempt}`);
        break;
      } catch (error) {
        if (attempt === 40) {
          const detail = `dev server never answered at ${DEV_URL}\n${error}`;
          log(detail);
          await win.loadURL(errorPage("Dev server not running", detail));
        } else {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    }
  }

  if (!captureArg) startUpdates();

  if (captureArg) {
    const target = captureArg.slice("--capture=".length);
    await new Promise((resolve) => setTimeout(resolve, 1400));
    // a QA flag: a bad path is logged, never shown as a "could not start" crash
    try {
      const image = await win.webContents.capturePage();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, image.toPNG());
      log(`captured ${target}`);
    } catch (error) {
      log(`capture failed for "${target}": ${error && error.message ? error.message : error}`);
    }
    app.quit();
  }
}

/* --------------------------------------------------------------------- ipc */

ipcMain.handle("window:minimize", (event) =>
  BrowserWindow.fromWebContents(event.sender)?.minimize(),
);
ipcMain.handle("window:toggle-maximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
ipcMain.handle("window:close", (event) =>
  BrowserWindow.fromWebContents(event.sender)?.close(),
);
ipcMain.handle("window:is-maximized", (event) =>
  BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
);

/* ------------------------------------------------------------------ vault */

// API keys are encrypted with the OS keychain (DPAPI / Keychain / libsecret)
// and never sent back to the renderer. Requests from the page carry a
// `vault:<id>` placeholder that is swapped for the key here, on the way out.

const VAULT_ID = /^[A-Za-z0-9_-]{1,80}$/;

function vaultPath() {
  return path.join(app.getPath("userData"), "vault.json");
}

function readVault() {
  try {
    return JSON.parse(fs.readFileSync(vaultPath(), "utf8"));
  } catch {
    return {};
  }
}

function writeVault(vault) {
  fs.writeFileSync(vaultPath(), JSON.stringify(vault), { encoding: "utf8", mode: 0o600 });
}

function canEncrypt() {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function secret(id) {
  const entry = readVault()[id];
  if (!entry) return "";
  try {
    const raw = Buffer.from(entry.data, "base64");
    return entry.enc ? safeStorage.decryptString(raw) : raw.toString("utf8");
  } catch (error) {
    log(`vault: could not read ${id}: ${error}`);
    return "";
  }
}

// Each secret is bound to the one origin it was entered for (the provider's
// or MCP server's address). It is only ever substituted into requests to that
// origin, so a compromised page can't point a key at a server of its choosing.
function originOf(raw) {
  try {
    const url = new URL(String(raw));
    const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
    return url.protocol === "https:" || local ? url.origin : null;
  } catch {
    return null;
  }
}

ipcMain.handle("vault:set", (_event, id, key, forUrl) => {
  if (WORKER) throw new Error("On a cloud desktop, keys are set on the host (CLOWDER_KEY_… settings).");
  if (!VAULT_ID.test(String(id)) || typeof key !== "string") throw new Error("invalid vault entry");
  const origin = originOf(forUrl);
  if (!origin) throw new Error("A key must be tied to an https:// address (or http://localhost).");
  const vault = readVault();
  const enc = canEncrypt();
  vault[id] = {
    enc,
    data: enc ? safeStorage.encryptString(key).toString("base64") : Buffer.from(key, "utf8").toString("base64"),
    origin,
  };
  writeVault(vault);
  return { encrypted: enc };
});

/** The secret for `id`, but only for a request to the origin it is bound to. */
function secretFor(id, requestUrl) {
  if (WORKER) {
    // keys come from the environment, each bound to its provider's https address
    const entry = hostApi && hostApi.workerKey(id);
    if (!entry) return "";
    const target = originOf(requestUrl);
    if (target !== entry.origin) {
      log(`vault: refused ${id} for ${target || "invalid url"} (bound to ${entry.origin})`);
      hostApi.audit(`Refused to send key ${id} to ${target || "an invalid address"}; it is bound to ${entry.origin}`);
      return "";
    }
    return entry.key;
  }
  const vault = readVault();
  const entry = vault[id];
  if (!entry) return "";
  let origin = entry.origin;
  if (!origin && hostApi) {
    // keys saved before 0.4 carry no origin: bind once, from the address the
    // saved connection already had
    origin = originOf(hostApi.legacyAddress(id));
    if (origin) {
      vault[id] = { ...entry, origin };
      writeVault(vault);
      hostApi.audit(`Key ${id} bound to ${origin} (saved before origin binding)`);
    }
  }
  const target = originOf(requestUrl);
  if (!origin || target !== origin) {
    log(`vault: refused ${id} for ${target || "invalid url"} (bound to ${origin || "nothing"})`);
    if (hostApi) hostApi.audit(`Refused to send key ${id} to ${target || "an invalid address"}; it is bound to ${origin || "no address"}`);
    return "";
  }
  return secret(id);
}

ipcMain.handle("vault:remove", (_event, id) => {
  const vault = readVault();
  delete vault[id];
  writeVault(vault);
});

// Cloud desktop setup files (Dockerfile, host configs, a settings template with
// placeholders only) go into a new folder the user picks; never over existing files.
const KIT_FILES = new Set(["Dockerfile", ".dockerignore", ".env.example", "fly.toml", "docker-compose.yml", "railway.json", "README.md"]);
ipcMain.handle("cloud:save-kit", async (event, files) => {
  const entries = Object.entries(files && typeof files === "object" ? files : {}).filter(
    ([name, content]) => KIT_FILES.has(name) && typeof content === "string" && content.length < 100_000,
  );
  if (!entries.length) throw new Error("Nothing to save.");
  const win = BrowserWindow.fromWebContents(event.sender);
  const pick = await dialog.showOpenDialog(win, { title: "Where should the cloud desktop setup files go?", properties: ["openDirectory", "createDirectory"] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  let dir = path.join(pick.filePaths[0], "clowder-cloud");
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(pick.filePaths[0], `clowder-cloud-${i}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of entries) fs.writeFileSync(path.join(dir, name), content, { encoding: "utf8", flag: "wx" });
  log(`cloud: setup files saved to ${dir}`);
  void shell.openPath(dir);
  return dir;
});

ipcMain.handle("vault:list", () => (WORKER ? [] : Object.keys(readVault())));

ipcMain.handle("vault:status", () => ({ encrypted: canEncrypt(), path: vaultPath() }));

/* -------------------------------------------------------------------- net */

// Provider requests are made here rather than in the page: no CORS limits for
// local or custom endpoints, and the key substitution above stays in-process.

const inflight = new Map();
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function allowedUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
  } catch {
    return false;
  }
}

ipcMain.handle("net:start", async (event, id, req) => {
  if (!req || !allowedUrl(req.url)) {
    throw new Error("Only https:// endpoints (or http://localhost) are allowed.");
  }
  const headers = {};
  let carriesSecret = false;
  for (const [key, value] of Object.entries(req.headers ?? {})) {
    const lower = key.toLowerCase();
    if (lower === "host" || lower === "content-length" || lower === "connection") continue;
    if (String(value).includes("vault:")) carriesSecret = true;
    // the crew's credits key lives only in the host; a page request leaves the placeholder, so it fails clearly
    headers[key] = String(value).replace(/vault:([A-Za-z0-9_-]+)/g, (m, vid) => (vid === "credits" ? m : secretFor(vid, req.url)));
  }

  const controller = new AbortController();
  inflight.set(id, controller);
  let res;
  try {
    res = await fetch(req.url, {
      method: req.method,
      headers,
      body: req.body,
      signal: controller.signal,
      // a redirect would carry custom key headers (x-api-key) to another origin
      redirect: carriesSecret ? "error" : "follow",
    });
  } catch (error) {
    inflight.delete(id);
    const cause = error && error.cause && error.cause.message;
    throw new Error(cause || (error && error.message) || String(error));
  }

  const sender = event.sender;
  void (async () => {
    try {
      if (res.body) {
        for await (const chunk of res.body) {
          if (sender.isDestroyed()) {
            controller.abort();
            break;
          }
          sender.send("net:chunk", id, chunk);
        }
      }
      if (!sender.isDestroyed()) sender.send("net:end", id);
    } catch (error) {
      if (!sender.isDestroyed()) {
        sender.send("net:error", id, controller.signal.aborted ? "aborted" : String((error && error.message) || error));
      }
    } finally {
      inflight.delete(id);
    }
  })();

  return { status: res.status, statusText: res.statusText, headers: Object.fromEntries(res.headers) };
});

ipcMain.handle("net:abort", (_event, id) => {
  inflight.get(id)?.abort();
  inflight.delete(id);
});

/* ------------------------------------------------------------------ files */

// The agents' working folder. Only a folder the user picked in the native
// dialog is ever used as the root, and every path is checked to stay inside it.

function workspacePath() {
  return path.join(app.getPath("userData"), "workspace.json");
}

// workspace.json: { root, bots: { <botId>: folder } } — every folder in it was
// picked by the user in a native dialog; the page can't name a folder itself
function readWorkspace() {
  try {
    const saved = JSON.parse(fs.readFileSync(workspacePath(), "utf8"));
    return { root: saved.root || null, bots: saved.bots && typeof saved.bots === "object" ? saved.bots : {} };
  } catch {
    return { root: null, bots: {} };
  }
}

function writeWorkspace(ws) {
  fs.writeFileSync(workspacePath(), JSON.stringify(ws), "utf8");
}

const validBot = (botId) => typeof botId === "string" && /^[\w-]{1,80}$/.test(botId);

/** The agent's own folder if it has one, else the shared working folder. */
function workspaceRoot(botId) {
  const ws = readWorkspace();
  const chosen = (validBot(botId) && ws.bots[botId]) || ws.root;
  try {
    return chosen && fs.existsSync(chosen) ? fs.realpathSync(chosen) : null;
  } catch {
    return null;
  }
}

function insideRoot(rel, { forWrite = false, botId } = {}) {
  const root = workspaceRoot(botId);
  if (!root) throw new Error("No working folder is set. Choose one in the Files tab.");
  const target = path.resolve(root, String(rel ?? "."));
  const check = (p) => {
    const relative = path.relative(root, p);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("That path is outside the working folder.");
    }
  };
  check(target);
  if (fs.existsSync(target)) check(fs.realpathSync(target));
  else if (forWrite) {
    const parent = path.dirname(target);
    fs.mkdirSync(parent, { recursive: true });
    check(fs.realpathSync(parent));
  }
  return { root, target };
}

ipcMain.handle("dialog:pick-folder", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
  const picked = result.canceled ? null : result.filePaths[0] ?? null;
  if (picked) writeWorkspace({ ...readWorkspace(), root: picked });
  return picked;
});

// a folder for one agent only; its file tools and CLI runs start there
ipcMain.handle("dialog:pick-folder-for", async (event, botId) => {
  if (!validBot(botId)) throw new Error("bad agent id");
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, { title: "Working folder for this agent", properties: ["openDirectory", "createDirectory"] });
  const picked = result.canceled ? null : result.filePaths[0] ?? null;
  if (picked) {
    const ws = readWorkspace();
    writeWorkspace({ ...ws, bots: { ...ws.bots, [botId]: picked } });
  }
  return picked;
});
ipcMain.handle("folder:clear-for", (_event, botId) => {
  if (!validBot(botId)) return;
  const ws = readWorkspace();
  delete ws.bots[botId];
  writeWorkspace(ws);
});

ipcMain.handle("fs:root", (_event, botId) => workspaceRoot(botId));

function listFiles(rel, botId) {
  const { root, target } = insideRoot(rel, { botId });
  return fs
    .readdirSync(target, { withFileTypes: true })
    .filter((e) => !e.name.startsWith("."))
    .slice(0, 300)
    .map((e) => {
      const full = path.join(target, e.name);
      let size = 0;
      try {
        size = e.isFile() ? fs.statSync(full).size : 0;
      } catch {
        /* unreadable entry */
      }
      return { path: path.relative(root, full).split(path.sep).join("/"), dir: e.isDirectory(), size };
    });
}

function readFile(rel, botId) {
  const { target } = insideRoot(rel, { botId });
  const stat = fs.statSync(target);
  if (stat.isDirectory()) throw new Error("That's a folder — list it instead.");
  // canvases can hold pasted images; their tools summarise instead of returning the text
  const limit = CANVAS_FILE.test(target) ? CANVAS_MAX : 512 * 1024;
  if (stat.size > limit) throw new Error(`File is larger than ${limit / 1024 / 1024 >= 1 ? `${limit / 1024 / 1024} MB` : "512 KB"}.`);
  const buf = fs.readFileSync(target);
  if (buf.includes(0)) throw new Error("That looks like a binary file.");
  return buf.toString("utf8");
}

const CANVAS_FILE = /\.excalidraw$/i;
const CANVAS_MAX = 10 * 1024 * 1024;

/** The canvas window saving the user's own edits: .excalidraw files only, and only real Excalidraw scenes. */
function writeCanvas(rel, content, botId) {
  if (typeof rel !== "string" || !CANVAS_FILE.test(rel)) throw new Error("Only .excalidraw files can be saved from the canvas.");
  if (typeof content !== "string") throw new Error("content must be text");
  if (content.length > CANVAS_MAX) throw new Error("The canvas is larger than 10 MB.");
  let scene;
  try {
    scene = JSON.parse(content);
  } catch {
    throw new Error("That isn't a valid canvas.");
  }
  if (!scene || scene.type !== "excalidraw" || !Array.isArray(scene.elements)) throw new Error("That isn't an Excalidraw canvas.");
  const { root, target } = insideRoot(rel, { forWrite: true, botId });
  fs.writeFileSync(target, content, "utf8");
  log(`fs:write-canvas ${path.relative(root, target)} (${content.length} chars)`);
  return { path: path.relative(root, target).split(path.sep).join("/"), bytes: Buffer.byteLength(content) };
}

function writeFile(rel, content, botId) {
  if (typeof content !== "string") throw new Error("content must be text");
  const max = CANVAS_FILE.test(String(rel)) ? CANVAS_MAX : 2 * 1024 * 1024;
  if (content.length > max) throw new Error(`Content is larger than ${max / 1024 / 1024} MB.`);
  const { root, target } = insideRoot(rel, { forWrite: true, botId });
  fs.writeFileSync(target, content, "utf8");
  log(`fs:write ${path.relative(root, target)} (${content.length} chars)`);
  return { path: path.relative(root, target).split(path.sep).join("/"), bytes: Buffer.byteLength(content) };
}

// The page may list and read the working folder (the Files tab). Writing is
// only possible through the agent host below, behind the permission engine,
// with one exception: the user's own edits in the canvas window, and only to
// an .excalidraw file inside the working folder.
ipcMain.handle("fs:list", (_event, rel, botId) => listFiles(rel, botId));
ipcMain.handle("fs:read", (_event, rel, botId) => readFile(rel, botId));
ipcMain.handle("fs:write-canvas", (_event, rel, content, botId) => writeCanvas(rel, content, botId));

ipcMain.handle("shell:open-path", (_event, target) => {
  if (typeof target === "string" && target) return shell.openPath(target).then(() => undefined);
});

/* ------------------------------------------------------------------- host */

// The agent host, permission engine, audit log and database sync are built
// from src/host into host.cjs (scripts/build-host.mjs). Started once the app
// is ready: decrypting the database secret needs the OS keychain.
let hostApi = null;

function startHost() {
try {
  hostApi = require("./host.cjs").registerHost({
    ipcMain,
    app,
    setVoiceTray: (controls) => {
      if (process.platform !== "win32" || JSON.stringify(controls) === JSON.stringify(voiceTray)) return;
      voiceTray = controls;
      syncTray();
    },
    BrowserWindow,
    secretFor,
    hasSecret: (id) => (WORKER ? !!(hostApi && hostApi.workerKey(id)) : !!readVault()[id]),
    worker: WORKER,
    setSecret: (id, value, forUrl) => {
      if (WORKER) throw new Error("On a cloud desktop, keys are set on the host (CLOWDER_KEY_… settings).");
      const origin = originOf(forUrl);
      if (!VAULT_ID.test(String(id)) || typeof value !== "string" || !origin) throw new Error("invalid vault entry");
      const vault = readVault();
      const enc = canEncrypt();
      vault[id] = {
        enc,
        data: enc ? safeStorage.encryptString(value).toString("base64") : Buffer.from(value, "utf8").toString("base64"),
        origin,
      };
      writeVault(vault);
    },
    removeSecret: (id) => {
      const vault = readVault();
      delete vault[id];
      writeVault(vault);
    },
    openExternal: (url) => {
      if (!/^https:\/\//.test(String(url))) {
        log("openExternal: refused a non-https address");
        throw new Error("Only https sign-in links can be opened.");
      }
      return shell.openExternal(String(url)).then(
        () => log("openExternal: handed to the browser"),
        () => { log("openExternal failed"); throw new Error("Couldn't open the sign-in page in your browser."); },
      );
    },
    copyText: (text) => clipboard.writeText(text),
    openPath: (target) => {
      void shell.openPath(String(target));
    },
    encrypt: (text) => {
      const enc = canEncrypt();
      return {
        enc,
        data: enc ? safeStorage.encryptString(text).toString("base64") : Buffer.from(text, "utf8").toString("base64"),
      };
    },
    decrypt: (entry) => {
      const raw = Buffer.from(String(entry && entry.data), "base64");
      return entry && entry.enc ? safeStorage.decryptString(raw) : raw.toString("utf8");
    },
    files: { list: listFiles, read: readFile, write: writeFile, root: workspaceRoot },
    log,
    requestUpdate: () => void updateOnRequest(),
  });
  log("host: registered");
} catch (error) {
  log(`host: failed to start: ${(error && error.stack) || error}`);
}
}

/* ---------------------------------------------------------------- updates */

// Installed copies (NSIS) update in place with electron-updater: check ->
// ask the user -> download in the background -> restart into the new version.
// The portable exe updates itself too: it downloads the new portable build
// next to itself, checks its size and SHA-256 against GitHub's published
// digest, moves the running file aside (Windows allows renaming a running
// exe), puts the new one in its place and relaunches. The user never visits
// a download page. Releases live on GitHub (see the "publish" block in
// package.json); TOMBOT_UPDATE_URL points a QA build at a local feed instead.

const UPDATE_REPO = { owner: "Barry-Anil", repo: "tombot" };
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR;
// macOS only lets an app signed with an Apple Developer ID replace itself. The Mac
// build marks itself "macSigned" when it was signed and notarized; an unsigned one
// offers each update as a download the user opens instead
const isMacManual = process.platform === "darwin" && !macSigned();
function macSigned() {
  try {
    return require("../package.json").macSigned === true;
  } catch {
    return false;
  }
}
// the portable exe the user double-clicked (not the unpacked copy in Temp)
const portableExe = process.env.PORTABLE_EXECUTABLE_FILE || "";
let portableAsset = null; // { url, size, digest, name } of the newer portable build
let portableDownload = ""; // the verified new exe, waiting to be swapped in

// a previous self-update leaves the old exe as "<name>.old"; it can go now
if (portableExe) {
  for (const leftover of [`${portableExe}.old`, `${portableExe}.download`]) {
    try {
      if (fs.existsSync(leftover)) fs.rmSync(leftover, { force: true });
    } catch {
      /* still locked by the old launcher; the next start removes it */
    }
  }
}

let updater = null;
let updateTimer = null;
let updateState = { phase: "idle", current: app.getVersion(), portable: isPortable, manual: isMacManual, enabled: false };

function setUpdate(patch) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("updates:status", updateState);
}

function notesToText(notes) {
  // GitHub hands release notes over as HTML; the page renders text, never markup
  const raw = Array.isArray(notes) ? notes.map((n) => n.note).join("\n\n") : String(notes ?? "");
  return raw
    .replace(/<\/(p|li|h\d)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function newer(a, b) {
  const pa = String(a).replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

async function checkPortable() {
  setUpdate({ phase: "checking", error: undefined });
  try {
    // QA: TOMBOT_PORTABLE_FEED serves a GitHub-shaped release from a local server
    const feed = process.env.TOMBOT_PORTABLE_FEED || `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`;
    const res = await fetch(feed, {
      headers: { accept: "application/vnd.github+json", "user-agent": "Clowder-updater" },
    });
    if (res.status === 404) return setUpdate({ phase: "none", checkedAt: Date.now() });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const release = await res.json();
    if (newer(release.tag_name, app.getVersion())) {
      const version = String(release.tag_name).replace(/^v/, "");
      // the portable build of the same release, e.g. Clowder-0.5.0-x64.exe
      const asset = (release.assets || []).find((a) => a.name === `Clowder-${version}-${process.arch}.exe`);
      // on a Mac: this Mac's disk image (Apple Silicon or Intel), or the release page
      const dmg = isMacManual ? (release.assets || []).find((a) => a.name === `Clowder-${version}-${process.arch}.dmg`) : null;
      portableAsset = asset
        ? { url: asset.browser_download_url, size: asset.size, digest: asset.digest || "", name: asset.name }
        : null;
      setUpdate({
        phase: updateState.phase === "ready" && updateState.version === version ? "ready" : "available",
        version,
        notes: notesToText(release.body),
        date: release.published_at,
        downloadUrl: dmg ? dmg.browser_download_url : release.html_url,
        checkedAt: Date.now(),
      });
    } else setUpdate({ phase: "none", checkedAt: Date.now() });
  } catch (error) {
    setUpdate({ phase: "error", error: String((error && error.message) || error), checkedAt: Date.now() });
  }
}

/** Download the newer portable exe next to this one and verify it. */
async function downloadPortable() {
  if (!portableAsset || !portableExe) throw new Error("This release has no portable build to update to.");
  const { url, size, digest } = portableAsset;
  const qaFeed = process.env.TOMBOT_PORTABLE_FEED;
  const fromGitHub = /^https:\/\/github\.com\//.test(url);
  const fromQaFeed = !!qaFeed && /^http:\/\/127\.0\.0\.1(:\d+)?\//.test(qaFeed) && new URL(url).origin === new URL(qaFeed).origin;
  if (!fromGitHub && !fromQaFeed) throw new Error("Unexpected download address.");
  const target = `${portableExe}.download`;
  setUpdate({ phase: "downloading", percent: 0, transferred: 0, total: size });
  const res = await fetch(url, { headers: { "user-agent": "Clowder-updater" } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
  const hash = require("node:crypto").createHash("sha256");
  const out = fs.createWriteStream(target);
  let got = 0;
  let last = 0;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      if (Date.now() - last > 250) {
        last = Date.now();
        setUpdate({ phase: "downloading", percent: size ? (got / size) * 100 : 0, transferred: got, total: size });
      }
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (error) {
    out.destroy();
    fs.rmSync(target, { force: true });
    throw error;
  }
  // never swap in a file that isn't exactly what the release published
  const sha = hash.digest("hex");
  const expected = /^sha256:([0-9a-f]{64})$/i.exec(digest || "");
  if ((size && got !== size) || (expected && expected[1].toLowerCase() !== sha)) {
    fs.rmSync(target, { force: true });
    throw new Error("The download didn't match the published release; nothing was changed.");
  }
  log(`updates: portable ${portableAsset.name} downloaded (${got} bytes, sha256 ${expected ? "verified" : "not published"})`);
  portableDownload = target;
  setUpdate({ phase: "ready", percent: 100 });
}

/**
 * Swap the verified exe in for this one. The portable launcher keeps its own
 * file locked while the app runs, so a small detached helper waits for this
 * process to exit, moves the new file over the old one (retrying for up to a
 * minute), and then starts it unless we're only quitting.
 */
function installPortable(relaunch = true) {
  if (!portableDownload || !fs.existsSync(portableDownload)) return;
  const q = (v) => `"${v}"`;
  // start the new copy the way this one was started (keeps switches like --no-sandbox)
  const switches = process.argv.slice(1).filter((a) => /^--[\w-]+(=[\w.:/-]*)?$/.test(a) && !a.startsWith("--type="));
  const launch = relaunch ? `(start "" ${[q(portableExe), ...switches].join(" ")} & exit)` : "exit";
  const script =
    `for /L %i in (1,1,60) do ( ` +
    `move /Y ${q(portableDownload)} ${q(portableExe)} >nul 2>&1 && ${launch} || ping -n 2 127.0.0.1 >nul )`;
  try {
    const { spawn } = require("node:child_process");
    spawn("cmd.exe", ["/d", "/s", "/c", q(script)], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: path.dirname(portableExe),
    }).unref();
  } catch (error) {
    log(`updates: portable swap helper failed: ${error}`);
    setUpdate({ phase: "error", error: "Couldn't start the update. Move Clowder to a folder you can write to, or install it with the Setup file." });
    return;
  }
  log(`updates: portable swap scheduled for ${portableExe} (${relaunch ? "relaunch" : "on quit"})`);
  portableDownload = "";
  if (relaunch) setImmediate(() => app.quit());
}

function startUpdates() {
  if (updateTimer) return;
  const override = process.env.TOMBOT_UPDATE_URL;
  if (!app.isPackaged && !override) {
    setUpdate({ phase: "idle", enabled: false, reason: "Updates are checked in the installed app, not in development." });
    return;
  }
  if (isPortable || isMacManual) {
    setUpdate({ enabled: true });
    setTimeout(() => void checkPortable(), 8000);
    updateTimer = setInterval(() => void checkPortable(), CHECK_EVERY_MS);
    return;
  }
  try {
    ({ autoUpdater: updater } = require("electron-updater"));
  } catch (error) {
    log(`updates: electron-updater unavailable: ${error}`);
    setUpdate({ phase: "error", enabled: false, error: "The updater component is missing from this build." });
    return;
  }
  updater.autoDownload = false; // the user decides, from the modal
  updater.autoInstallOnAppQuit = true; // a downloaded update installs on the next quit
  updater.allowPrerelease = false;
  updater.logger = { info: (m) => log(`updates: ${m}`), warn: (m) => log(`updates: WARN ${m}`), error: (m) => log(`updates: ERROR ${m}`), debug: () => {} };
  if (override) {
    updater.forceDevUpdateConfig = !app.isPackaged;
    updater.setFeedURL({ provider: "generic", url: override });
    log(`updates: using override feed ${override}`);
  }

  updater.on("checking-for-update", () => setUpdate({ phase: "checking", error: undefined }));
  updater.on("update-not-available", () => setUpdate({ phase: "none", checkedAt: Date.now() }));
  updater.on("update-available", (info) =>
    setUpdate({ phase: "available", version: info.version, notes: notesToText(info.releaseNotes), date: info.releaseDate, checkedAt: Date.now() }),
  );
  updater.on("download-progress", (p) =>
    setUpdate({ phase: "downloading", percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond }),
  );
  updater.on("update-downloaded", (info) => setUpdate({ phase: "ready", version: info.version, percent: 100 }));
  updater.on("error", (error) => {
    const message = String((error && error.message) || error).split("\n")[0];
    // a missing release feed before the first publish is not worth alarming anyone
    const quiet = /404|latest\.yml|HttpError: 404|Cannot find channel/i.test(message);
    setUpdate({ phase: quiet ? "none" : "error", error: quiet ? undefined : message, checkedAt: Date.now() });
  });

  setUpdate({ enabled: true });
  const check = () => updater.checkForUpdates().catch(() => undefined);
  setTimeout(check, 8000);
  updateTimer = setInterval(check, CHECK_EVERY_MS);
}

// like the installer's "install on quit": a downloaded portable update is
// swapped in when the app closes, so the next start is the new version
app.on("will-quit", () => {
  if (isPortable && portableDownload) installPortable(false);
});

// "keep this computer awake for scheduled automations": the page asks while
// an automation is on and the setting is set; released when it is not
let awakeBlocker = null;
// how long nobody has touched the keyboard or mouse (background work vs. someone at the PC)
ipcMain.handle("power:idle-seconds", () => powerMonitor.getSystemIdleTime());

ipcMain.handle("power:keep-awake", (_event, on) => {
  if (on === true && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
  if (on !== true && awakeBlocker !== null) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = null;
  }
  return awakeBlocker !== null;
});

// another computer pressed "Update all": check, and download a new version (it installs on the next quit)
async function updateOnRequest() {
  if (!updateState.enabled || WORKER) return;
  log("updates: update requested by another computer");
  if (isPortable || isMacManual) {
    await checkPortable();
    return;
  }
  if (!updater) return;
  await updater.checkForUpdates().catch(() => undefined);
  if (updateState.phase === "available") {
    setUpdate({ phase: "downloading", percent: 0 });
    updater.downloadUpdate().catch((error) => setUpdate({ phase: "error", error: String((error && error.message) || error) }));
  }
}

ipcMain.handle("updates:state", () => updateState);
ipcMain.handle("updates:check", async () => {
  if (!updateState.enabled) return updateState;
  if (isPortable || isMacManual) await checkPortable();
  else if (updater) await updater.checkForUpdates().catch(() => undefined);
  return updateState;
});
ipcMain.handle("updates:download", async () => {
  if (isMacManual) {
    // the browser downloads the new disk image; the user drags Clowder to Applications
    if (updateState.phase === "available" && /^https:\/\/github\.com\//.test(String(updateState.downloadUrl))) void shell.openExternal(updateState.downloadUrl);
    return updateState;
  }
  if (isPortable) {
    if (updateState.phase !== "available") return updateState;
    downloadPortable().catch((error) => {
      log(`updates: portable download failed: ${error}`);
      setUpdate({ phase: "error", error: String((error && error.message) || error) });
    });
    return updateState;
  }
  if (!updater || updateState.phase !== "available") return updateState;
  setUpdate({ phase: "downloading", percent: 0 });
  updater.downloadUpdate().catch((error) => setUpdate({ phase: "error", error: String((error && error.message) || error) }));
  return updateState;
});
ipcMain.handle("updates:install", () => {
  if (isPortable && updateState.phase === "ready") {
    installPortable();
    return;
  }
  if (updater && updateState.phase === "ready") {
    log("updates: restarting to install");
    // silent: no installer wizard mid-update; forceRunAfter: reopen Clowder when done
    setImmediate(() => updater.quitAndInstall(true, true));
  }
});

/* ------------------------------------------------------------------ lifecycle */

log(
  `start: app=${app.getName()} version=${app.getVersion()} electron=${process.versions.electron} ` +
    `platform=${process.platform} arch=${process.arch} packaged=${app.isPackaged} ` +
    `resources=${process.resourcesPath}`,
);

// No single-instance lock on purpose: a stale lock left by a crashed run made
// every later launch exit silently, which reads as "nothing happens".
app.whenReady().then(() => {
  assertProfileWritable(app.getPath("userData"));
  log("app ready");
  app.setAppUserModelId("com.tombot.app");
  startHost();
  createWindow().catch(fatal);
  if (!WORKER) {
    applyAlwaysOn(readAlwaysOn());
    powerMonitor.on("on-ac", syncPlugBlocker);
    powerMonitor.on("on-battery", syncPlugBlocker);
  }
  app.on("activate", () => {
    // the hidden microphone window doesn't count as an open window
    if (!mainWindow || mainWindow.isDestroyed()) createWindow().catch(fatal);
    if (hostApi) hostApi.resumeVoiceListen();
  });
}).catch(fatal);

app.on("window-all-closed", () => {
  log("window-all-closed");
  if (process.platform !== "darwin" && !alwaysOn) app.quit();
});
