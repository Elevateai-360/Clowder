/// <reference types="node" />
/**
 * "Hey Chief" listening, main-process side: the settings, the one-time model
 * download, and the two pieces that do the work (a hidden window that captures
 * the microphone, and a utility process that runs the speech engine). Audio goes
 * straight from the window to the worker over a MessagePort; this file only
 * starts, stops and watches them. Electron is loaded lazily so the pure parts
 * (and their check) run under plain node.
 */
import fs from "node:fs";
import path from "node:path";
import type { BrowserWindow, UtilityProcess } from "electron";
import { PARAKEET_FILES, downloadModels, modelsReady, parakeetDir } from "./voice/models";
import { AUDIO_FORMAT_ERROR } from "./voice/pipeline";
import type { FromWorker, ToWorker } from "./voice/worker";
import { STRICTNESS, type Strictness } from "../lib/voiceCheck";
import type { VoiceTiming } from "../lib/voiceTiming";
import { chime } from "../lib/chime";
import { pillActive, pillEnded, pillLocked, pillUnderstanding, pillWake, takePillMs, warmVoicePill } from "./voicePill";
import { appendTiming, lastFirstWord } from "./voiceTimingLog";
import { cloudPrompt, nextStartApps, voiceWordList } from "../lib/voiceWords";
import { ByRequest, InOrder } from "./voice/heardQueue";
import { requestText } from "./voice/cloudRequest";
import { transcribeRequest } from "./voice";
import { wavBytes } from "./voice/wav";
import type { ProviderConnection } from "../types";
import { DEFAULT_PUSH_KEYS, acceleratorKeys, engineWanted, keysLabel, micWanted, pushKeysProblem } from "../lib/pushToTalk";
import { PushController } from "./voice/pushController";
import { PushKeys } from "./pushKeys";
import { LISTENING_MESSAGE, type VoiceHeard, type VoiceListenPhase, type VoiceListenSettings, type VoiceListenStatus, type VoiceMissed, type VoicePartial } from "../lib/voiceListen";
import { voiceModeChanged } from "./tighten";

export type { VoiceHeard, VoiceListenPhase, VoiceListenSettings, VoiceListenStatus, VoiceMissed, VoicePartial } from "../lib/voiceListen";
export { PARAKEET_MB } from "../lib/voiceListen";

/* ------------------------------------------------------------------ pure */

export function validVoiceSettings(raw: unknown): VoiceListenSettings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mu = o.muteUntil;
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : false,
    deviceId: typeof o.deviceId === "string" ? o.deviceId.slice(0, 500) : "",
    deviceLabel: typeof o.deviceLabel === "string" ? o.deviceLabel.slice(0, 500) : "",
    muteUntil: typeof mu === "number" && Number.isFinite(mu) && (mu === -1 || mu > 0) ? mu : 0,
    strictness: STRICTNESS.includes(o.strictness as Strictness) ? (o.strictness as Strictness) : "normal",
    repeatBack: o.repeatBack === "strict" ? "strict" : "relaxed",
    showPill: o.showPill !== false,
    sounds: o.sounds !== false,
    recognition: o.recognition === "cloud" ? "cloud" : "local",
    wakeWord: o.wakeWord !== false,
    pushToTalk: o.pushToTalk === true,
    pushToTalkKeys: typeof o.pushToTalkKeys === "string" && o.pushToTalkKeys.length <= 60 && !pushKeysProblem(o.pushToTalkKeys) ? o.pushToTalkKeys : DEFAULT_PUSH_KEYS,
    sayProgress: o.sayProgress !== false,
    riskJudge: o.riskJudge !== false,
    talkOver: o.talkOver !== false,
    headStart: o.headStart !== false,
  };
}

/* voiceprint storage: numbers only (never audio), encrypted with the OS keystore, never uploaded */

export const NO_SECURE_STORAGE = "This PC can't store the voiceprint securely, so it wasn't saved.";

export function encodeVoiceprint(v: number[]): Buffer {
  const b = Buffer.alloc(v.length * 4);
  v.forEach((x, i) => b.writeFloatLE(x, i * 4));
  return b;
}

