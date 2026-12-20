// Voice risk judge, the deciding part (spec docs/superpowers/specs/2026-12-19-voice-risk-judge-design.md): for a
// "Hey Chief" step words can't settle (src/lib/voiceRisk.ts unclearCase), ask a fast model with a 2.5 s limit
// whether it sends or commits. Only a clear low score lets the step go ahead; anything else asks, as without it.
// The real model call, settings and window view are passed in (engine.ts hostRiskDeps), so this is checked alone.
import { judgePrompt, parseRisk, RISK_GO, RISK_LIMIT_MS, showBreaks, type JudgeModel, type JudgeView, type RiskJudgeReq } from "../lib/riskJudge";
import { commandRisk, isShellWindow, unclearCase, type ConfirmCategory, type UnclearCase } from "../lib/voiceRisk";
import type { RepeatBack } from "../lib/voiceListen";

export interface RiskVerdict {
  go: boolean;
  score: number | null;
  why: string;
  reason: "scored" | "timeout" | "failed";
  /** the step in one line, as the judge and the audit log see it */
  action: string;
  input: number;
  output: number;
}

export interface RiskDeps {
  /** Settings → Voice "Check unclear steps with a fast model", read on every step */
  enabled(): boolean;
  /**
   * what the window held at the last read and was typed since; null when that read is gone or spoiled. `screen`: a
   * click or drag at a point in the working window (PC vision mode), described in words only, never a picture.
   */
  view(c: UnclearCase, control?: number, screen?: boolean): JudgeView | null;
  ask(m: JudgeModel, system: string, prompt: string, signal: AbortSignal): Promise<{ text: string; input: number; output: number }>;
}

/** PC vision mode's steps at a point in the working window */
const isScreenStep = (tool: string) => tool.startsWith("screen_");
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/**
 * Typed text for the judge: short text whole; long text its start and the part around the last line break, so a
 * break late in a long message is never cut off. Always says how many line breaks there are.
 */
function typedText(text: string): string {
  const flat = text.replace(/\r\n/g, "\n");
  const breaks = (flat.match(/[\r\n]/g) ?? []).length;
  let shown = showBreaks(flat);
  if (shown.length > 200) {
    const last = shown.lastIndexOf("⏎");
    shown = last > 120 ? `${shown.slice(0, 80)}…${shown.slice(Math.max(80, last - 60), last + 40)}` : cut(shown, 200);
  }
  return `"${shown}" (${breaks} line break${breaks === 1 ? "" : "s"}; each presses Enter)`;
}

/** The step in one line: `Enter in "…"`, `Type "…⏎…" (1 line break; …) into [2] Edit "Search"`, `Click [4] Button`. */
function actionLine(c: UnclearCase, control: number | undefined, preview: string | undefined, view: JudgeView, what: string): string {
  // at a point: the summary itself (the control's name if the hit test found one, the model's words, where)
  const [tool = "", ...rest] = what.trim().split(/\s+/);
  if (isScreenStep(tool)) {
    const step = rest.join(" ");
    return step.charAt(0).toUpperCase() + step.slice(1);
  }
  const line = control ? view.lines.find((l) => l.startsWith(`[${control}]`)) : undefined;
  if (c === "enter") return `Enter in "${view.title}"`;
  if (c === "newline") return `Type ${typedText(preview ?? "")} into ${line ?? (control ? `[${control}]` : `"${view.title}"`)}`;
  return `Click ${line ?? `[${control ?? "?"}]`}`;
}

/** What permit() does after the judge: a stopped run stops (never a card after Stop), else go ahead or ask. */
export function riskOutcome(v: RiskVerdict | null, aborted: boolean): "go" | "ask" | "stop" {
  if (aborted) return "stop";
  return v?.go ? "go" : "ask";
}

/**
 * Relaxed: the judge is an extra look, not a gate (spec 2026-12-19-voice-approval-modes). Only a scored "this pays or
 * deletes" asks; a judge that is off, can't see, times out or fails lets the step run, as Relaxed does without it.
 */
export function relaxedOutcome(v: RiskVerdict | null, aborted: boolean): "go" | "ask" | "stop" {
  if (aborted) return "stop";
  return v?.reason === "scored" && !v.go ? "ask" : "go";
}

