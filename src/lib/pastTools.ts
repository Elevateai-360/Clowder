/**
 * An agent's past tool calls, sent back to the model as real tool calls.
 *
 * A past reply's text alone ("I checked, it's 22°C") teaches a model that answers are written without
 * checking: after one such reply DeepSeek made up the weather and the news, and said it had typed into
 * Notepad. A note in words ("you used browser_open") didn't help; calls in the provider's own form did.
 */
import type { ChatTurn } from "./llm";
import { validateInput, type ClientTool } from "./tools";
import type { ToolActivity } from "../types";
import { clipOutside } from "./outsideData";

export interface PastCall {
  name: string;
  /** the short summary shown in the chat */
  detail?: string;
  /** what it was called with, when that was kept */
  input?: Record<string, unknown>;
  result: string;
  /** a call from Claude's computer toolset, sent back as that call while the toolset is on */
  toolset?: { member: string; input: Record<string, unknown> };
}

/** kept per turn, before the ones that can't be shown are left out */
export const MAX_CALLS = 12;
/** sent per turn: enough to show the work was really done. All of them made up half of a long voice request */
const MAX_SHOWN = 3;
const MAX_DETAIL = 120;
const MAX_RESULT = 100;
const MAX_INPUT = 2000;
/** every provider takes these; a web search name or an odd MCP name may not be */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** An agent used a window number from an hour before, when that window had long closed. */
const OLD_SCREEN = "(Earlier; numbers are out of date, list the windows again.) ";

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function resultOf(t: ToolActivity): string {
  if (t.status === "denied") return "Not allowed, so it didn't run.";
  if (t.status === "held") return "Not run: the user took over the screen.";
  if (t.status === "stopped") return "Stopped by the user.";
  const old = (t.name.startsWith("computer_") || t.name.startsWith("screen_")) && t.result ? OLD_SCREEN : "";
  // a wrapped result keeps its whole <outside-data> wrapper when cut (src/lib/outsideData.ts)
  return (old + clipOutside(t.result ?? "", MAX_RESULT)) || (t.status === "done" ? "Done." : "Failed.");
}

export function pastCalls(tools: ToolActivity[] | undefined): PastCall[] {
  return (tools ?? [])
    .filter((t) => NAME.test(t.name))
    .slice(-MAX_CALLS)
    .map((t) => ({
      name: t.name,
      ...(t.detail ? { detail: clip(t.detail, MAX_DETAIL) } : {}),
      ...(t.input ? { input: t.input } : {}),
      ...(t.toolset && t.input ? { toolset: t.toolset } : {}),
      result: resultOf(t),
    }));
}

/** Nine letters and digits: the only form Mistral takes. The same on every request, so the prompt cache holds. */
const callId = (turn: number, call: number) => `p${String(turn % 1e5).padStart(5, "0")}${String(call).padStart(3, "0")}`;

/**
 * The input to keep with a tool call, or undefined to keep none. Not a long one, and not typed text the
 * chat doesn't already show in full: it could be a password.
 */
export function keptInput(name: string, input: Record<string, unknown>, detail: string | undefined): Record<string, unknown> | undefined {
  if (/_type$/.test(name) && !detail?.includes(String(input.text))) return undefined;
  return JSON.stringify(input).length <= MAX_INPUT ? input : undefined;
}

/**
 * The input to show for a past call, or null when it isn't known. Models copy what they see, so a call is
 * only shown with a correct input. Calls from before inputs were kept have just their summary, which is
 * the input itself for a web address.
 */
function inputOf(call: PastCall, tools: ClientTool[]): Record<string, unknown> | null {
  const tool = tools.find((t) => t.name === call.name);
  if (!tool) return null;
  const input = call.input ?? (call.detail && tool.schema.required.join() === "url" ? { url: call.detail } : {});
  return validateInput(tool, input) ? null : input;
}

/** The same call made again right away (reading a page until it has loaded) counts once, with its last result. */
function distinct(calls: { id: string; name: string; input: Record<string, unknown>; result: string; toolset?: true }[]) {
  const same = (a: (typeof calls)[number], b?: (typeof calls)[number]) => a.name === b?.name && JSON.stringify(a.input) === JSON.stringify(b.input);
  return calls.filter((c, i) => !same(c, calls[i + 1]));
}

/**
 * Each turn with its last few calls ready to send; none when `on` is false (no tools in this request, or the provider refused them).
 * `toolset`: Claude's computer toolset is declared, so its calls go back as its members (`toolset: true`, sent with
 * toolset_name); without it they go back as the screen_* calls they ran as, when those are offered.
 */
export function withCalls(turns: ChatTurn[], tools: ClientTool[], on: boolean, toolset = false) {
  return turns.map((t, turn) => ({
    role: t.role,
    content: t.content,
    calls: on
      ? distinct(
          (t.calls ?? []).flatMap((c, i) => {
            if (toolset && c.toolset) return [{ id: callId(turn, i), name: c.toolset.member, input: c.toolset.input, result: c.result, toolset: true as const }];
            const input = inputOf(c, tools);
            return input ? [{ id: callId(turn, i), name: c.name, input, result: c.result }] : [];
          }),
        ).slice(-MAX_SHOWN)
      : [],
  }));
}