export function decodeVoiceprint(b: Buffer): Float32Array | null {
  if (b.length === 0 || b.length % 4 !== 0) return null;
  const out = new Float32Array(b.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = b.readFloatLE(i * 4);
  return out;
}

/** Encrypt and write the voiceprint; an error message, or null when saved. No plain-text fallback. */
export function saveVoiceprint(
  v: number[],
  crypto: { available: () => boolean; encrypt: (s: string) => Buffer },
  write: (b: Buffer) => void,
): string | null {
  if (!crypto.available()) return NO_SECURE_STORAGE;
  try {
    write(crypto.encrypt(encodeVoiceprint(v).toString("base64")));
    return null;
  } catch {
    return "The voiceprint couldn't be saved. Try again.";
  }
}

/** The saved voiceprint, or null when there is none or it can't be read (another user, a broken file). */
export function loadVoiceprint(read: () => Buffer | null, crypto: { available: () => boolean; decrypt: (b: Buffer) => string }): Float32Array | null {
  try {
    const raw = read();
    if (!raw || !crypto.available()) return null;
    return decodeVoiceprint(Buffer.from(crypto.decrypt(raw), "base64"));
  } catch {
    return null;
  }
}

export function removeVoiceprintFile(file: string): void {
  fs.rmSync(file, { force: true });
}

/** Apply a settings change; turning listening on starts unmuted. */
export function nextVoiceSettings(before: VoiceListenSettings, patch: Partial<VoiceListenSettings>): VoiceListenSettings {
  const next = validVoiceSettings({ ...before, ...patch });
  if (next.enabled && !before.enabled) next.muteUntil = 0;
  return next;
}

/** The switches the worker keeps: all of them on ready (before = null), else only the ones that changed. */
export function settingMessages(before: VoiceListenSettings | null, now: VoiceListenSettings): ToWorker[] {
  const out: ToWorker[] = [];
  if (!before || now.wakeWord !== before.wakeWord) out.push({ type: "wake-word", on: now.wakeWord });
  if (!before || now.talkOver !== before.talkOver) out.push({ type: "barge-in", on: now.talkOver });
  if (!before || now.headStart !== before.headStart) out.push({ type: "head-start", on: now.headStart });
  return out;
}

/** Head start: hand a worker's partial words to the page. True when the message was a partial. */
export function forwardPartial(m: FromWorker, d: { onPartial?: (p: VoicePartial) => void } | null): boolean {
  if (m.type !== "partial") return false;
  d?.onPartial?.({ text: m.text, seq: m.seq });
  return true;
}

export const CLOUD_LIMIT_MS = 1500;

/**
 * Cloud recognition of one request: Groq's words when they arrive within the limit, else this PC's.
 * Nothing is sent without request audio (On this PC) or a Groq account. Null when the request was
 * stopped meanwhile: nothing should be delivered then.
 */
export async function cloudHeard(o: {
  text: string;
  followUp: boolean;
  /** this PC heard the wake phrase: without it (a TV, a conversation) the room's speech is never sent */
  wakeConfirmed: boolean;
  audio?: Float32Array;
  groq?: ProviderConnection;
  prompt: string;
  transcribe: (c: ProviderConnection, wav: Buffer, prompt: string, signal: AbortSignal) => Promise<string>;
  stillWanted: () => boolean;
  limitMs?: number;
}): Promise<{ text: string; cloud?: { ms: number; fellBack: boolean; why?: string } } | null> {
  if (!o.audio) return { text: o.text };
  if (!o.followUp && !o.wakeConfirmed) return { text: o.text, cloud: { ms: 0, fellBack: true, why: "no wake phrase" } };
  if (!o.groq) return { text: o.text, cloud: { ms: 0, fellBack: true, why: "no Groq account" } };
  const started = Date.now();
  let said: { text?: string; error?: string };
  try {
    said = { text: await o.transcribe(o.groq, wavBytes(o.audio), o.prompt, AbortSignal.timeout(o.limitMs ?? CLOUD_LIMIT_MS)) };
  } catch (e) {
    const name = (e as { name?: string })?.name;
    said = { error: name === "TimeoutError" || name === "AbortError" ? "timeout" : e instanceof Error ? e.message : String(e) };
  }
  if (!o.stillWanted()) return null;
  const chosen = requestText(o.text, said, o.followUp);
  return { text: chosen.text, cloud: { ms: Date.now() - started, fellBack: chosen.used === "local", ...(chosen.why ? { why: chosen.why } : {}) } };
}

/** macOS microphone permission (systemPreferences.getMediaAccessStatus) → what to do before opening the mic. */
export function macMicStep(status: string): "start" | "ask" | "denied" {
  if (status === "granted") return "start";
  if (status === "denied" || status === "restricted") return "denied";
  return "ask";
}

export const WINDOWS_ONLY = "Voice listening is Windows-only for now.";

export interface ListenEnv {
  windows: boolean;
  modelsReady: boolean;
  downloading: boolean;
  /** the Windows lock screen is up (lock-screen until unlock-screen) */
  screenLocked: boolean;
  /** the PC is asleep (suspend until resume) */
  asleep: boolean;
  failed: string | null;
  running: boolean;
  now: number;
}

export function listenPhase(s: VoiceListenSettings, env: ListenEnv): VoiceListenPhase {
  if (!s.enabled) return "off";
  if (!env.windows || env.failed !== null) return "error";
  if (env.downloading) return "downloading";
  if (!env.modelsReady) return "needs-models";
  if (env.screenLocked || env.asleep) return "locked";
  if (!s.wakeWord) {
    if (!s.pushToTalk) return "idle";
    return env.running ? "push-only" : "starting";
  }
  if (s.muteUntil === -1 || s.muteUntil > env.now) return "muted";
  return env.running ? "listening" : "starting";
}

/** What to do when a download ends because it was aborted. */
export function afterAbort(o: { userCancelled: boolean; enabled: boolean; suspended: boolean }): "cancelled" | "retry" | "none" {
  if (o.userCancelled) return "cancelled";
  return o.enabled && !o.suspended ? "retry" : "none";
}

/** Lock and sleep are tracked apart: waking from sleep at the lock screen must not reopen the mic. */
export function powerState(
  st: { screenLocked: boolean; asleep: boolean },
  ev: "lock-screen" | "unlock-screen" | "suspend" | "resume",
): { screenLocked: boolean; asleep: boolean } {
  if (ev === "lock-screen") return { ...st, screenLocked: true };
  if (ev === "unlock-screen") return { ...st, screenLocked: false };
  if (ev === "suspend") return { ...st, asleep: true };
  return { ...st, asleep: false };
}

/** Download progress in whole percent steps, so the page hears ~100 updates instead of one per network chunk. */
export function progressStep(fraction: number): number {
  return Math.floor(Math.min(1, Math.max(0, fraction)) * 100) / 100;
}

/** What to tell the user when the model download fails (not cancelled). */
export function downloadErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/didn't match/.test(msg)) return msg; // checksum: our own message already says to try again
  const disk = (e && typeof e === "object" && "syscall" in e) || /couldn't be written/.test(msg);
  if (disk) return "The speech model couldn't be saved. Check there's free disk space and try again.";
  return "The download stopped. Check your connection and try again.";
}

export const NO_SOUND = "The microphone isn't sending any sound. Check the microphone in Settings → Voice.";

/**
 * The no-sound watchdog starts only once the worker is ready (the speech model can take
 * seconds to load from a cold disk) and the mic window has started, whichever is second.
 */
export function shouldArmAudioWatchdog(s: { workerReady: boolean; captureStarted: boolean; audioSeen: boolean; armed: boolean }): boolean {
  return s.workerReady && s.captureStarted && !s.audioSeen && !s.armed;
}

/** What to show when no audio arrived in time: the worker's format error if it reported one. */
export function noAudioMessage(workerFormatError: boolean): string {
  return workerFormatError ? AUDIO_FORMAT_ERROR : NO_SOUND;
}

/** What the card says about push-to-talk: the shortcut taken by another app, or no way to see a release. */
export function pushStatus(registered: boolean, accel: string, helperAlive: boolean): Pick<VoiceListenStatus, "pushError" | "holdUnavailable"> {
  if (!registered) return { pushError: `Another app is using ${keysLabel(accel)}. Pick a different shortcut.` };
  return helperAlive ? {} : { holdUnavailable: true };
}