/** What a Relaxed card is about: the judge was asked about paying or deleting, and its reason says which. */
export function relaxedCategory(v: RiskVerdict): Extract<ConfirmCategory, "pay" | "delete"> {
  return /\b(pay|pays|paid|buy|buys|purchas\w*|orders?|checks? out|checkout|charges?|subscri\w*|book\w*)\b/i.test(v.why) ? "pay" : "delete";
}

export async function riskCheck(
  /** `granted`: a screen_* step under "Allow for this task in this window", checked in typed runs too */
  o: { voice?: "chief" | "teammate"; granted?: boolean; key: string; what: string; preview?: string; judge?: RiskJudgeReq; control?: number; mode?: RepeatBack; signal?: AbortSignal },
  deps: RiskDeps,
): Promise<RiskVerdict | null> {
  if ((!o.voice && !o.granted) || !o.judge || o.signal?.aborted) return null;
  const c = unclearCase(o.key, o.what, o.preview);
  if (!c || !deps.enabled()) return null;
  const screen = isScreenStep(o.what.trim().split(/\s+/)[0] ?? "");
  const view = deps.view(c, o.control, screen);
  if (!view) return null;
  // a terminal runs what Enter sends (Strict asks; Relaxed has the judge look for a delete or a payment); and an
  // Enter straight after a read leaves the caret's box unknown
  const relaxed = o.mode === "relaxed";
  if (isShellWindow(view.title) && !relaxed) return null;
  if (c === "enter" && view.typed.length === 0) return null;
  const action = actionLine(c, o.control, o.preview, view, o.what);
  // Relaxed, a terminal: a command that deletes or pays asks by its words, whatever the model would say or if it can't
  if (relaxed && isShellWindow(view.title)) {
    const words = commandRisk([...view.typed.map((t) => t.text), o.preview ?? ""].join("\n"));
    if (words === "delete" || words === "pay")
      return { go: false, score: 1, why: words === "pay" ? "the command pays" : "the command deletes", reason: "scored", action, input: 0, output: 0 };
  }
  const { system, prompt } = judgePrompt({ request: o.judge.request, view, action, ...(relaxed ? { focus: "pay-delete" as const } : {}) });
  const controller = new AbortController();
  // Stop on the run ends the check at once (no 2.5 s wait)
  const stopped = () => controller.abort();
  o.signal?.addEventListener("abort", stopped, { once: true });
  const stop = new Promise<"timeout">((resolve) => controller.signal.addEventListener("abort", () => resolve("timeout"), { once: true }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  // raced against the limit too, so a call that ignores the signal still gives up on time
  const limit = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, RISK_LIMIT_MS);
  });
  const asking = deps.ask({ connection: o.judge.connection, modelId: o.judge.modelId }, system, prompt, controller.signal).then(
    (r) => r,
    () => "failed" as const,
  );
  try {
    const got = await Promise.race([asking, limit, stop]);
    if (got === "timeout" || controller.signal.aborted) return { go: false, score: null, why: "", reason: "timeout", action, input: 0, output: 0 };
    if (got === "failed") return { go: false, score: null, why: "", reason: "failed", action, input: 0, output: 0 };
    const r = parseRisk(got.text);
    if (!r) return { go: false, score: null, why: "", reason: "failed", action, input: got.input, output: got.output };
    return { go: r.risk < RISK_GO, score: r.risk, why: r.why, reason: "scored", action, input: got.input, output: got.output };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", stopped);
  }
}

/**
 * `Risk check: Enter in "Chat - App" · 0.08 · search box · went ahead`, or `… · timed out · asked`, `… · failed · asked`.
 * `went` is what really happened (Relaxed goes ahead when the judge times out or fails); by default, the verdict's.
 */
export function riskAuditLine(v: RiskVerdict, went: boolean = v.go): string {
  const how = v.reason === "scored" ? `${(v.score ?? 0).toFixed(2)}${v.why ? ` · ${v.why}` : ""}` : v.reason === "timeout" ? "timed out" : "failed";
  return `Risk check: ${v.action} · ${how} · ${went ? "went ahead" : "asked"}`;
}
