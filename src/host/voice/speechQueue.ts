/**
 * The speech worker's queue: makes one piece at a time, in the order asked, and yields between pieces
 * so a cancel sent while one is being made is read before the next starts. No Electron or sherpa imports.
 */

export type ToSpeech =
  | { type: "init"; dir: string }
  | { type: "say"; id: number; text: string; sid: number }
  | { type: "cancel"; id: number }
  | { type: "cancel-all" };

export type FromSpeech =
  | { type: "ready" }
  | { type: "audio"; id: number; samples: Float32Array; sampleRate: number }
  | { type: "failed"; id: number; message: string }
  | { type: "error"; message: string };

export type MakeSpeech = (text: string, sid: number) => { samples: Float32Array; sampleRate: number };

export class SpeechQueue {
  private items: { id: number; text: string; sid: number }[] = [];
  private running = false;

  constructor(
    private make: MakeSpeech,
    private send: (m: FromSpeech) => void,
  ) {}

  add(id: number, text: string, sid: number): void {
    this.items.push({ id, text, sid });
    if (!this.running) {
      this.running = true;
      setImmediate(() => this.next());
    }
  }

  cancel(id: number): void {
    this.items = this.items.filter((i) => i.id !== id);
  }

  cancelAll(): void {
    this.items = [];
  }

  private next(): void {
    const item = this.items.shift();
    if (!item) {
      this.running = false;
      return;
    }
    try {
      const a = this.make(item.text, item.sid);
      this.send({ type: "audio", id: item.id, samples: a.samples, sampleRate: a.sampleRate });
    } catch (e) {
      this.send({ type: "failed", id: item.id, message: e instanceof Error ? e.message : String(e) });
    }
    setImmediate(() => this.next());
  }
}
