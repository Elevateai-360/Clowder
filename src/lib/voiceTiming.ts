/**
 * How long each stage of a "Hey Chief" request took, in ms from when the user stopped speaking.
 * Times only: never what was said. Shared by the page and the main process: no node or electron imports.
 */
export type TimingStage = "firstText" | "firstWord" | "firstTool" | "done";

export interface VoiceTiming {
  /** when the request's text was ready (epoch ms) */
  at: number;
  mode: "relaxed" | "strict";
  model: string;
  stage: "restate" | "act";
  /** end of speech → text ready */
  textMs: number;
  /** → the model's first words */
  firstTextMs?: number;
  /** → the first word spoken aloud */
  firstWordMs?: number;
  firstToolMs?: number;
  doneMs?: number;
  /** wake word → the pill on screen (not from the end of speech) */
  pillMs?: number;
  /** cloud recognition: how long Groq took, and whether this PC's words were used instead */
  cloudMs?: number;
  cloudFellBack?: boolean;
  /** voice head start: the request's held run was committed (same words) or dropped */
  headStart?: "commit" | "drop";
  /** a committed held run: how long before the text was ready it started */
  headLeadMs?: number;
}

const OPTIONAL = ["firstTextMs", "firstWordMs", "firstToolMs", "doneMs", "pillMs"] as const;

export class TimingRun {
  private readonly t: VoiceTiming;

  constructor(
    o: { at: number; textMs: number; mode: VoiceTiming["mode"]; model: string; stage: VoiceTiming["stage"] },
    private readonly now: () => number,
  ) {
    this.t = { ...o };
  }

  /** A stage was reached; only its first time counts. */
  mark(stage: TimingStage): void {
    this.t[`${stage}Ms`] ??= this.now() - this.t.at + this.t.textMs;
  }

  /** The head start's outcome for this request; a committed run also gives how far ahead it started. */
  head(outcome: "commit" | "drop", leadMs?: number): void {
    this.t.headStart = outcome;
    if (outcome === "commit" && leadMs !== undefined) this.t.headLeadMs = leadMs;
    else delete this.t.headLeadMs;
  }

  result(): VoiceTiming {
    return { ...this.t };
  }
}

const ms = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** A timing from the page with only the known fields, or null when it isn't one. */
export function validTiming(raw: unknown): VoiceTiming | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!ms(o.at) || !ms(o.textMs) || typeof o.model !== "string") return null;
  if (o.mode !== "relaxed" && o.mode !== "strict") return null;
  if (o.stage !== "restate" && o.stage !== "act") return null;
  const t: VoiceTiming = { at: o.at, mode: o.mode, model: o.model.slice(0, 120), stage: o.stage, textMs: Math.round(o.textMs) };
  for (const k of OPTIONAL) if (ms(o[k])) t[k] = Math.round(o[k]);
  if (o.headStart === "commit" || o.headStart === "drop") t.headStart = o.headStart;
  if (o.headStart === "commit" && ms(o.headLeadMs)) t.headLeadMs = Math.round(o.headLeadMs);
  return t;
}
