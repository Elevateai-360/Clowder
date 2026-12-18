// Silero cuts a speech piece close to where it thinks speech starts, so the first sound of a word
// goes missing ("open invoice" became "put in voice"). Each piece is rebuilt from the recent audio
// with a margin on both sides.

/** 250 ms before a piece and 150 ms after it, at 16 kHz. */
export const PAD_BEFORE = 4000;
export const PAD_AFTER = 2400;

/** The last `capacity` samples heard, addressed by their index since the last reset. */
export class AudioHistory {
  private buf: Float32Array;
  private total = 0; // samples pushed since the last reset
  private lastEnd = 0; // end (exclusive) of the last piece handed out: the next never repeats it

  constructor(private capacity: number) {
    this.buf = new Float32Array(capacity);
  }

  push(frame: Float32Array): void {
    for (let i = 0; i < frame.length; i++) this.buf[(this.total + i) % this.capacity] = frame[i]!;
    this.total += frame.length;
  }

  /** The piece at `start` (`length` samples) with its margins, clipped to what is still held. */
  padded(start: number, length: number, before = PAD_BEFORE, after = PAD_AFTER): Float32Array {
    const from = Math.max(start - before, 0, this.total - this.capacity, this.lastEnd);
    const to = Math.min(start + length + after, this.total);
    if (to <= from) return new Float32Array(0);
    const out = new Float32Array(to - from);
    for (let i = from; i < to; i++) out[i - from] = this.buf[i % this.capacity]!;
    this.lastEnd = to;
    return out;
  }

  reset(): void {
    this.total = 0;
    this.lastEnd = 0;
  }
}
