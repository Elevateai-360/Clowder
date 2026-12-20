/**
 * Claude's own computer toolset (computer_toolset_20260801), carried out by the screen_* tools.
 *
 * Models trained on the toolset click better with it than with tools we describe ourselves. Its members
 * (screenshot, left_click, scroll, …) are mapped onto screen_look / screen_click / … and computer_type /
 * computer_key, so every action takes the same permission path, refusals and settling as before.
 * Member inputs follow the Computer Use docs; see the header of computerToolset.check.ts.
 */
import type { ClientTool } from "./tools";
import type { ToolImage } from "./llm";

export const TOOLSET_NAME = "computer";

/** Pressing and holding outside one action can't be undone if the next step fails, so they're withheld. */
export const TOOLSET_ENTRY = {
  type: "computer_toolset_20260801",
  configs: { left_mouse_down: { enabled: false }, left_mouse_up: { enabled: false }, hold_key: { enabled: false } },
};

/** The plain screen tools the toolset replaces; screen_click_box stays for the numbered boxes. */
export const TOOLSET_HIDES = ["screen_look", "screen_click", "screen_drag", "screen_move", "screen_scroll", "screen_zoom"];

export const SKIPPED = "Not executed: an earlier computer action in this turn failed.";
export const NOT_HERE = "That action isn't available here.";
export const NO_MODIFIERS = "Holding keys while clicking isn't supported; click without them.";
const NO_POINT = "There's no pointer position yet: give a coordinate.";

const MODELS = /^claude-(opus|sonnet|haiku)-5|^claude-(fable|mythos)-5/;

/** Only Anthropic's own API, and only models that know the toolset; the rest keep the screen_* tools. */
export function canUseComputerToolset(kind: string, modelId: string): boolean {
  return kind === "anthropic" && MODELS.test(modelId);
}

/**
 * Whether the computer being driven is a Mac. The chat runs in the host (Node: process.platform) and in the page
 * (the preload's platform, or the user agent); with neither (checks), false.
 */
export function onMac(
  env: { process?: { platform?: string }; window?: { desktop?: { platform?: string } }; navigator?: { userAgent?: string } } = globalThis as never,
): boolean {
  const node = env.process?.platform;
  if (typeof node === "string" && node !== "browser") return node === "darwin";
  const page = env.window?.desktop?.platform;
  if (typeof page === "string" && page !== "browser") return page === "darwin";
  return /Mac OS X|Macintosh/i.test(env.navigator?.userAgent ?? "");
}

/** Where the pointer was last put in this run: a click without a coordinate goes there. */
export interface ToolsetState {
  last?: { x: number; y: number };
  /** a Mac: the toolset's "super" key is Command there */
  mac?: boolean;
}

type Point = { x: number; y: number };
export type Mapped =
  | { tool: string; input: Record<string, unknown>; point?: Point; repeat?: number }
  | { ok: string; sleepMs?: number }
  | { error: string };

const CLICKS: Record<string, { button: string; count: number }> = {
  left_click: { button: "left", count: 1 },
  right_click: { button: "right", count: 1 },
  middle_click: { button: "middle", count: 1 },
  double_click: { button: "left", count: 2 },
  triple_click: { button: "left", count: 3 },
};
const WITHHELD = new Set(Object.keys(TOOLSET_ENTRY.configs));

function pointOf(v: unknown): Point | null {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return { x: v[0] as number, y: v[1] as number };
}

/** The given coordinate, the last point when there is none, or the error to answer with. */
function aim(input: Record<string, unknown>, key: string, state: ToolsetState, fallback: boolean): Point | { error: string } {
  if (input[key] === undefined || input[key] === null) {
    if (fallback && state.last) return state.last;
    return { error: fallback ? NO_POINT : `Give ${key} as [x, y].` };
  }
  return pointOf(input[key]) ?? { error: `Give ${key} as [x, y] (two numbers, in screenshot pixels).` };
}

/** xdotool names (Page_Down, Prior) as computer_key knows them; the rest is left alone. */
function keyNames(text: string, mac: boolean): string {
  // super is the Windows key here, Command on a Mac (computer_key's names: win / cmd)
  const alias: Record<string, string> = { prior: "pageup", next: "pagedown", kpenter: "enter", super: mac ? "cmd" : "win" };
  if (!/_|(^|\+)(prior|next|super)($|\+)/i.test(text)) return text;
  return text
    .split("+")
    .map((p) => {
      const k = p.length > 1 ? p.replace(/_/g, "").toLowerCase() : p;
      return alias[k] ?? k;
    })
    .join("+");
}