/** Whether a push-to-talk press is taken now: not while suspended or training the voiceprint. */
export function canPushNow(o: { ready: boolean; suspended: boolean; running: boolean; enabled: boolean; pushToTalk: boolean; engineWanted: boolean; enrolling: boolean }): boolean {
  return o.ready && !o.suspended && o.running && o.enabled && o.pushToTalk && o.engineWanted && !o.enrolling;
}

/** The release helper runs only while the shortcut is set and really ours (another app may hold it). */
export function pushHelperWanted(accel: string, registered: boolean): boolean {
  return !!accel && registered;
}

/** At most `max` restarts within `windowMs`. */
export class RestartBudget {
  private times: number[] = [];
  constructor(
    private max: number,
    private windowMs: number,
    private now: () => number,
  ) {}
  allow(): boolean {
    const t = this.now();
    this.times = this.times.filter((x) => t - x < this.windowMs);
    if (this.times.length >= this.max) return false;
    this.times.push(t);
    return true;
  }
}

/* ------------------------------------------------------------ controller */

interface Deps {
  dir: string;
  bundledModels: string;
  onStatus: (s: VoiceListenStatus) => void;
  /** the wake word was heard; a heard or a missed follows */
  onWake: () => void;
  onHeard: (h: VoiceHeard) => void;
  /** a wake (or a follow-up window) that gave no words */
  onMissed: (m: VoiceMissed) => void;
  /** the user stopped it: Esc twice, or Stop on the pill */
  onStop: () => void;
  setTray: (status: VoiceListenStatus) => void;
  /** names the recogniser should lean towards: agent and connected app names */
  words?: () => { bots: string[]; apps: string[] };
  /** the Start menu's app names (cached here, read at most every 10 minutes) */
  startApps?: () => Promise<string[]>;
  /** the Groq account cloud recognition uses, when one is connected and on */
  groq?: () => ProviderConnection | undefined;
  /** the push-to-talk shortcut started a request (before any audio is collected) */
  onPush?: () => void;
  /** the user talked over Chief: stop speaking, a request is being collected */
  onBarge?: () => void;
  /** head start: the words so far, at a short pause in a request */
  onPartial?: (p: VoicePartial) => void;
}

const SHORTCUT = "CommandOrControl+Alt+M";

/* the word list the worker leans towards: sent when it changed, on ready and on each wake */
let startApps: string[] = [];
let startAppsDue = 0; // when the Start-menu names may be read again
let sentWords = "";

function refreshStartApps(): void {
  if (!deps?.startApps || Date.now() < startAppsDue) return;
  startAppsDue = Infinity; // one read at a time
  deps
    .startApps()
    .catch(() => [] as string[])
    .then((got) => {
      // a failed read comes back empty: keep the good list and try again sooner
      const next = nextStartApps(startApps, got);
      startApps = next.names;
      startAppsDue = Date.now() + next.retryMs;
      sendWords();
    });
}

let stops = 0; // bumps when the user stops or voice training starts: a cloud answer arriving later is dropped
/** cloud times per request (keyed by when its text was ready), for its timing record */
const cloudTimes = new ByRequest<{ ms: number; fellBack: boolean }>();
/** requests reach the page in the order they were heard, even if a later cloud answer comes back first */
const heardOrder = new InOrder();

function names(): { bots: string[]; apps: string[] } {
  try {
    return deps?.words?.() ?? { bots: [], apps: [] };
  } catch {
    return { bots: [], apps: [] };
  }
}

/** Cloud recognition on: the worker attaches each request's audio. */
function sendAudioSetting(): void {
  if (workerReady) toWorker({ type: "send-audio", on: settings.recognition === "cloud" });
}

function sendWords(): void {
  if (!deps?.words || !workerReady) return;
  const list = voiceWordList({ ...names(), startApps });
  const key = list.join("\n");
  if (key === sentWords) return;
  sentWords = key;
  toWorker({ type: "hotwords", list });
}

/** Development only: the voice events in the terminal running the app (text only, never audio). */
function devLog(event: string, detail: string): void {
  if (process.defaultApp) console.log(`[voice] ${event} ${detail}`.trimEnd());
}
const FILE = "voice-listen.json";
const VOICEPRINT_FILE = "voiceprint.bin";
const TIMING_FILE = "voice-timing.jsonl";

let deps: Deps | null = null;
let settings: VoiceListenSettings = validVoiceSettings({});
let voiceprint: Float32Array | null = null;
let firstWordMs: number | undefined; // the last request's time to its first spoken word
type EnrollResult = { ok: true; seconds: number } | { ok: false; message: string };
let enrolling: ((r: EnrollResult) => void) | null = null;
let discardEnroll = 0; // results of cancelled enrolments still on their way from the worker
let worker: UtilityProcess | null = null;
let captureWin: BrowserWindow | null = null;
let workerReady = false;
let captureStarted = false;
let failed: string | null = null;
let failedDownload = false; // `failed` came from the model download: the card offers "Try again"
let note = "";
let power = { screenLocked: false, asleep: false };
let audioSeen = false; // the worker has received real microphone frames
let audioFormatError = false; // the worker said frames arrive in the wrong shape
let audioWatchdog: NodeJS.Timeout | undefined;
let micFallback = false; // the chosen mic wasn't found; the default one is in use
let lastWarm: boolean | null = null;
let downloadAbort: AbortController | null = null;
let progress = 0;
let muteTimer: NodeJS.Timeout | undefined;
let budget = new RestartBudget(3, 60000, () => Date.now());
let gen = 0; // bumps on every start/stop so stale events are ignored
let shortcutOn = false;
let powerHooked = false;
let lastStatus = "";
let lastWorkerError = 0;
let speaking = false;
let suspended = false; // the app window is closed (or we are quitting): nothing may restart until resume
let userCancelled = false;
let lastWorkerMessage = "";
let micOpen: boolean | null = null; // what the microphone window was last told (null: not loaded yet)
let micLive = false; // the microphone window says the mic is open
let pushAccel = ""; // the push-to-talk shortcut registered now ("" = none)
let pushRegistered = true; // false: another app holds the shortcut
let pushKeys: PushKeys | null = null; // the release helper, while push-to-talk is on
let helperDead = false; // the release helper couldn't start or died: every press is a tap
let helperRestarts = new RestartBudget(3, 60_000, () => Date.now()); // a crashed helper is started again, a few times
let helperRestart: NodeJS.Timeout | undefined;
let pushGuard: NodeJS.Timeout | undefined;
/** A press whose request hasn't ended after this long (the 20 s limit, plus slack) is given up: no audio is coming. */
const PUSH_GUARD_MS = 25_000;

