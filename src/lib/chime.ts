/** The two short sounds of "Hey Chief": heard you, and your turn. Made here, so there is no file to load. */
export const CHIME_RATE = 16000;

const NOTES = { wake: [660, 880], turn: [523, 392] } as const;
const SECONDS = 0.17;
const PEAK = 0.16;

/** Two soft notes, the second sliding in over the first. Mono, 16 kHz, silent at both ends. */
export function chime(kind: "wake" | "turn"): Float32Array {
  const n = Math.round(SECONDS * CHIME_RATE);
  const out = new Float32Array(n);
  const [first, second] = NOTES[kind];
  const half = n * 0.4;
  let phase = 0;
  for (let i = 0; i < n; i++) {
    phase += (2 * Math.PI * (i < half ? first : second)) / CHIME_RATE;
    const x = i / (n - 1);
    const level = Math.min(1, x / 0.06) * Math.cos((Math.PI / 2) * x); // quick in, long out
    out[i] = PEAK * level * Math.sin(phase);
  }
  return out;
}