const at = (p: Point) => `${p.x},${p.y}`;
const modifiers = (input: Record<string, unknown>) => typeof input.text === "string" && input.text.trim() !== "";

/** One toolset member as a screen tool call, an answer of its own, or an error. Nothing runs here. */
export function toolsetCall(member: string, input: Record<string, unknown>, state: ToolsetState = {}): Mapped {
  if (WITHHELD.has(member)) return { error: NOT_HERE };
  if (Object.hasOwn(CLICKS, member)) {
    if (modifiers(input)) return { error: NO_MODIFIERS };
    const p = aim(input, "coordinate", state, true);
    if ("error" in p) return p;
    return { tool: "screen_click", input: { x: p.x, y: p.y, ...CLICKS[member]!, target: `(${member} at ${at(p)})` }, point: p };
  }
  switch (member) {
    case "screenshot":
      return { tool: "screen_look", input: {} };
    case "zoom": {
      const r = input.region;
      if (!Array.isArray(r) || r.length !== 4 || !r.every((n) => typeof n === "number" && Number.isFinite(n)) || r[2] <= r[0] || r[3] <= r[1])
        return { error: "Give region as [x0, y0, x1, y1], with x1 > x0 and y1 > y0." };
      const [x0, y0, x1, y1] = r as number[];
      return { tool: "screen_zoom", input: { x: x0, y: y0, w: x1! - x0!, h: y1! - y0! } };
    }
    case "left_click_drag": {
      if (modifiers(input)) return { error: NO_MODIFIERS };
      const from = aim(input, "start_coordinate", state, false);
      if ("error" in from) return from;
      const to = aim(input, "coordinate", state, false);
      if ("error" in to) return to;
      return { tool: "screen_drag", input: { from, to, target: `(${member} at ${at(from)} to ${at(to)})` }, point: to };
    }
    case "mouse_move": {
      const p = aim(input, "coordinate", state, false);
      if ("error" in p) return p;
      return { tool: "screen_move", input: { x: p.x, y: p.y, target: `(${member} at ${at(p)})` }, point: p };
    }
    case "scroll": {
      if (modifiers(input)) return { error: NO_MODIFIERS };
      const direction = input.scroll_direction;
      if (direction !== "up" && direction !== "down" && direction !== "left" && direction !== "right") return { error: 'Give scroll_direction: "up", "down", "left" or "right".' };
      const p = aim(input, "coordinate", state, true);
      if ("error" in p) return p;
      const amount = typeof input.scroll_amount === "number" && Number.isFinite(input.scroll_amount) ? { amount: input.scroll_amount } : {};
      return { tool: "screen_scroll", input: { x: p.x, y: p.y, direction, ...amount, target: `(${member} at ${at(p)})` }, point: p };
    }
    case "type":
      return typeof input.text === "string" ? { tool: "computer_type", input: { text: input.text } } : { error: "Give the text to type." };
    case "key": {
      if (typeof input.text !== "string" || !input.text.trim()) return { error: 'Give the key in text, e.g. "Return" or "ctrl+s".' };
      const repeat = typeof input.repeat === "number" && Number.isFinite(input.repeat) ? Math.min(100, Math.max(1, Math.round(input.repeat))) : 1;
      return { tool: "computer_key", input: { keys: keyNames(input.text, !!state.mac) }, ...(repeat > 1 ? { repeat } : {}) };
    }
    case "wait": {
      const seconds = typeof input.duration === "number" && Number.isFinite(input.duration) ? Math.min(5, Math.max(0, input.duration)) : 1;
      return { ok: "OK", sleepMs: Math.round(seconds * 1000) };
    }
    case "cursor_position":
      return state.last ? { ok: `X=${state.last.x}, Y=${state.last.y}` } : { error: NO_POINT };
    default:
      return { error: `There's no computer action "${member}".` };
  }
}

export type ExecResult = { text: string; isError: boolean; image?: ToolImage; halted?: boolean };

type ResultContent = string | ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: ToolImage["mediaType"]; data: string } })[];

