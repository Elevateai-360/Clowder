/**
 * Three rules for an agent's steps on This PC:
 * - calls from one reply arrive together, but run one after the other, in the order the agent gave them;
 * - Enter isn't pressed after typing that didn't finish. The text isn't there, so Enter would act on
 *   whatever is: run a command in a terminal, send a half-written message;
 * - a step that can't work (no window chosen, a window that's closed) is refused before the approval card,
 *   so the user is never asked about it. So is K or Space on a video: it flips play and pause, so nobody
 *   knows which one it became, and computer_media does it with a checked result.
 */
import type { ToolOutcome } from "../lib/tools";
import { isEnter } from "../lib/voiceRisk";
import { mediaInWindow, type Media } from "./media";

/** Tools that show the agent what is really in the window. */
const LOOKS = new Set(["computer_read", "computer_open"]);

function finished(outcome: ToolOutcome | undefined): boolean {
  return !!outcome && !outcome.isError && !outcome.held && !outcome.denied && !outcome.stopped && !outcome.text.startsWith("Stopped after");
}

export class EnterGuard {
  /** agents (in a thread) whose last typing didn't finish and who haven't looked since */
  private readonly unsure = new Set<string>();

  /** A This PC step ended. No outcome: it threw. */
  ran(who: string, tool: string, outcome: ToolOutcome | undefined): void {
    const ok = finished(outcome);
    if (tool === "computer_type" && !ok) this.unsure.add(who);
    else if (ok && (tool === "computer_type" || LOOKS.has(tool))) this.unsure.delete(who);
  }

  /** What to answer instead of running this step, or null to go on. */
  refuse(who: string, tool: string, input: Record<string, unknown>): ToolOutcome | null {
    if (tool !== "computer_key" || !this.unsure.has(who) || !isEnter(String(input.keys ?? ""))) return null;
    return {
      text: "Your last typing didn't finish, so Enter was NOT pressed: it would have acted on something else. Read the window (computer_read) to see what's really there, then type again.",
      isError: true,
    };
  }
}

/** Keys that play or pause a video. */
const PLAY_KEYS = new Set(["k", " ", "space"]);

/** What This PC's helper has right now. */
export interface ScreenNow {
  /** the window keys go to, 0 when none was chosen */
  target: number;
  /** control numbers from the last read */
  controls: ReadonlySet<number>;
  open: (handle: number) => Promise<boolean>;
  /** the title of the window keys go to, as it is now */
  title?: () => Promise<string>;
  /** what is playing or paused on this PC */
  media?: () => Promise<Media[]>;
}

/** Why this step can't work, as the tool's answer; null when it can be tried. */
export async function cantRun(tool: string, input: Record<string, unknown>, now: ScreenNow): Promise<ToolOutcome | null> {
  const no = (text: string): ToolOutcome => ({ text, isError: true });
  const control = Number(input.control ?? 0);
  // a read without a number reads the window in use, like typing does
  const inUse = tool === "computer_type" || tool === "computer_key" || (tool === "computer_read" && !input.window);
  if (!inUse && (tool === "computer_read" || tool === "computer_focus")) {
    if (await now.open(Number(input.window))) return null;
    return no(`There's no open window ${input.window}. Numbers from earlier messages go out of date when a window closes: list the windows (computer_windows) and use a number from there, or start the app with computer_open.`);
  }
  if (tool === "computer_click" || (tool === "computer_type" && control)) {
    return now.controls.has(control) ? null : no(`There's no control [${input.control}] from your last read. Read the window (computer_read) and use a number from there.`);
  }
  if (!inUse) return null;
  const nothing = tool === "computer_key" ? "Nothing was pressed." : tool === "computer_read" ? "Nothing was read." : "Nothing was typed.";
  if (!now.target) return no(`No window is chosen yet. ${nothing} Open the app (computer_open), or list the windows (computer_windows) and read or focus one, then do this again.`);
  if (!(await now.open(now.target))) return no(`The window you were using is closed. ${nothing} List the windows (computer_windows) or open the app again (computer_open).`);
  if (!PLAY_KEYS.has(String((tool === "computer_key" ? input.keys : input.text) ?? "").toLowerCase())) return null;
  // can't tell what is playing: the key still works
  const video = await Promise.all([now.title?.(), now.media?.()]).then(([title, all]) => mediaInWindow(all ?? [], title ?? ""), () => undefined);
  return video ? no(`${nothing} That key flips play and pause, so you couldn't tell the user which one it did. "${video.title}" is ${video.status.toLowerCase()} now: use computer_media with "pause" or "play", which checks the result.`) : null;
}

/**
 * The window to read instead of a closed one: the one this run opened, when it's still open. Agents send a read
 * with a guessed number in the same reply as computer_open; a read only looks, so nothing else is redirected.
 */
export async function readInstead(tool: string, input: Record<string, unknown>, now: ScreenNow, opened: number): Promise<number | null> {
  const asked = Number(input.window ?? 0);
  if (tool !== "computer_read" || !asked || !opened || asked === opened) return null;
  if (await now.open(asked)) return null;
  return (await now.open(opened)) ? opened : null;
}

const tails = new Map<string, Promise<unknown>>();

/** Run this after the run's earlier steps on This PC have ended, however they ended. */
export function inOrder<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const next = (tails.get(runId) ?? Promise.resolve()).then(fn);
  const tail = next.catch(() => undefined).then(() => {
    if (tails.get(runId) === tail) tails.delete(runId);
  });
  tails.set(runId, tail);
  return next;
}

type Prepared = { input: Record<string, unknown> } | { refuse: ToolOutcome };

/**
 * A tool's `prepare` (the screen_* tools look up the control under their point), run before the approval card so the
 * card, the risk check and the audit log name what is really there. A refusal answers in the tool's place: `refuse`
 * audits it and nobody is asked about it. A prepare that throws is a refusal.
 */
export async function prepareStep(
  tool: { prepare?: (input: Record<string, unknown>) => Promise<Prepared> },
  input: Record<string, unknown>,
  refuse: (why: string) => void,
): Promise<Prepared> {
  if (!tool.prepare) return { input };
  let r: Prepared;
  try {
    r = await tool.prepare(input);
  } catch (e) {
    r = { refuse: { text: e instanceof Error ? e.message : String(e), isError: true } };
  }
  if ("refuse" in r) refuse(r.refuse.text);
  return r;
}

/**
 * The input without what only prepare may set (`_at`, the control under the point): a model that sends its own is
 * never shown on a card or in the audit log, even on a path refused before prepare runs.
 */
export function unprepared(tool: { prepare?: unknown }, input: Record<string, unknown>): Record<string, unknown> {
  if (!tool.prepare || !("_at" in input)) return input;
  const { _at: _forged, ...rest } = input;
  return rest;
}
