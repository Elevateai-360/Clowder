/**
 * Natural voice (Supertonic 3, made on this computer): voice values, status shared by host and page,
 * and splitting text into pieces short enough to make quickly.
 */
import { readySentences } from "./speakEarly";

export const NATURAL_VOICES = 10;
/** The user's pick for the Chief. */
export const DEFAULT_NATURAL = "natural:4";

export type NaturalVoiceStatus =
  | { state: "missing" }
  | { state: "downloading"; fraction: number }
  | { state: "ready" }
  | { state: "failed"; message: string };

/** "natural:4" → speaker id 3; anything else → null. */
export function naturalSid(voice: string | undefined): number | null {
  const m = /^natural:(\d{1,2})$/.exec(voice ?? "");
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= NATURAL_VOICES ? n - 1 : null;
}

export function naturalLabel(n: number): string {
  return `Natural voice ${n}`;
}

/**
 * Cut one over-long sentence: at the last comma that fits (if not too early), else the last space, else hard.
 * The first cut may be shorter (`firstMax`), so the first sound comes sooner.
 */
function cut(sentence: string, max: number, firstMax = max): string[] {
  const out: string[] = [];
  let rest = sentence.trim();
  let limit = Math.min(firstMax, max);
  while (rest.length > limit) {
    const head = rest.slice(0, limit + 1);
    let at = head.lastIndexOf(", ");
    if (at + 1 < limit / 4) at = -1;
    let end: number;
    if (at >= 0) end = at + 1;
    else {
      const sp = head.lastIndexOf(" ");
      end = sp > 0 ? sp : limit;
    }
    out.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
    limit = max;
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Text → pieces of at most `max` characters, split at sentence ends, then commas, then spaces. The very
 * first piece is at most `firstMax` (default `max`): it's made while the listener waits for the first sound.
 */
export function speechPieces(text: string, max = 200, firstMax = max): string[] {
  const out: string[] = [];
  for (const s of readySentences(text, true)) {
    const limit = out.length ? max : firstMax;
    if (s.length <= limit) out.push(s);
    else out.push(...cut(s, max, limit));
  }
  return out.filter((p) => p.length > 0);
}

/** The download, rounded (checked against the pinned files). */
export const NATURAL_MB = 145;

/**
 * When the download first turns Ready, the Chief switches to Natural voice 4 and remembers the voice it had
 * (an earlier remembered voice is kept). Once only (`switched`, a pref), and only with a visible Chief.
 */
export function chiefSwitch(o: {
  status: NaturalVoiceStatus;
  chief?: { voice?: string; voiceBefore?: string };
  switched: boolean;
}): { voice: string; voiceBefore: string } | null {
  if (o.status.state !== "ready" || o.switched || !o.chief) return null;
  const before = o.chief.voiceBefore ?? (naturalSid(o.chief.voice) === null ? o.chief.voice : undefined) ?? "";
  return { voice: DEFAULT_NATURAL, voiceBefore: before };
}

/** After Remove: a Chief on a natural voice gets its remembered voice back. */
export function chiefRestore(chief: { voice?: string; voiceBefore?: string } | undefined): { voice: string; voiceBefore: undefined } | null {
  if (!chief || naturalSid(chief.voice) === null) return null;
  return { voice: chief.voiceBefore ?? "", voiceBefore: undefined };
}

/** Whether the visible Chief speaks with a natural voice (then "Hey Chief" warms the speech maker up). */
export function chiefUsesNatural(bots: { chief?: boolean; hidden?: boolean; voice?: string }[] | undefined): boolean {
  const chief = (bots ?? []).find((b) => b.chief && !b.hidden);
  return naturalSid(chief?.voice) !== null;
}
