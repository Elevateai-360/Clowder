/**
 * The private desktop: a Linux desktop on this PC that agents use instead of
 * the user's own screen. It is its own WSL distro with no Windows drives, no
 * way to start Windows programs and no admin rights for the agent's user. A
 * virtual screen (Xvfb) runs an Xfce session; agents see it through
 * screenshots and drive it with xdotool, just like an Orgo cloud computer.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Screenshot } from "./orgo";

/** The id agents and the page use for it, next to Orgo computer ids. */
export const PRIVATE_ID = "private-desktop";
const DISTRO = "ClowderDesktop";
const USER = "clowder";
const WIDTH = 1280;
const HEIGHT = 720;
/** an unusual X display number, so it never meets a Linux desktop of the user's own (WSL distros share some sockets) */
const SCREEN = 57;

export type PrivatePhase = "unsupported" | "no-wsl" | "absent" | "installing" | "stopped" | "starting" | "running";
export interface PrivateStatus {
  phase: PrivatePhase;
  /** what setup is doing now */
  step?: string;
  /** the last lines of setup output, for when it fails */
  log?: string[];
  error?: string;
  /** disk used by the desktop, in bytes, when known */
  size?: number;
}

interface Deps {
  dir: string;
  log: (msg: string) => void;
}
let deps: Deps | null = null;
let installing: { step: string; lines: string[] } | null = null;
let lastError: string | undefined;
let desktop: ChildProcess | null = null;
let starting: Promise<void> | null = null;
let ready = false;

const home = () => path.join(deps!.dir, "private-desktop");
const marker = () => path.join(deps!.dir, "private-desktop.json");

export function initPrivateDesktop(d: Deps): void {
  deps = d;
}

/* ----------------------------------------------------------- wsl.exe */

interface Run {
  code: number;
  out: Buffer;
  err: string;
}

/** Run wsl.exe; resolves with whatever it printed, whatever the exit code. */
function wsl(args: string[], opts: { input?: string; timeoutMs?: number; onLine?: (line: string) => void } = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn("wsl.exe", args, { windowsHide: true, env: { ...process.env, WSL_UTF8: "1" } });
    } catch (e) {
      reject(e);
      return;
    }
    const out: Buffer[] = [];
    let err = "";
    let partial = "";
    const line = (chunk: Buffer) => {
      if (!opts.onLine) return;
      partial += text(chunk);
      const parts = partial.split(/\r?\n|\r/);
      partial = parts.pop() ?? "";
      for (const p of parts) if (p.trim()) opts.onLine(p.trim());
    };
    child.stdout!.on("data", (c: Buffer) => {
      out.push(c);
      line(c);
    });
    child.stderr!.on("data", (c: Buffer) => {
      err += text(c);
      line(c);
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          child.kill();
          reject(new Error("The private desktop took too long to answer."));
        }, opts.timeoutMs)
      : null;
    child.on("error", (e) => {
      if (timer) clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, out: Buffer.concat(out), err });
    });
    child.stdin!.on("error", () => undefined);
    if (opts.input !== undefined) child.stdin!.end(opts.input);
    else child.stdin!.end();
  });
}

const text = (b: Buffer) => b.toString("utf8").replace(/\0/g, "");

async function wslPresent(): Promise<boolean> {
  try {
    return (await wsl(["--status"], { timeoutMs: 20_000 })).code === 0;
  } catch {
    return false;
  }
}

async function distroExists(): Promise<boolean> {
  try {
    const r = await wsl(["--list", "--quiet"], { timeoutMs: 20_000 });
    return text(r.out).split(/\r?\n/).some((l) => l.trim() === DISTRO);
  } catch {
    return false;
  }
}