const isMac = process.platform === "darwin";
const isWindows = process.platform === "win32";
const MIC_FALLBACK = "Your chosen microphone isn't connected; using the default one.";
const AUDIO_WAIT_MS = 3000;

function electron(): typeof import("electron") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("electron") as typeof import("electron");
}

export function isVoiceCaptureWindow(w: { id: number } | null | undefined): boolean {
  return !!w && !!captureWin && !captureWin.isDestroyed() && w.id === captureWin.id;
}

const modelDir = () => parakeetDir(deps!.dir);
const ready = () => !!deps && modelsReady(modelDir(), PARAKEET_FILES);
const running = () => workerReady && captureStarted;

function phaseIf(run: boolean): VoiceListenPhase {
  return listenPhase(settings, {
    windows: isWindows,
    modelsReady: ready(),
    downloading: downloadAbort !== null,
    screenLocked: power.screenLocked,
    asleep: power.asleep,
    failed,
    running: run,
    now: Date.now(),
  });
}

function phase(): VoiceListenPhase {
  return phaseIf(running());
}

/** Whether the mic should be open: listening for "Hey Chief" (once running), or during a press. */
function micTarget(): boolean {
  return micWanted(phaseIf(true), push.pushing);
}

/** Tell the microphone window to open or close the mic when that changed. */
function syncMic(): void {
  const want = micTarget();
  if (want === micOpen || !captureWin || captureWin.isDestroyed()) return;
  micOpen = want;
  if (!want) {
    micLive = false;
    // closed before any sound came (a press cancelled at once): that isn't a silent microphone
    if (!audioSeen && audioWatchdog) {
      clearTimeout(audioWatchdog);
      audioWatchdog = undefined;
    }
  }
  captureWin.webContents.send("voice:mic", want);
}

const push = new PushController({
  now: () => Date.now(),
  canPress: () =>
    canPushNow({ ready: !!deps, suspended, running: running(), enabled: settings.enabled, pushToTalk: settings.pushToTalk, engineWanted: engineWanted(phase(), settings), enrolling: !!enrolling }),
  toWorker: (m) => toWorker(m),
  setMic: () => syncMic(),
  keys: {
    get alive() {
      return !!pushKeys?.alive;
    },
    watch: (vks, onUp) => (pushKeys ? pushKeys.watch(vks, onUp) : onUp()),
    cancel: () => pushKeys?.cancel(),
  },
  vks: () => acceleratorKeys(settings.pushToTalkKeys) ?? [],
  onPush: () => {
    if (pushGuard) clearTimeout(pushGuard);
    pushGuard = setTimeout(() => cancelPush(true), PUSH_GUARD_MS);
    pushGuard.unref?.();
    devLog("push", "");
    deps?.onPush?.();
  },
});

function clearPushGuard(): void {
  if (pushGuard) clearTimeout(pushGuard);
  pushGuard = undefined;
}

/** End a press early. `tellPage`: no heard or missed will come for it, so the page is told it was missed. */
function cancelPush(tellPage: boolean): void {
  clearPushGuard();
  if (!push.pushing) return;
  push.cancel();
  pillEnded();
  if (tellPage) deps?.onMissed({ followUp: false, at: Date.now(), pushed: true });
}

function messageFor(p: VoiceListenPhase): string {
  switch (p) {
    case "off":
      return "Voice listening is off.";
    case "needs-models":
      return note || "Clowder needs to download its speech model before it can listen.";
    case "downloading":
      return "Downloading the speech model…";
    case "starting":
      return "Starting up…";
    case "listening":
      return micFallback ? MIC_FALLBACK : LISTENING_MESSAGE;
    case "muted":
      return settings.muteUntil === -1 ? "Muted until you turn it back on." : "Muted for a while.";
    case "push-only":
      return "Push-to-talk only";
    case "idle":
      return "Voice is on, but nothing starts it";
    case "locked":
      return "Paused while the screen is locked.";
    case "error":
      return isWindows ? (failed ?? "Something went wrong.") : WINDOWS_ONLY;
  }
}

export function voiceListenStatus(): VoiceListenStatus {
  const p = phase();
  const s: VoiceListenStatus = { phase: p, message: messageFor(p), voiceprint: !!voiceprint };
  if (firstWordMs !== undefined) s.lastFirstWordMs = firstWordMs;
  if (pillActive()) s.inUse = true;
  if (p === "downloading") s.progress = progress;
  if (p === "muted" && settings.muteUntil > 0) s.mutedUntil = settings.muteUntil;
  if (p === "error" && isWindows && failedDownload) s.retry = "download";
  if (pushAccel) Object.assign(s, pushStatus(pushRegistered, pushAccel, !helperDead));
  return s;
}

export function voiceListenSettings(): VoiceListenSettings {
  return { ...settings };
}

function save(): void {
  if (!deps) return;
  try {
    fs.mkdirSync(deps.dir, { recursive: true });
    fs.writeFileSync(path.join(deps.dir, FILE), JSON.stringify(settings), "utf8");
  } catch {
    // a read-only profile: the setting just won't survive a restart
  }
}

/** Tell the page the status again if it changed. */
export function refreshVoiceStatus(): void {
  emit();
}

/** The chime plays in the hidden microphone window. */
function playChime(kind: "wake" | "turn"): void {
  if (!settings.sounds || !captureWin || captureWin.isDestroyed()) return;
  captureWin.webContents.send("voice:chime", chime(kind));
}

function emit(force = false): void {
  if (!deps) return;
  syncMic();
  const s = voiceListenStatus();
  const key = JSON.stringify(s);
  if (!force && key === lastStatus) return;
  lastStatus = key;
  deps.onStatus(s);
  try {
    deps.setTray(s);
  } catch {
    // the tray is optional
  }
  const listening = s.phase === "listening";
  if (listening === lastWarm) return;
  lastWarm = listening;
  warmVoicePill(listening);
}