export interface ToolsetResult {
  type: "tool_result";
  tool_use_id: string;
  toolset_name: typeof TOOLSET_NAME;
  content: ResultContent;
  is_error?: true;
}

function result(id: string, text: string, isError: boolean, image?: ToolImage): ToolsetResult {
  return {
    type: "tool_result",
    tool_use_id: id,
    toolset_name: TOOLSET_NAME,
    content: image ? [{ type: "text", text }, { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } }] : text,
    ...(isError ? { is_error: true as const } : {}),
  };
}

const PICTURED = new Set(["screenshot", "zoom"]);

/**
 * A turn's toolset calls, one after another. The first failure (an error, or a step declined, held or
 * stopped) ends the batch: the calls after it are answered without running. Pictures go back only for
 * screenshot, zoom and the last action that produced one, never on an error; the others still settle, their picture just isn't sent.
 */
export async function runToolsetBatch(
  calls: { id: string; name: string; input: unknown }[],
  /** `sent`: the member's input as the model sent it */
  exec: (call: { id: string; member: string; sent: Record<string, unknown>; tool: string; input: Record<string, unknown> }) => Promise<ExecResult>,
  state: ToolsetState,
  signal?: AbortSignal,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void> = wait,
): Promise<ToolsetResult[]> {
  const out: ToolsetResult[] = [];
  /** each result's picture, held back until the batch is done: only the last one (and screenshot's, zoom's) goes */
  const pictures = new Map<number, ToolImage>();
  let failed = false;
  for (const call of calls) {
    if (failed) {
      out.push(result(call.id, SKIPPED, true));
      continue;
    }
    const input = call.input && typeof call.input === "object" ? (call.input as Record<string, unknown>) : {};
    const mapped = toolsetCall(call.name, input, state);
    if ("error" in mapped) {
      failed = true;
      out.push(result(call.id, mapped.error, true));
      continue;
    }
    if ("ok" in mapped) {
      if (mapped.sleepMs) await sleep(mapped.sleepMs, signal);
      out.push(result(call.id, mapped.ok, false));
      continue;
    }
    let done: ExecResult = { text: "", isError: false };
    for (let n = 0; n < (mapped.repeat ?? 1); n++) {
      done = await exec({ id: call.id, member: call.name, sent: input, tool: mapped.tool, input: mapped.input });
      if (done.isError || done.halted) break;
    }
    failed = done.isError || !!done.halted;
    if (!failed && mapped.point) state.last = mapped.point;
    // an error result goes back as text only
    if (!failed && done.image) pictures.set(out.length, done.image);
    out.push(result(call.id, done.text, failed));
  }
  const lastPicture = Math.max(-1, ...pictures.keys());
  for (const [i, image] of pictures) if (i === lastPicture || PICTURED.has(calls[i]!.name)) out[i] = result(out[i]!.tool_use_id, out[i]!.content as string, false, image);
  return out;
}

/** A wait, cut short when the run is stopped. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The toolset has no box numbers; this keeps clicking a numbered box from the screenshot, as screen_click. */
export function clickBoxTool(click: ClientTool): ClientTool {
  const input = (i: Record<string, unknown>) => ({ box: i.box, target: i.target });
  return {
    name: "screen_click_box",
    description: "Click a numbered box from the last screenshot. Its number is the same as computer_read's control number.",
    schema: {
      type: "object",
      properties: { box: { type: "number", description: "A box number from the last screenshot" }, target: { type: "string", description: 'What you\'re aiming at, e.g. "the Save button".' } },
      required: ["box", "target"],
      additionalProperties: false,
    },
    describe: (i) => click.describe(input(i)),
    run: (i, ctx) => click.run(input(i), ctx),
  };
}

/** What the Anthropic loop declares and can run, with the toolset on or off. */
export function toolsetTools(clientTools: ClientTool[], on: boolean): { on: boolean; declared: ClientTool[]; runnable: ClientTool[] } {
  // no screen tools (computer off, or blocked in Permissions): nothing for the toolset to run
  if (!on || !clientTools.some((t) => t.name === "screen_look")) return { on: false, declared: clientTools, runnable: clientTools };
  const click = clientTools.find((t) => t.name === "screen_click");
  const runnable = click ? [...clientTools, clickBoxTool(click)] : clientTools;
  return { on: true, declared: runnable.filter((t) => !TOOLSET_HIDES.includes(t.name)), runnable };
}