function markedReady(): boolean {
  try {
    return JSON.parse(fs.readFileSync(marker(), "utf8")).ready === true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ status */

export async function privateStatus(): Promise<PrivateStatus> {
  if (process.platform !== "win32") return { phase: "unsupported" };
  if (installing) return { phase: "installing", step: installing.step, log: installing.lines.slice(-6) };
  if (starting) return { phase: "starting" };
  if (desktop && ready) return { phase: "running", size: diskSize() };
  if (!(await wslPresent())) return { phase: "no-wsl", error: lastError };
  if (markedReady() && (await distroExists())) return { phase: "stopped", error: lastError, size: diskSize() };
  return { phase: "absent", error: lastError };
}

function diskSize(): number | undefined {
  try {
    return fs.readdirSync(home()).reduce((n, f) => n + fs.statSync(path.join(home(), f)).size, 0);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------- setup */

/** Turn on WSL itself (once per PC): needs an admin yes and usually a restart. */
export async function installWsl(): Promise<void> {
  if (process.platform !== "win32") throw new Error("The private desktop needs Windows.");
  await new Promise<void>((resolve, reject) => {
    const ps = spawn(
      "powershell.exe",
      ["-NoProfile", "-Command", "Start-Process -FilePath wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait"],
      { windowsHide: true },
    );
    ps.on("error", reject);
    ps.on("close", (code) => (code === 0 ? resolve() : reject(new Error("WSL wasn't turned on. Windows asks for admin approval; it may have been declined."))));
  });
}

const SETUP = String.raw`set -e
export DEBIAN_FRONTEND=noninteractive
echo "step: Making the agents' user"
id -u ${USER} >/dev/null 2>&1 || useradd -m -s /bin/bash ${USER}
rm -f /etc/sudoers.d/${USER}
cat > /etc/wsl.conf <<'EOF'
# Clowder's private desktop: kept apart from Windows (no drives, no Windows programs)
[automount]
enabled = false
mountFsTab = false
[interop]
enabled = false
appendWindowsPath = false
[user]
default = ${USER}
[boot]
systemd = false
EOF
echo "step: Installing the desktop (a few minutes)"
apt-get update -q
apt-get install -y -q --no-install-recommends xvfb xfce4 xfce4-terminal dbus-x11 xdotool imagemagick fonts-dejavu-core ca-certificates curl epiphany-browser mousepad
cat > /usr/local/bin/clowder-desktop <<'EOF'
#!/bin/bash
# Runs the private desktop until the distro stops: a virtual screen and an Xfce session.
set -u
if mountpoint -q /tmp/.X11-unix 2>/dev/null; then umount /tmp/.X11-unix 2>/dev/null || umount -l /tmp/.X11-unix; fi
[ -L /tmp/.X11-unix ] && rm -f /tmp/.X11-unix
mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix
rm -f /tmp/.X${SCREEN}-lock /tmp/.X11-unix/X${SCREEN}
runuser -u ${USER} -- env -u WAYLAND_DISPLAY DISPLAY=:${SCREEN} Xvfb :${SCREEN} -screen 0 ${WIDTH}x${HEIGHT}x24 -nolisten tcp -nolisten local >/tmp/xvfb.log 2>&1 &
XVFB=$!
for i in $(seq 100); do [ -S /tmp/.X11-unix/X${SCREEN} ] && break; sleep 0.1; done
[ -S /tmp/.X11-unix/X${SCREEN} ] || { echo "error: the virtual screen didn't start"; cat /tmp/xvfb.log; exit 1; }
runuser -u ${USER} -- env -u WAYLAND_DISPLAY -u PULSE_SERVER DISPLAY=:${SCREEN} HOME=/home/${USER} XDG_RUNTIME_DIR=/tmp/${USER}-run sh -c 'mkdir -p -m 700 "$XDG_RUNTIME_DIR"; cd ~; exec dbus-launch --exit-with-session sh -c "echo \$DBUS_SESSION_BUS_ADDRESS > ~/.clowder-bus; exec startxfce4"' >/tmp/xfce.log 2>&1 &
echo ready
wait $XVFB
EOF
cat > /usr/local/bin/clowder-env <<'EOF'
# sourced before each agent command: the desktop's screen and session
export DISPLAY=:${SCREEN}
unset WAYLAND_DISPLAY PULSE_SERVER
[ -f ~/.clowder-bus ] && export DBUS_SESSION_BUS_ADDRESS="$(cat ~/.clowder-bus)"
export XDG_RUNTIME_DIR=/tmp/${USER}-run
EOF
cat > /usr/local/bin/clowder-open <<'EOF'
#!/bin/bash
# open an app on the desktop so it keeps running after the command ends
setsid -f "$@" >/dev/null 2>&1
EOF
chmod 755 /usr/local/bin/clowder-desktop /usr/local/bin/clowder-open
chmod 644 /usr/local/bin/clowder-env
echo "step: done"
`;

/** Make the desktop: download Ubuntu into its own distro, then install the desktop. Runs in the background. */
export function setupPrivateDesktop(): void {
  if (process.platform !== "win32") throw new Error("The private desktop needs Windows.");
  if (installing) return;
  installing = { step: "Checking this PC", lines: [] };
  lastError = undefined;
  const note = (l: string) => {
    if (!installing) return;
    const m = /^step: (.+)$/.exec(l);
    if (m) installing.step = m[1]!;
    else installing.lines = [...installing.lines.slice(-40), l.slice(0, 300)];
  };
  void (async () => {
    try {
      if (!(await wslPresent())) throw new Error("WSL isn't turned on yet. Turn it on first, then restart the PC.");
      if (!(await distroExists())) {
        installing!.step = "Downloading Ubuntu (about 400 MB)";
        fs.mkdirSync(home(), { recursive: true });
        const r = await wsl(["--install", "Ubuntu-24.04", "--name", DISTRO, "--location", home(), "--no-launch", "--web-download"], { onLine: note });
        if (r.code !== 0 || !(await distroExists())) throw new Error(lastLine(r) || "Ubuntu couldn't be downloaded. Check the internet connection and try again.");
      }
      installing!.step = "Making the agents' user";
      const r = await wsl(["-d", DISTRO, "-u", "root", "--exec", "bash", "-s"], { input: SETUP, onLine: note });
      if (r.code !== 0) throw new Error(`Setup stopped: ${lastLine(r) || `exit code ${r.code}`}`);
      // the new wsl.conf (no Windows drives or programs) applies from the next start
      await wsl(["--terminate", DISTRO]);
      fs.writeFileSync(marker(), JSON.stringify({ ready: true, distro: DISTRO, at: Date.now() }));
      deps?.log("private desktop: set up");
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      deps?.log(`private desktop: setup failed: ${lastError}`);
    } finally {
      installing = null;
    }
  })();
}

const lastLine = (r: Run) =>
  (text(r.out) + "\n" + r.err)
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()
    ?.slice(0, 300);

/* ---------------------------------------------------------- run it */

/** Start the desktop if it isn't running; resolves once the screen is up. */
export function startPrivateDesktop(): Promise<void> {
  if (desktop && ready) return Promise.resolve();
  if (starting) return starting;
  starting = (async () => {
    if (installing) throw new Error("The private desktop is still being set up.");
    if (!markedReady()) throw new Error("The private desktop isn't set up yet. Set it up in Settings → Desktops & browser.");
    lastError = undefined;
    await new Promise<void>((resolve, reject) => {
      const child = spawn("wsl.exe", ["-d", DISTRO, "-u", "root", "--exec", "/usr/local/bin/clowder-desktop"], { windowsHide: true, env: { ...process.env, WSL_UTF8: "1" } });
      desktop = child;
      let said = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("The private desktop didn't start in time."));
      }, 90_000);
      child.stdout!.on("data", (c: Buffer) => {
        said += text(c);
        if (/^ready$/m.test(said)) {
          clearTimeout(timer);
          ready = true;
          resolve();
        }
      });
      child.stderr!.on("data", (c: Buffer) => (said += text(c)));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", () => {
        clearTimeout(timer);
        if (desktop === child) {
          desktop = null;
          ready = false;
        }
        reject(new Error(said.trim().split(/\r?\n/).pop() || "The private desktop stopped."));
      });
    });
    // give the panel and wallpaper a moment to draw before the first screenshot
    await new Promise((r) => setTimeout(r, 2500));
    deps?.log("private desktop: started");
  })()
    .catch((e: unknown) => {
      lastError = e instanceof Error ? e.message : String(e);
      throw e;
    })
    .finally(() => {
      starting = null;
    });
  return starting;
}

