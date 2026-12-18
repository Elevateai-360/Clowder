// Utility-process entry for the natural voice. The main process sends "init" with the model folder,
// then "say" for each piece; audio (or failed) goes back per piece. Kept apart from the "Hey Chief"
// listener so making speech never delays listening.
import { SpeechQueue, type FromSpeech, type ToSpeech } from "./speechQueue";
import { createSupertonic } from "./supertonic";

interface ParentPort {
  on(event: "message", cb: (e: { data: ToSpeech }) => void): void;
  postMessage(msg: FromSpeech, transfer?: ArrayBuffer[]): void;
}

const parent = (process as unknown as { parentPort: ParentPort }).parentPort;
const send = (m: FromSpeech) => {
  if (m.type === "audio") parent.postMessage(m, [m.samples.buffer as ArrayBuffer]);
  else parent.postMessage(m);
};

let queue: SpeechQueue | null = null;

parent.on("message", (e) => {
  const msg = e.data;
  if (msg.type === "init") {
    if (queue) return;
    try {
      queue = new SpeechQueue(createSupertonic(msg.dir), send);
      send({ type: "ready" });
    } catch (err) {
      send({ type: "error", message: err instanceof Error ? err.message : String(err) });
      setTimeout(() => process.exit(1), 50);
    }
    return;
  }
  if (!queue) {
    if (msg.type === "say") send({ type: "failed", id: msg.id, message: "Speech isn't ready." });
    return;
  }
  if (msg.type === "say") queue.add(msg.id, msg.text, msg.sid);
  else if (msg.type === "cancel") queue.cancel(msg.id);
  else if (msg.type === "cancel-all") queue.cancelAll();
});
