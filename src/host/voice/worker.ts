// Utility-process entry for the "Hey Chief" voice engine. The main process sends
// "init" (with the audio MessagePort), then 16 kHz mono frames arrive on that
// port; wake/heard/nothing events go back over the parent port. Voiceprint
// enrolment (enroll-start/enroll-stop) answers with enrolled/enroll-failed.
import { AUDIO_FORMAT_ERROR, FRAME, Pipeline, type Engines, type PipelineEvent } from "./pipeline";
import { createEngines, type EngineDirs } from "./sherpaEngines";
import type { VoiceResult } from "../../lib/voiceCheck";

export type ToWorker =
  | { type: "init"; dirs: EngineDirs; scratch: string; voiceprint?: number[] } // with the audio MessagePort in ports[0]
  /** text: what Chief is saying, so its own voice coming back isn't taken for the user talking over it */
  | { type: "speaking"; on: boolean; text?: string }
  | { type: "follow-up" }
  | { type: "cancel" }
  | { type: "set-voiceprint"; vector: number[] | null }
  | { type: "enroll-start" }
  | { type: "enroll-stop" }
  | { type: "hotwords"; list: string[] }
  /** cloud recognition on: heard carries the request audio */
  | { type: "send-audio"; on: boolean }
  /** "Hey Chief" off: only push-to-talk starts a request */
  | { type: "wake-word"; on: boolean }
  /** talk over Chief: speech while it talks stops it and becomes a request */
  | { type: "barge-in"; on: boolean }
  /** head start: report the words so far at each short pause */
  | { type: "head-start"; on: boolean }
  | { type: "push-start" }
  | { type: "push-end"; hold: boolean };
export type FromWorker =
  | { type: "ready" }
  | { type: "audio" } // once, on the first well-formed audio frame
  | { type: "wake" }
  | { type: "push-listening" }
  | { type: "barge" }
  /** head start: the words so far (wake phrase stripped), seq from 1 per request */
  | { type: "partial"; text: string; seq: number }
  | { type: "heard"; text: string; seconds: number; followUp: boolean; voice: VoiceResult; score: number | null; endedMs: number; wakeConfirmed: boolean; audio?: Float32Array; pushed?: true; barged?: true }
  | { type: "nothing"; followUp: boolean; heard?: string; pushed?: true; barged?: true }
  | { type: "enrolled"; vector: number[]; seconds: number }
  | { type: "enroll-failed"; message: string }
  | { type: "error"; message: string };

interface ParentPort {
  on(event: "message", cb: (e: { data: ToWorker; ports: AudioPort[] }) => void): void;
  postMessage(msg: FromWorker): void;
}
interface AudioPort {
  on(event: "message", cb: (e: { data: unknown }) => void): void;
  start(): void;
}

const parent = (process as unknown as { parentPort: ParentPort }).parentPort;
const send = (m: FromWorker) => parent.postMessage(m);
const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

function toMessage(ev: PipelineEvent): FromWorker {
  if (ev.kind === "wake") return { type: "wake" };
  if (ev.kind === "push-listening") return { type: "push-listening" };
  if (ev.kind === "barge") return { type: "barge" };
  if (ev.kind === "partial") return { type: "partial", text: ev.text, seq: ev.seq };
  if (ev.kind === "heard") return { type: "heard", text: ev.text, seconds: ev.seconds, followUp: ev.followUp, voice: ev.voice, score: ev.score, endedMs: ev.endedMs, wakeConfirmed: ev.wakeConfirmed, ...(ev.audio ? { audio: ev.audio } : {}), ...(ev.pushed ? { pushed: true as const } : {}), ...(ev.barged ? { barged: true as const } : {}) };
  if (ev.kind === "enrolled") return { type: "enrolled", vector: ev.vector, seconds: ev.seconds };
  if (ev.kind === "enroll-failed") return { type: "enroll-failed", message: ev.message };
  return { type: "nothing", followUp: ev.followUp, heard: ev.heard, ...(ev.pushed ? { pushed: true as const } : {}), ...(ev.barged ? { barged: true as const } : {}) };
}

let pipeline: Pipeline | null = null;
let engines: Engines | null = null;

parent.on("message", (e) => {
  const msg = e.data;
  if (msg.type === "init") {
    if (pipeline) return;
    const port = e.ports[0];
    if (!port) {
      send({ type: "error", message: "No audio port." });
      return;
    }
    try {
      engines = createEngines(msg.dirs, msg.scratch);
      pipeline = new Pipeline(engines, () => performance.now());
      if (msg.voiceprint) pipeline.setVoiceprint(Float32Array.from(msg.voiceprint));
    } catch (err) {
      send({ type: "error", message: describe(err) });
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 50); // let the parent receive the message first
      return;
    }
    const p = pipeline;
    let gotAudio = false;
    let badFormat = false;
    port.on("message", (m) => {
      if (!(m.data instanceof Float32Array) || m.data.length !== FRAME) {
        if (!badFormat) {
          badFormat = true;
          send({ type: "error", message: AUDIO_FORMAT_ERROR });
        }
        return;
      }
      if (!gotAudio) {
        gotAudio = true;
        send({ type: "audio" });
      }
      try {
        for (const ev of p.push(m.data)) send(toMessage(ev));
      } catch (err) {
        send({ type: "error", message: describe(err) });
      }
    });
    port.start();
    send({ type: "ready" });
  } else if (msg.type === "speaking") pipeline?.setSpeaking(msg.on, msg.text);
  else if (msg.type === "follow-up") pipeline?.openFollowUp();
  else if (msg.type === "cancel") pipeline?.cancel();
  else if (msg.type === "hotwords") engines?.transcriber.setHotwords?.(msg.list);
  else if (msg.type === "send-audio") pipeline?.setSendAudio(msg.on);
  else if (msg.type === "wake-word") pipeline?.setWakeWord(msg.on);
  else if (msg.type === "barge-in") pipeline?.setBargeIn(msg.on);
  else if (msg.type === "head-start") pipeline?.setHeadStart(msg.on);
  else if (msg.type === "push-start") pipeline?.startPush();
  else if (msg.type === "push-end") pipeline?.endPush(msg.hold);
  else if (msg.type === "set-voiceprint") pipeline?.setVoiceprint(msg.vector ? Float32Array.from(msg.vector) : null);
  else if (msg.type === "enroll-start") pipeline?.startEnroll();
  else if (msg.type === "enroll-stop") {
    if (!pipeline) send({ type: "enroll-failed", message: "Turn on listening first." });
    else {
      try {
        send(toMessage(pipeline.stopEnroll()));
      } catch (err) {
        send({ type: "enroll-failed", message: describe(err) });
      }
    }
  }
});