function toWorker(msg: ToWorker): void {
  try {
    worker?.postMessage(msg);
  } catch {
    // the worker is going away
  }
}

function stopEngine(): void {
  cancelPush(true);
  gen++;
  discardEnroll = 0;
  pillEnded(); // whatever was being heard is lost
  settleEnroll({ ok: false, message: "Listening stopped, so voice training was cancelled." });
  const w = worker;
  const c = captureWin;
  worker = null;
  captureWin = null;
  workerReady = false;
  captureStarted = false;
  micOpen = null;
  micLive = false;
  audioSeen = false;
  audioFormatError = false;
  micFallback = false;
  if (audioWatchdog) clearTimeout(audioWatchdog);
  audioWatchdog = undefined;
  try {
    if (c && !c.isDestroyed()) c.destroy();
  } catch {
    // already gone
  }
  try {
    w?.kill();
  } catch {
    // already gone
  }
}

function micMessage(reason: string): string {
  if (reason === "no-device") return "No microphone found. Plug one in or pick another in Settings → Voice.";
  if (reason === "denied")
    return `Clowder isn't allowed to use the microphone. Allow it in ${isMac ? "System Settings → Privacy & Security → Microphone" : "Windows Settings → Privacy & security → Microphone"}.`;
  return "The microphone couldn't be opened.";
}

function fail(message: string): void {
  failed = message;
  failedDownload = false;
  stopEngine();
  emit();
}

/** The worker (after ready) or the microphone window died: restart from the budget, or give up. */
function crashed(): void {
  stopEngine();
  if (budget.allow()) evaluate();
  else if (settings.enabled) {
    failed = "Voice listening stopped after repeated errors. Turn it off and on to retry.";
    emit();
  }
}

let askingMic = false;

