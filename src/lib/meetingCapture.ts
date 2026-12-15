import { useSyncExternalStore } from "react";
import type { MeetingTrack } from "./meetings";

/** Microphone = You, computer audio = Others, recorded as separate tracks. Two tracks use a lower bitrate so two hours fit in 128 MB. */
export function captureTracks(computerAudio: boolean, microphone: boolean): { source: "computer" | "microphone"; track: MeetingTrack; bitsPerSecond: number }[] {
  const bitsPerSecond = computerAudio && microphone ? 48_000 : 64_000;
  return [
    ...(microphone ? [{ source: "microphone" as const, track: "you" as const, bitsPerSecond }] : []),
    ...(computerAudio ? [{ source: "computer" as const, track: "others" as const, bitsPerSecond }] : []),
  ];
}

type Clip = { done: Promise<void>; end: () => void; abandon: () => void };
/** Ends every clip and waits up to `timeoutMs`. Clips that haven't finished are abandoned, which keeps the audio they already recorded, so the save queue never waits on them. Returns true when it timed out. */
export async function finishClips(clips: Clip[], timeoutMs: number): Promise<boolean> {
  for (const c of clips) c.end();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    Promise.all(clips.map((c) => c.done)).then(() => false),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(true), timeoutMs); }),
  ]);
  clearTimeout(timer);
  if (timedOut) for (const c of clips) c.abandon();
  return timedOut;
}

type CaptureStatus = { id?: string; phase: "idle" | "starting" | "recording" | "stopping"; elapsedMs: number; level: number; error?: string };
let status: CaptureStatus = { phase: "idle", elapsedMs: 0, level: 0 };
const listeners = new Set<() => void>();
const publish = (patch: Partial<CaptureStatus>) => { status = { ...status, ...patch }; for (const fn of listeners) fn(); };
export const captureStatus = () => status;
export function useMeetingCapture() { return useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, captureStatus); }
let stopCurrent: ((reason?: string) => Promise<void>) | undefined;
export const stopMeetingCapture = () => stopCurrent?.() ?? Promise.resolve();

