import { useSyncExternalStore } from "react";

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
  let current: { recorder: MediaRecorder; done: Promise<void>; end: () => void } | undefined;
  let saveQueue = Promise.resolve(), nextIndex = 0, stopping: Promise<void> | undefined;
  let began = false, first = 0, failure: string | undefined;
  const stop = (reason?: string): Promise<void> => {
    if (stopping) return stopping;
    failure ??= reason;
    publish({ phase: "stopping" });
    window.clearTimeout(clipTimer); window.clearInterval(meterTimer);
    stopping = (async () => {
      try {
        if (current) {
          current.end();
          await Promise.race([current.done, new Promise<never>((_r, reject) => window.setTimeout(() => reject(Error("The final audio segment did not finish. Earlier segments are retained.")), 5000))]);
        }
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
    if (computerAudio) {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: true });
      streams.push(stream);
      if (!stream.getAudioTracks().length) throw Error("Computer audio wasn't available. Check the audio source or choose microphone only.");
    }
    if (microphone) streams.push(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false }));
    if (stopping) throw Error("Recording was canceled.");
    context = new AudioContext(); await context.resume();
    const output = context.createMediaStreamDestination(), compressor = context.createDynamicsCompressor(); compressor.connect(output);
    for (const stream of streams) context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(compressor);
    const analyser = context.createAnalyser(); analyser.fftSize = 256; compressor.connect(analyser);
    const meter = new Float32Array(analyser.fftSize);
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mime) throw Error("This app cannot encode meeting audio on this computer.");
    await api.begin(id); began = true; first = performance.now();
    if (stopping) { await api.finish(id, true); throw Error("Recording was canceled."); }
    const startClip = () => {
      const index = nextIndex++, startMs = Math.round(performance.now() - first), chunks: Blob[] = [];
      let endMs = startMs;
      const recorder = new MediaRecorder(output.stream, { mimeType: mime, audioBitsPerSecond: 64_000 });
      let resolve!: () => void;
      const done = new Promise<void>((r) => { resolve = r; });
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mime });
        if (blob.size && endMs > startMs) {
          saveQueue = saveQueue.then(async () => { await api.append(id, index, startMs, endMs, await base64(blob), mime); });
          void saveQueue.catch((e) => { failure ??= `Audio could not be saved: ${e instanceof Error ? e.message : "unknown error"}. Earlier segments are retained.`; void stop(failure); });
        }
        resolve();
      };
      recorder.onerror = () => { failure = "Audio capture failed. Saved segments are retained."; void stop(failure); };
      current = { recorder, done, end: () => { if (recorder.state !== "inactive") { endMs = Math.round(performance.now() - first); recorder.stop(); } } };
      recorder.start();
      clipTimer = window.setTimeout(() => {
        if (stopping) return;
        if (performance.now() - first >= 2 * 3600_000) { void stop("The two-hour recording limit was reached. Saved audio is ready for transcription."); return; }
        current!.end(); startClip();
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