/** Stop the desktop and its distro (frees the memory). Files inside stay. */
export async function stopPrivateDesktop(): Promise<void> {
  const child = desktop;
  desktop = null;
  ready = false;
  child?.kill();
  if (process.platform === "win32") await wsl(["--terminate", DISTRO], { timeoutMs: 30_000 }).catch(() => undefined);
}

/** On quit: stop it without waiting. */
export function stopPrivateDesktopNow(): void {
  if (!desktop) return;
  desktop.kill();
  desktop = null;
  ready = false;
  try {
    spawn("wsl.exe", ["--terminate", DISTRO], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
  } catch {
    /* quitting anyway */
  }
}

/** Delete the desktop and everything on it. */
export async function removePrivateDesktop(): Promise<void> {
  if (installing) throw new Error("Wait for setup to finish first.");
  await stopPrivateDesktop();
  if (await distroExists()) {
    const r = await wsl(["--unregister", DISTRO], { timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(lastLine(r) || "The private desktop couldn't be removed.");
  }
  fs.rmSync(marker(), { force: true });
  fs.rmSync(home(), { recursive: true, force: true });
  lastError = undefined;
  deps?.log("private desktop: removed");
}

/* ------------------------------------------------------ agent actions */

/** Run a program on the desktop's screen as the agents' user. */
async function onScreen(args: string[], input?: string, timeoutMs = 30_000): Promise<Run> {
  await startPrivateDesktop();
  const r = await wsl(["-d", DISTRO, "-u", USER, "--exec", "env", `DISPLAY=:${SCREEN}`, ...args], { input, timeoutMs });
  if (r.code !== 0) throw new Error(r.err.trim().split(/\r?\n/).pop() || `${args[0]} failed (exit code ${r.code}).`);
  return r;
}

export async function screenshot(opts: { quality?: number; scale?: number } = {}): Promise<Screenshot> {
  const quality = Math.min(90, Math.max(30, Math.round(opts.quality ?? 70)));
  const scale = Math.min(1, Math.max(0.1, opts.scale ?? 1));
  const args = ["import", "-window", "root", ...(scale < 1 ? ["-resize", `${Math.round(scale * 100)}%`] : []), "-quality", String(quality), "jpeg:-"];
  const r = await onScreen(args);
  if (!r.out.length) throw new Error("The private desktop returned no screenshot.");
  return { data: r.out.toString("base64"), mediaType: "image/jpeg", width: Math.round(WIDTH * scale), height: Math.round(HEIGHT * scale) };
}

const px = (v: number, max: number) => String(Math.min(max - 1, Math.max(0, Math.round(v))));

export async function click(x: number, y: number, button: "left" | "right" | "middle" = "left", double = false): Promise<string> {
  const b = button === "left" ? "1" : button === "middle" ? "2" : "3";
  await onScreen(["xdotool", "mousemove", px(x, WIDTH), px(y, HEIGHT), "click", ...(double ? ["--repeat", "2", "--delay", "80"] : []), b]);
  const what = double ? "Double-clicked" : button === "left" ? "Clicked" : `${button === "right" ? "Right" : "Middle"}-clicked`;
  return `${what} at ${Math.round(x)}, ${Math.round(y)}.`;
}

/**
 * Type text, line by line. Ubuntu's xdotool sends a newline as "Linefeed", which
 * editors like Mousepad ignore, so lines ran together: each line is typed on its
 * own and a real Return goes between them. Lines travel as arguments (no shell),
 * in batches that stay well under Windows' command-line limit.
 */
const TYPE_LINES = 'first="$1"; shift; for l in "$@"; do [ "$first" = 1 ] || xdotool key Return; first=0; [ -z "$l" ] || xdotool type --delay 8 -- "$l"; done';

export async function typeText(t: string): Promise<string> {
  const lines = t.replace(/\r\n?/g, "\n").split("\n");
  let batch: string[] = [];
  let size = 0;
  let first = true;
  const flush = async () => {
    if (!batch.length) return;
    await onScreen(["bash", "-c", TYPE_LINES, "type-lines", first ? "1" : "0", ...batch], undefined, 30_000 + size * 20);
    first = false;
    batch = [];
    size = 0;
  };
  for (const line of lines) {
    if (size + line.length > 6000) await flush();
    batch.push(line);
    size += line.length + 1;
  }
  await flush();
  return `Typed ${t.length} character${t.length === 1 ? "" : "s"}.`;
}

export async function pressKey(key: string): Promise<string> {
  const k = key.trim();
  if (!/^[A-Za-z0-9_+]{1,60}$/.test(k)) throw new Error(`"${key}" isn't a key name. Use X11 names like Return, ctrl+c or alt+F4.`);
  await onScreen(["xdotool", "key", "--", k]);
  return `Pressed ${k}.`;
}

export async function scroll(x: number, y: number, direction: "up" | "down", amount: number): Promise<string> {
  const n = Math.min(20, Math.max(1, Math.round(amount)));
  await onScreen(["xdotool", "mousemove", px(x, WIDTH), px(y, HEIGHT), "click", "--repeat", String(n), "--delay", "30", direction === "up" ? "4" : "5"]);
  return `Scrolled ${direction} ${n} at ${Math.round(x)}, ${Math.round(y)}.`;
}

export async function bash(command: string, timeout = 120): Promise<string> {
  const t = Math.min(300, Math.max(5, Math.round(timeout)));
  await startPrivateDesktop();
  const r = await wsl(["-d", DISTRO, "-u", USER, "--cd", "~", "--exec", "timeout", "--kill-after=5", String(t), "bash", "-l"], {
    input: `. /usr/local/bin/clowder-env 2>/dev/null\n${command}\n`,
    timeoutMs: (t + 20) * 1000,
  });
  const out = (text(r.out) + (r.err ? (r.out.length ? "\n" : "") + r.err : "")).trim();
  const clipped = out.length > 12_000 ? `${out.slice(0, 6000)}\n…(${out.length - 12_000} characters cut)…\n${out.slice(-6000)}` : out;
  return `${r.code === 124 || r.code === 137 ? "Stopped (timed out)." : `Exit code ${r.code}.`}\n${clipped || "(no output)"}`;
}
