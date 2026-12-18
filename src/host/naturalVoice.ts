/**
 * Natural voice in the main process: the one-time download (Settings → Voice), and the speech worker
 * (a utility process) that makes each piece. The worker starts on first use, closes after 10 minutes
 * unused, and a fresh one starts if it dies. Windows only for now.
 */
import fs from "node:fs";
import path from "node:path";
import { downloadModels, modelsReady } from "./voice/models";
import { SUPERTONIC_FILES } from "./voice/naturalModels";
import type { FromSpeech, ToSpeech } from "./voice/speechQueue";
import type { NaturalVoiceStatus } from "../lib/naturalVoice";

export interface WorkerLike {
  postMessage(m: ToSpeech): void;
  on(ev: "message", cb: (m: FromSpeech) => void): unknown;
  on(ev: "exit", cb: (code: number) => void): unknown;
  kill(): boolean | void;
}

export interface NaturalVoiceDeps {
  dir: string;
  windows: boolean;
  onStatus: (s: NaturalVoiceStatus) => void;
  fork?: () => WorkerLike;
  download?: typeof downloadModels;
  /** whether the files are all present and checked (default: modelsReady) */
  ready?: () => boolean;
  idleMs?: number;
}

export interface Speech {
  samples: Float32Array;
  sampleRate: number;
}

const IDLE_MS = 10 * 60 * 1000;

let deps: NaturalVoiceDeps | null = null;
let status: NaturalVoiceStatus = { state: "missing" };
let download: AbortController | null = null;
let worker: WorkerLike | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (a: Speech) => void; reject: (e: Error) => void }>();
/** the page's id for a piece → ours, so the page can drop one it no longer wants */
const byPage = new Map<number, number>();

function setStatus(s: NaturalVoiceStatus): void {
  status = s;
  deps?.onStatus(s);
}

function defaultFork(): WorkerLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { utilityProcess } = require("electron") as typeof import("electron");
  return utilityProcess.fork(path.join(__dirname, "speech-worker.cjs"), [], { serviceName: "Clowder speech" }) as unknown as WorkerLike;
}

function rejectAll(message: string): void {
  const all = [...pending.values()];
  pending.clear();
  byPage.clear();
  for (const p of all) p.reject(new Error(message));
}

function stopWorker(): void {
  clearTimeout(idle);
  idle = undefined;
  const w = worker;
  worker = null;
  if (w) {
    try {
      w.kill();
    } catch {
      /* already gone */
    }
  }
}

function armIdle(): void {
  clearTimeout(idle);
  if (pending.size || !worker) return;
  idle = setTimeout(stopWorker, deps?.idleMs ?? IDLE_MS);
  idle.unref?.();
}

function ensureWorker(): WorkerLike {
  if (worker) return worker;
  const d = deps!;
  const w = (d.fork ?? defaultFork)();
  worker = w;
  w.on("message", (m: FromSpeech) => {
    if (worker !== w || !m) return;
    if (m.type === "audio" || m.type === "failed") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === "audio") p.resolve({ samples: m.samples, sampleRate: m.sampleRate });
      else p.reject(new Error(m.message));
      armIdle();
    } else if (m.type === "error") {
      console.warn("[natural voice] speech worker failed to start:", m.message);
      stopWorker();
      rejectAll(m.message);
    }
  });
  w.on("exit", () => {
    if (worker !== w) return;
    worker = null;
    clearTimeout(idle);
    rejectAll("The speech worker stopped.");
  });
  w.postMessage({ type: "init", dir: d.dir });
  return w;
}

export function initNaturalVoice(d: NaturalVoiceDeps): void {
  download?.abort();
  download = null;
  stopWorker();
  rejectAll("Restarted.");
  deps = d;
  const ready = d.ready ?? (() => modelsReady(d.dir, SUPERTONIC_FILES));
  status = d.windows && ready() ? { state: "ready" } : { state: "missing" };
}

export function naturalVoiceStatus(): NaturalVoiceStatus {
  return status;
}

export function downloadNaturalVoice(): void {
  const d = deps;
  if (!d || !d.windows || download || status.state === "ready") return;
  const ctl = new AbortController();
  download = ctl;
  setStatus({ state: "downloading", fraction: 0 });
  const ready = d.ready ?? (() => modelsReady(d.dir, SUPERTONIC_FILES));
  (d.download ?? downloadModels)(
    d.dir,
    SUPERTONIC_FILES,
    (fraction) => {
      if (download === ctl && fraction < 1) setStatus({ state: "downloading", fraction });
    },
    ctl.signal,
  ).then(
    () => {
      if (download !== ctl) return;
      download = null;
      setStatus(ready() ? { state: "ready" } : { state: "failed", message: "The download didn't finish. Try again." });
    },
    (e: unknown) => {
      if (download !== ctl) return;
      download = null;
      if (ctl.signal.aborted || (e instanceof Error && e.name === "AbortError")) setStatus({ state: "missing" });
      else setStatus({ state: "failed", message: e instanceof Error ? e.message : String(e) });
    },
  );
}

export function cancelNaturalVoice(): void {
  if (!download) return;
  download.abort();
  download = null;
  setStatus({ state: "missing" });
}

export async function removeNaturalVoice(): Promise<void> {
  if (!deps) return;
  download?.abort();
  download = null;
  stopWorker();
  rejectAll("The natural voice was removed.");
  await fs.promises.rm(deps.dir, { recursive: true, force: true });
  setStatus({ state: "missing" });
}

export function sayNatural(text: string, sid: number, pageId?: number): Promise<Speech> {
  if (!deps || status.state !== "ready") return Promise.reject(new Error("The natural voice isn't downloaded."));
  const w = ensureWorker();
  clearTimeout(idle);
  const id = nextId++;
  if (pageId !== undefined) byPage.set(pageId, id);
  const forget = () => {
    if (pageId !== undefined && byPage.get(pageId) === id) byPage.delete(pageId);
  };
  return new Promise<Speech>((resolve, reject) => {
    pending.set(id, {
      resolve: (a) => (forget(), resolve(a)),
      reject: (e) => (forget(), reject(e)),
    });
    w.postMessage({ type: "say", id, text, sid });
  });
}

/** The page no longer wants this piece (its reply was cut short): the worker skips it if it hasn't started. */
export function dropNatural(pageId: number): void {
  const id = byPage.get(pageId);
  if (id === undefined) return;
  byPage.delete(pageId);
  const p = pending.get(id);
  pending.delete(id);
  worker?.postMessage({ type: "cancel", id });
  p?.reject(new Error("Dropped."));
  armIdle();
}

/** Start the speech worker now (on "Hey Chief"), so the model is loaded before the reply is written. */
export function warmNaturalVoice(): void {
  if (!deps || status.state !== "ready" || worker) return;
  ensureWorker();
  armIdle();
}

export function cancelNaturalSpeech(): void {
  worker?.postMessage({ type: "cancel-all" });
  rejectAll("Stopped.");
  armIdle();
}