async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()); let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Local capture only produces audio clips. It never transcribes or summarizes. */
export async function startMeetingCapture(id: string, computerAudio: boolean, microphone: boolean): Promise<void> {
  const api = window.desktop?.meetings;
  if (!api || window.desktop?.worker) throw Error("Meeting recording needs the desktop app on this computer.");
  if (status.phase !== "idle") throw Error("Stop the current recording first.");
  if (!computerAudio && !microphone) throw Error("Choose computer audio or microphone.");
  publish({ id, phase: "starting", error: undefined, elapsedMs: 0, level: 0 });
  const streams: MediaStream[] = [];
  let context: AudioContext | undefined, clipTimer: number | undefined, meterTimer: number | undefined;
  let current: Clip[] = [];
  // Indices are assigned in save order, so a skipped empty clip never leaves a gap.
  let saveQueue = Promise.resolve(), savedCount = 0, stopping: Promise<void> | undefined;
  let began = false, first = 0, failure: string | undefined;
  const stop = (reason?: string): Promise<void> => {
    if (stopping) return stopping;
    failure ??= reason;
    publish({ phase: "stopping" });
    window.clearTimeout(clipTimer); window.clearInterval(meterTimer);
    stopping = (async () => {
      try {
        if (await finishClips(current, 5000)) failure ??= "The final audio segment didn't finish cleanly. The audio recorded so far is kept.";
        // Always drain the queue, even after a timeout, so every recorded clip is saved.
        await saveQueue;
      } catch (e) { failure ??= e instanceof Error ? e.message : "Audio could not be saved. Earlier segments are retained."; }
      finally {
        for (const stream of streams) for (const track of stream.getTracks()) track.stop();
        await context?.close().catch(() => undefined);
        if (began) await api.finish(id, !!failure).catch((e) => { failure ??= e instanceof Error ? e.message : "Couldn't finish saving the recording."; });
        await api.captureDone().catch(() => undefined);
        stopCurrent = undefined; publish({ phase: "idle", id: undefined, level: 0, error: failure });
      }
    })();
    return stopping;
  };
  stopCurrent = stop;
  try {
    await api.armCapture(computerAudio);
    const sources: Partial<Record<"computer" | "microphone", MediaStream>> = {};
    if (computerAudio) {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: true });
      streams.push(stream); sources.computer = stream;
      if (!stream.getAudioTracks().length) throw Error("Computer audio wasn't available. Check the audio source or choose microphone only.");
    }
    if (microphone) { const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false }); streams.push(stream); sources.microphone = stream; }
    if (stopping) throw Error("Recording was canceled.");
    context = new AudioContext(); await context.resume();
    // The compressor only feeds the level meter; each input is recorded unmixed.
    const compressor = context.createDynamicsCompressor();
    for (const stream of streams) context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(compressor);
    const tracks = captureTracks(computerAudio, microphone).map((t) => ({ ...t, stream: new MediaStream(sources[t.source]!.getAudioTracks()) }));
    const analyser = context.createAnalyser(); analyser.fftSize = 256; compressor.connect(analyser);
    const meter = new Float32Array(analyser.fftSize);
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mime) throw Error("This app cannot encode meeting audio on this computer.");
    await api.begin(id); began = true; first = performance.now();
    if (stopping) { await api.finish(id, true); throw Error("Recording was canceled."); }
    const recordClip = (track: (typeof tracks)[number], startMs: number) => {
      const chunks: Blob[] = [];
      let endMs = startMs;
      const recorder = new MediaRecorder(track.stream, { mimeType: mime, audioBitsPerSecond: track.bitsPerSecond });
      let resolve!: (blob: Blob | undefined) => void;
      const finished = new Promise<Blob | undefined>((r) => { resolve = r; });
      const now = () => Math.round(performance.now() - first);
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      // Resolving twice is a no-op, so whichever of stop / error / abandon comes first decides the clip.
      const keep = () => { if (endMs === startMs) endMs = now(); const blob = new Blob(chunks, { type: mime }); resolve(blob.size && endMs > startMs ? blob : undefined); };
      recorder.onstop = keep;
      // A failed recorder still keeps the audio it delivered (data arrives every few seconds).
      recorder.onerror = () => { keep(); failure ??= "Audio capture failed. The audio recorded so far is kept."; void stop(failure); };
      // Saves are chained when the clip starts, so clips reach the store in order even if recorders stop out of order.
      saveQueue = saveQueue.then(async () => {
        const blob = await finished;
        if (blob) await api.append(id, savedCount++, startMs, endMs, await base64(blob), mime, track.track);
      });
      void saveQueue.catch((e) => { failure ??= `Audio could not be saved: ${e instanceof Error ? e.message : "unknown error"}. Earlier segments are retained.`; void stop(failure); });
      // A timeslice delivers data every 5 s, so an error or a stuck stop loses at most a few seconds.
      recorder.start(5000);
      return { done: finished.then(() => undefined), end: () => { if (recorder.state !== "inactive") { endMs = now(); recorder.stop(); } }, abandon: keep };
    };
    const startClip = () => {
      const startMs = Math.round(performance.now() - first);
      current = tracks.map((t) => recordClip(t, startMs));
      clipTimer = window.setTimeout(() => {
        if (stopping) return;
        if (performance.now() - first >= 2 * 3600_000) { void stop("The two-hour recording limit was reached. Saved audio is ready for transcription."); return; }
        for (const c of current) c.end();
        startClip();
      }, 60_000);
    };
    for (const stream of streams) for (const track of stream.getAudioTracks()) track.onended = () => { if (!stopping) void stop("The audio source ended. Saved segments are retained."); };
    publish({ phase: "recording" }); startClip();
    meterTimer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(meter);
      const peak = Math.max(...meter.map((v) => Math.abs(v)));
      publish({ elapsedMs: performance.now() - first, level: Math.min(1, peak * 4) });
    }, 500);
    // No video is recorded; only audio tracks feed the encoder.
    for (const stream of streams) for (const track of stream.getVideoTracks()) track.stop();
  } catch (e) {
    failure = e instanceof Error ? e.message : "Couldn't start recording.";
    for (const stream of streams) for (const track of stream.getTracks()) track.stop();
    await stop(failure); throw Error(failure);
  }
}