function startEngine(): void {
  if (!deps || worker || askingMic) return;
  if (isMac) {
    // macOS asks once for the microphone; unreachable while Hey Chief is Windows-only (listenPhase)
    const { systemPreferences } = electron();
    const step = macMicStep(systemPreferences.getMediaAccessStatus("microphone"));
    if (step === "denied") return fail(micMessage("denied"));
    if (step === "ask") {
      askingMic = true;
      const myGen = gen;
      void systemPreferences
        .askForMediaAccess("microphone")
        .catch(() => false)
        .then((ok) => {
          askingMic = false;
          if (myGen !== gen) return;
          if (!ok) fail(micMessage("denied"));
          else evaluate();
        });
      return;
    }
  }
  try {
    launch(deps);
  } catch (e) {
    fail(`The voice engine couldn't start: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function launch(d: Deps): void {
  const { utilityProcess, BrowserWindow, MessageChannelMain, ipcMain } = electron();
  const myGen = ++gen;
  lastWorkerMessage = "";
  workerReady = false;
  captureStarted = false;
  audioSeen = false;
  audioFormatError = false;
  micFallback = false;
  const root = path.join(__dirname, "..");
  const init: ToWorker = {
    type: "init",
    dirs: { bundled: d.bundledModels, parakeet: modelDir() },
    scratch: path.join(d.dir, "voice-scratch"),
    ...(voiceprint ? { voiceprint: Array.from(voiceprint) } : {}),
  };
  fs.mkdirSync(init.scratch, { recursive: true }); // before forking, so a failure leaves nothing running
  const { port1, port2 } = new MessageChannelMain();
  const w = utilityProcess.fork(path.join(__dirname, "voice-worker.cjs"), [], { serviceName: "Clowder voice" });
  worker = w;
  const armWatchdog = () => {
    // only once the mic is really open: with push-to-talk only, it opens at the first press
    if (myGen !== gen || !shouldArmAudioWatchdog({ workerReady, captureStarted: captureStarted && micLive, audioSeen, armed: !!audioWatchdog })) return;
    audioWatchdog = setTimeout(() => {
      audioWatchdog = undefined;
      if (myGen === gen && !audioSeen) fail(noAudioMessage(audioFormatError));
    }, AUDIO_WAIT_MS);
    audioWatchdog.unref?.();
  };
  w.on("message", (m: FromWorker) => {
    if (myGen !== gen || !m) return;
    if (m.type === "wake" || m.type === "heard" || m.type === "nothing") devLog(m.type, m.type === "heard" ? JSON.stringify(m.text) + (m.followUp ? " (follow-up)" : "") : m.type === "nothing" ? (m.followUp ? "(follow-up window passed)" : "(after wake)") : "");
    if (m.type === "ready") {
      workerReady = true;
      sentWords = ""; // a new worker has no list yet
      sendWords();
      sendAudioSetting();
      for (const msg of settingMessages(null, settings)) toWorker(msg);
      refreshStartApps();
      if (speaking) toWorker({ type: "speaking", on: true });
      armWatchdog();
      emit();
    } else if (m.type === "audio") {
      audioSeen = true;
      if (audioWatchdog) clearTimeout(audioWatchdog);
      audioWatchdog = undefined;
    } else if (m.type === "wake") {
      pillWake();
      sendWords();
      refreshStartApps();
      playChime("wake");
      deps?.onWake();
    } else if (forwardPartial(m, deps)) {
      // the page decides whether to start a held run on these words
    } else if (m.type === "barge") {
      // no chime: Chief going quiet is the sign it is listening (a chime would talk over the user)
      pillWake();
      sendWords();
      deps?.onBarge?.();
    } else if (m.type === "push-listening") {
      // the press is being heard: the same chime and pill as a wake (the page was told at the press)
      pillWake();
      sendWords();
      playChime("wake");
    } else if (m.type === "heard") {
      if (m.pushed) {
        clearPushGuard();
        push.heardOrNothing();
      }
      const myStops = stops;
      const wanted = () => myGen === gen && myStops === stops;
      type Got = Awaited<ReturnType<typeof cloudHeard>>;
      const deliver = (r: Got) => {
        if (!r || !wanted()) return; // stopped meanwhile: nothing is delivered
        const at = Date.now();
        if (r.cloud) {
          cloudTimes.put(at, { ms: r.cloud.ms, fellBack: r.cloud.fellBack });
          devLog("recognition", r.cloud.fellBack ? `this PC (${r.cloud.why ?? "?"})` : `cloud ${r.cloud.ms} ms`);
        }
        pillEnded();
        deps?.onHeard({ text: r.text, seconds: m.seconds, followUp: m.followUp, at, voice: m.voice, score: m.score, endedMs: m.endedMs, wakeConfirmed: m.wakeConfirmed, ...(m.pushed ? { pushed: true as const } : {}), ...(m.barged ? { barged: true as const } : {}) });
      };
      if (!m.audio) {
        heardOrder.add<Got>({ text: m.text }, deliver);
      } else {
        pillUnderstanding(); // heard: the pill says the words are being worked out, not "Listening…"
        heardOrder.add(
          cloudHeard({
            text: m.text,
            followUp: m.followUp,
            wakeConfirmed: m.wakeConfirmed,
            audio: m.audio,
            groq: deps?.groq?.(),
            prompt: cloudPrompt(names()),
            transcribe: transcribeRequest,
            stillWanted: wanted,
          }),
          deliver,
        );
      }
    } else if (m.type === "enrolled" || m.type === "enroll-failed") {
      if (discardEnroll > 0) discardEnroll--;
      else if (m.type === "enroll-failed") settleEnroll({ ok: false, message: m.message });
      else enrolled(m.vector, m.seconds);
    } else if (m.type === "nothing") {
      if (m.pushed) {
        clearPushGuard();
        push.heardOrNothing();
      }
      pillEnded();
      deps?.onMissed({ followUp: m.followUp, at: Date.now(), heard: m.heard, ...(m.pushed ? { pushed: true as const } : {}), ...(m.barged ? { barged: true as const } : {}) });
    } else if (m.type === "error") {
      lastWorkerMessage = m.message;
      if (m.message === AUDIO_FORMAT_ERROR) audioFormatError = true;
      const now = Date.now();
      if (now - lastWorkerError > 10000) {
        lastWorkerError = now;
        console.error(`voice: ${m.message}`);
      }
    }
  });
  w.on("exit", () => {
    if (myGen !== gen) return;
    if (!workerReady) {
      // never got going: restarting would fail the same way
      fail(lastWorkerMessage || "The voice engine couldn't start.");
      return;
    }
    crashed();
  });
  w.postMessage(init, [port1]);

  const win = new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(root, "electron", "voice-capture-preload.cjs"),
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  captureWin = win;
  const wc = win.webContents;
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  const onStarted = (e: Electron.IpcMainEvent, info: unknown) => {
    if (myGen !== gen || e.sender !== wc) return;
    captureStarted = true; // ready; with the mic open unless it said paused (reported again each time it opens)
    const o = info && typeof info === "object" ? (info as { fallback?: unknown; paused?: unknown }) : {};
    micLive = o.paused !== true && micOpen !== false;
    if (micLive) micFallback = o.fallback === true;
    armWatchdog();
    emit();
  };
  const onFailed = (e: Electron.IpcMainEvent, reason: unknown, _msg: unknown) => {
    if (myGen !== gen || e.sender !== wc) return;
    const r = reason === "no-device" || reason === "denied" ? reason : "other";
    fail(micMessage(r));
  };
  ipcMain.on("voice:capture-started", onStarted);
  ipcMain.on("voice:capture-failed", onFailed);
  win.on("closed", () => {
    ipcMain.removeListener("voice:capture-started", onStarted);
    ipcMain.removeListener("voice:capture-failed", onFailed);
    if (myGen === gen) crashed(); // closed by something other than our own stop
  });
  wc.on("render-process-gone", () => {
    if (myGen === gen) crashed();
  });
  wc.once("did-finish-load", () => {
    if (myGen !== gen || win.isDestroyed()) return;
    wc.postMessage("voice:port", null, [port2]);
  });
  wc.once("did-fail-load", () => {
    if (myGen === gen) fail("The microphone window couldn't start.");
  });
  const url = new URL("file:///" + path.join(root, "electron", "voice-capture.html").replace(/\\/g, "/").replace(/^\/+/, ""));
  micOpen = micTarget();
  url.search = `?device=${encodeURIComponent(settings.deviceId)}&label=${encodeURIComponent(settings.deviceLabel)}&mic=${micOpen ? 1 : 0}`;
  void win.loadURL(url.toString()).catch(() => undefined);
}

/* ------------------------------------------------------------ voiceprint */

function crypto() {
  const { safeStorage } = electron();
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s: string) => safeStorage.encryptString(s),
    decrypt: (b: Buffer) => safeStorage.decryptString(b),
  };
}

const voiceprintFile = () => path.join(deps!.dir, VOICEPRINT_FILE);

function settleEnroll(r: EnrollResult): void {
  const done = enrolling;
  enrolling = null;
  done?.(r);
}

function enrolled(vector: number[], seconds: number): void {
  if (!deps || !enrolling) return;
  const file = voiceprintFile();
  const err = saveVoiceprint(vector, crypto(), (b) => {
    fs.mkdirSync(deps!.dir, { recursive: true });
    fs.writeFileSync(file + ".tmp", b);
    fs.renameSync(file + ".tmp", file);
  });
  if (err) return settleEnroll({ ok: false, message: err });
  voiceprint = Float32Array.from(vector);
  toWorker({ type: "set-voiceprint", vector });
  emit(true);
  settleEnroll({ ok: true, seconds });
}

/** Train the voice check: the worker collects up to 40 s of speech and answers with a voiceprint. */
export function enrollVoice(): Promise<EnrollResult> {
  if (!deps || !workerReady || phase() !== "listening") return Promise.resolve({ ok: false, message: "Turn on listening first." });
  if (enrolling) return Promise.resolve({ ok: false, message: "Voice training is already running." });
  try {
    if (!crypto().available()) return Promise.resolve({ ok: false, message: NO_SECURE_STORAGE });
  } catch {
    return Promise.resolve({ ok: false, message: NO_SECURE_STORAGE });
  }
  devLog("enroll", "start");
  // a request or reply window open right now is dropped: the page must not wait for it
  stops++; // and a cloud answer still on its way is dropped too
  deps.onMissed({ followUp: true, at: Date.now() });
  pillEnded();
  return new Promise((resolve) => {
    enrolling = resolve;
    toWorker({ type: "enroll-start" });
  });
}

/** Stop training now and save what was heard (the worker answers with the voiceprint or why not). */
export function finishEnroll(): void {
  if (!enrolling) return;
  devLog("enroll", "finished early");
  toWorker({ type: "enroll-stop" });
}

/** Stop training without saving anything. */
export function cancelEnroll(): void {
  if (!enrolling) return;
  devLog("enroll", "cancelled");
  discardEnroll++;
  toWorker({ type: "enroll-stop" });
  settleEnroll({ ok: false, message: "Voice training was cancelled." });
}

/** Forget the voiceprint: anyone can give commands again, from the next request on. */
export function deleteVoiceprint(): void {
  if (!deps) return;
  try {
    removeVoiceprintFile(voiceprintFile());
  } catch {
    // locked file: still forgotten for this session
  }
  voiceprint = null;
  toWorker({ type: "set-voiceprint", vector: null });
  emit(true);
}

/** Bring the processes in line with the settings. */
function evaluate(): void {
  if (!deps) return;
  if (suspended) {
    if (worker) stopEngine();
    emit();
    return;
  }
  const p = phase();
  const want = engineWanted(p, settings);
  if (push.pushing && !push.canPressNow()) cancelPush(true); // locked, asleep or turned off mid-press
  if (want && !worker) startEngine();
  if (!want && worker) stopEngine();
  armMuteTimer();
  syncShortcut();
  syncPush();
  emit();
}

/** The push-to-talk shortcut and its release helper: on while a press could start a request. */
function syncPush(): void {
  const want = !suspended && settings.enabled && settings.pushToTalk && engineWanted(phase(), settings) ? settings.pushToTalkKeys : "";
  if (want !== pushAccel) {
    const { globalShortcut } = electron();
    if (pushAccel && pushRegistered) {
      try {
        globalShortcut.unregister(pushAccel);
      } catch {
        // already gone
      }
    }
    pushAccel = want;
    pushRegistered = true;
    if (want) {
      try {
        pushRegistered = globalShortcut.register(want, () => push.press());
      } catch {
        pushRegistered = false;
      }
    }
  }
  const helperWanted = pushHelperWanted(want, pushRegistered);
  if (helperWanted && !pushKeys && !helperRestart) {
    const k = new PushKeys();
    pushKeys = k;
    k.onExit = () => {
      if (pushKeys !== k) return; // our own stop
      helperDead = true;
      push.helperExited();
      // started again after a moment, a few times a minute; meanwhile every press is a tap
      if (helperRestarts.allow()) {
        helperRestart = setTimeout(() => {
          helperRestart = undefined;
          if (pushKeys !== k) return; // turned off meanwhile
          pushKeys = null;
          k.dispose();
          syncPush();
          emit();
        }, 1000);
        helperRestart.unref?.();
      }
      emit();
    };
    helperDead = !k.start();
  } else if (!helperWanted && pushKeys) {
    const k = pushKeys;
    pushKeys = null;
    helperDead = false;
    if (helperRestart) clearTimeout(helperRestart);
    helperRestart = undefined;
    helperRestarts = new RestartBudget(3, 60_000, () => Date.now());
    k.dispose();
  }
}

function armMuteTimer(): void {
  if (muteTimer) clearTimeout(muteTimer);
  muteTimer = undefined;
  if (settings.enabled && settings.muteUntil > 0) {
    const ms = settings.muteUntil - Date.now();
    // checked at least once a minute against the clock: a sleep in between must not keep the microphone muted past its time
    muteTimer = setTimeout(
      () => {
        if (suspended) return;
        if (settings.muteUntil > Date.now()) return armMuteTimer();
        if (settings.muteUntil > 0) {
          settings = { ...settings, muteUntil: 0 };
          save();
        }
        evaluate();
      },
      Math.max(0, Math.min(ms, 60_000)) + 50,
    );
    muteTimer.unref?.();
  }
}

function syncShortcut(): void {
  const { globalShortcut } = electron();
  const want = settings.enabled;
  if (want && !shortcutOn) {
    try {
      shortcutOn = globalShortcut.register(SHORTCUT, () => {
        const muted = settings.muteUntil === -1 || settings.muteUntil > Date.now();
        muteVoiceListen(muted ? "unmute" : "forever");
      });
    } catch {
      shortcutOn = false;
    }
  } else if (!want && shortcutOn) {
    try {
      globalShortcut.unregister(SHORTCUT);
    } catch {
      // already gone
    }
    shortcutOn = false;
  }
}

async function ensureModels(): Promise<void> {
  if (!deps || !isWindows || suspended || ready() || downloadAbort) return;
  userCancelled = false;
  const abort = new AbortController();
  downloadAbort = abort;
  progress = 0;
  note = "";
  let again = false;
  emit();
  try {
    await downloadModels(modelDir(), PARAKEET_FILES, (f) => {
      const step = progressStep(f);
      if (step === progress) return; // whole-percent steps only: one network chunk is not worth an IPC round
      progress = step;
      emit();
    }, abort.signal);
  } catch (e) {
    if (abort.signal.aborted) {
      const what = afterAbort({ userCancelled, enabled: settings.enabled, suspended });
      if (what === "cancelled") note = "The download was cancelled. Turn listening on again to resume.";
      else if (what === "retry") again = true;
    } else {
      failed = downloadErrorMessage(e);
      failedDownload = true;
    }
  } finally {
    if (downloadAbort === abort) downloadAbort = null;
  }
  if (again) return ensureModels(); // turned off and on again while the old download was winding down
  evaluate();
}

function hookPower(): void {
  if (powerHooked) return;
  powerHooked = true;
  const { powerMonitor } = electron();
  for (const ev of ["lock-screen", "unlock-screen", "suspend", "resume"] as const) {
    powerMonitor.on(ev as "lock-screen", () => {
      power = powerState(power, ev);
      pillLocked(power.screenLocked || power.asleep);
      evaluate();
    });
  }
}

/** Never throws: a broken voice setup must not stop the rest of the host from registering. */
export function initVoiceListen(d: Deps): void {
  deps = d;
  try {
    settings = validVoiceSettings(JSON.parse(fs.readFileSync(path.join(d.dir, FILE), "utf8")));
  } catch {
    settings = validVoiceSettings({});
  }
  try {
    voiceprint = loadVoiceprint(() => (fs.existsSync(path.join(d.dir, VOICEPRINT_FILE)) ? fs.readFileSync(path.join(d.dir, VOICEPRINT_FILE)) : null), crypto());
  } catch {
    voiceprint = null;
  }
  firstWordMs = lastFirstWord(path.join(d.dir, TIMING_FILE));
  try {
    hookPower();
    if (settings.enabled) {
      if (ready()) evaluate();
      else void ensureModels().catch(() => undefined);
    }
    emit(true);
  } catch (e) {
    console.error("voice: init failed", e);
  }
}

export async function setVoiceListenSettings(patch: Partial<VoiceListenSettings>): Promise<VoiceListenStatus> {
  if (!deps) return voiceListenStatus();
  const before = settings;
  settings = nextVoiceSettings(before, patch);
  // Relaxed → Strict: "Allow for this task in this window" grants end at once (spec 2026-12-22-outbound-check-design)
  voiceModeChanged(before.repeatBack, settings.repeatBack);
  const deviceChanged = settings.deviceId !== before.deviceId || settings.deviceLabel !== before.deviceLabel;
  if ((settings.enabled && !before.enabled) || deviceChanged) {
    failed = null;
    failedDownload = false;
    budget = new RestartBudget(3, 60000, () => Date.now());
  }
  if (!settings.enabled) {
    downloadAbort?.abort();
    failed = null;
    failedDownload = false;
    note = "";
  }
  save();
  if (settings.recognition !== before.recognition) sendAudioSetting();
  if (workerReady) for (const msg of settingMessages(before, settings)) toWorker(msg);
  // turned off mid-press: the request is dropped and the mic closes
  if (!settings.enabled || !settings.pushToTalk || (before.wakeWord && !settings.wakeWord) || settings.pushToTalkKeys !== before.pushToTalkKeys) cancelPush(true);
  if (deviceChanged && worker) stopEngine();
  if (settings.showPill !== before.showPill) warmVoicePill(phase() === "listening");
  if (settings.enabled && !ready() && !downloadAbort && failed === null) {
    void ensureModels();
    emit();
  } else {
    evaluate();
  }
  return voiceListenStatus();
}

export function muteVoiceListen(minutes: number | "forever" | "unmute"): void {
  if (!deps) return;
  let until = 0;
  if (minutes === "forever") until = -1;
  else if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) until = Date.now() + Math.min(minutes, 24 * 60) * 60000;
  settings = { ...settings, muteUntil: until };
  save();
  if (until !== 0) cancelPush(true);
  evaluate();
}

/** "Try again" after the model download failed. */
export function retryVoiceDownload(): VoiceListenStatus {
  if (!deps || !settings.enabled || !failedDownload) return voiceListenStatus();
  failed = null;
  failedDownload = false;
  void ensureModels();
  emit();
  return voiceListenStatus();
}

export function cancelVoiceDownload(): void {
  userCancelled = true;
  downloadAbort?.abort();
}

/** The longest reply (4000 characters) takes about 4.5 minutes; past this, "speaking" is assumed stuck. */
const SPEAKING_MAX_MS = 5 * 60_000;
let speakingTimer: NodeJS.Timeout | undefined;

/** `text`: what is being said, so the engine can tell its own voice from the user talking over it. */
export function setVoiceSpeaking(on: boolean, text?: string): void {
  devLog("speaking", String(on));
  speaking = on;
  if (speakingTimer) clearTimeout(speakingTimer);
  speakingTimer = undefined;
  // a page that crashes or reloads mid-sentence never says it stopped: the wake word must not stay ignored
  if (on) {
    speakingTimer = setTimeout(() => setVoiceSpeaking(false), SPEAKING_MAX_MS);
    speakingTimer.unref?.();
  }
  if (workerReady) toWorker({ type: "speaking", on, ...(on && text ? { text: text.slice(0, 4000) } : {}) });
}

export function openVoiceFollowUp(): void {
  devLog("follow-up window", workerReady ? "opened" : "dropped (worker not ready)");
  if (!workerReady || !micTarget()) {
    // muted, locked, restarting or push-to-talk only (the mic is closed): the page must not wait for an answer that can't come
    deps?.onMissed({ followUp: true, at: Date.now() });
    return;
  }
  toWorker({ type: "follow-up" });
  playChime("turn");
}

/** Esc twice, or Stop on the pill: the page ends the speech and the work; nothing more is heard for it. */
export function stopVoice(): void {
  if (!deps) return;
  stops++;
  devLog("stop", "");
  cancelPush(false); // onStop tells the page
  if (workerReady) toWorker({ type: "cancel" });
  deps.onStop();
  pillEnded();
}

/** How long a finished request took (times only, kept on this PC). */
export function recordVoiceTiming(t: VoiceTiming): void {
  if (!deps) return;
  const pillMs = takePillMs();
  const cloud = cloudTimes.take(t.at);
  appendTiming(path.join(deps.dir, TIMING_FILE), {
    ...t,
    ...(pillMs === undefined ? {} : { pillMs }),
    ...(cloud ? { cloudMs: cloud.ms, cloudFellBack: cloud.fellBack } : {}),
  });
  if (t.firstWordMs === undefined) return;
  firstWordMs = t.firstWordMs;
  emit();
}

/** Destroy the window and the worker (quit, or the app window closed). Settings are untouched. */
export function stopVoiceListen(): void {
  suspended = true;
  if (muteTimer) clearTimeout(muteTimer);
  muteTimer = undefined;
  downloadAbort?.abort();
  stopEngine();
  syncPush(); // suspended: the push shortcut and its helper go too
  if (shortcutOn) {
    try {
      electron().globalShortcut.unregister(SHORTCUT);
    } catch {
      // already gone
    }
    shortcutOn = false;
  }
  emit();
}

/** The app window is back: pick up where the settings say we should be. */
export function resumeVoiceListen(): void {
  suspended = false;
  if (!deps || !settings.enabled) return;
  if (ready()) evaluate();
  else void ensureModels();
}
