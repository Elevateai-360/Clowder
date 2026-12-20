// Run: npx esbuild src/lib/computerToolset.check.ts --bundle --platform=node --define:import.meta.env={} --outfile=node_modules/.cache/computerToolset.cjs && node node_modules/.cache/computerToolset.cjs
// Claude's own computer toolset (computer_toolset_20260801), mapped onto the screen_* tools.
// Member inputs, from the Computer Use docs (platform.claude.com …/computer-use-tool.md, fetched 2026-12-20):
//   screenshot {}                                   zoom { region: [x0, y0, x1, y1] }
//   left_click | right_click | middle_click | double_click | triple_click { coordinate?: [x, y], text?: modifiers }
//   left_click_drag { start_coordinate: [x, y], coordinate: [x, y], text?: modifiers }
//   mouse_move { coordinate: [x, y] }   left_mouse_down {}   left_mouse_up {}   cursor_position {} → "X=512, Y=384"
//   scroll { scroll_direction: "up"|"down"|"left"|"right", scroll_amount: number, coordinate?: [x, y], text?: modifiers }
//   type { text }   key { text: "Return"|"ctrl+s", repeat?: 1..100 }   hold_key { text, duration }   wait { duration }
// Every tool_result for a toolset call carries toolset_name "computer"; a batch runs in order and stops at the first failure.
import assert from "node:assert/strict";
import type { ProviderConnection, ToolActivity } from "../types";
import { streamChat, type ChatTurn } from "./llm";
import { pastCalls, withCalls } from "./pastTools";
import {
  NO_MODIFIERS,
  NOT_HERE,
  onMac,
  SKIPPED,
  TOOLSET_ENTRY,
  TOOLSET_HIDES,
  runToolsetBatch,
  toolsetCall,
  canUseComputerToolset,
  type ToolsetState,
} from "./computerToolset";

function gating(): void {
  assert.equal(canUseComputerToolset("anthropic", "claude-opus-5-5"), true);
  assert.equal(canUseComputerToolset("anthropic", "claude-sonnet-5-5"), true);
  assert.equal(canUseComputerToolset("anthropic", "claude-haiku-5-5"), true);
  assert.equal(canUseComputerToolset("anthropic", "claude-fable-5-2"), true);
  assert.equal(canUseComputerToolset("anthropic", "claude-sonnet-4-6"), false);
  assert.equal(canUseComputerToolset("anthropic", "claude-opus-4-8"), false);
  assert.equal(canUseComputerToolset("openrouter", "anthropic/claude-opus-5-5"), false);
  assert.equal(canUseComputerToolset("credits", "claude-opus-5-5"), false);
  assert.deepEqual(TOOLSET_ENTRY, {
    type: "computer_toolset_20260801",
    configs: { left_mouse_down: { enabled: false }, left_mouse_up: { enabled: false }, hold_key: { enabled: false } },
  });
  assert.deepEqual(TOOLSET_HIDES, ["screen_look", "screen_click", "screen_drag", "screen_move", "screen_scroll", "screen_zoom"]);
}

function platforms(): void {
  // the host knows from Node; the page from the preload, else the user agent; neither: not a Mac
  assert.equal(onMac({ process: { platform: "darwin" } }), true);
  assert.equal(onMac({ process: { platform: "win32" }, window: { desktop: { platform: "darwin" } } }), false);
  assert.equal(onMac({ window: { desktop: { platform: "darwin" } } }), true);
  assert.equal(onMac({ window: { desktop: { platform: "win32" } }, navigator: { userAgent: "Macintosh" } }), false);
  assert.equal(onMac({ process: { platform: "browser" }, window: {}, navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)" } }), true);
  assert.equal(onMac({ navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0)" } }), false);
  assert.equal(onMac({}), false);
  assert.equal(typeof onMac(), "boolean");
}

function mapping(): void {
  const s: ToolsetState = {};
  assert.deepEqual(toolsetCall("screenshot", {}, s), { tool: "screen_look", input: {} });
  assert.deepEqual(toolsetCall("left_click", { coordinate: [10, 20] }, s), {
    tool: "screen_click",
    input: { x: 10, y: 20, button: "left", count: 1, target: "(left_click at 10,20)" },
    point: { x: 10, y: 20 },
  });
  assert.deepEqual(toolsetCall("right_click", { coordinate: [1, 2] }, s), {
    tool: "screen_click",
    input: { x: 1, y: 2, button: "right", count: 1, target: "(right_click at 1,2)" },
    point: { x: 1, y: 2 },
  });
  assert.deepEqual((toolsetCall("middle_click", { coordinate: [1, 2] }, s) as { input: object }).input, { x: 1, y: 2, button: "middle", count: 1, target: "(middle_click at 1,2)" });
  assert.deepEqual((toolsetCall("double_click", { coordinate: [1, 2] }, s) as { input: object }).input, { x: 1, y: 2, button: "left", count: 2, target: "(double_click at 1,2)" });
  assert.deepEqual((toolsetCall("triple_click", { coordinate: [1, 2] }, s) as { input: object }).input, { x: 1, y: 2, button: "left", count: 3, target: "(triple_click at 1,2)" });
  assert.deepEqual(toolsetCall("left_click_drag", { start_coordinate: [1, 2], coordinate: [30, 40] }, s), {
    tool: "screen_drag",
    input: { from: { x: 1, y: 2 }, to: { x: 30, y: 40 }, target: "(left_click_drag at 1,2 to 30,40)" },
    point: { x: 30, y: 40 },
  });
  assert.deepEqual(toolsetCall("mouse_move", { coordinate: [5, 6] }, s), { tool: "screen_move", input: { x: 5, y: 6, target: "(mouse_move at 5,6)" }, point: { x: 5, y: 6 } });
  assert.deepEqual(toolsetCall("scroll", { coordinate: [7, 8], scroll_direction: "down", scroll_amount: 5 }, s), {
    tool: "screen_scroll",
    input: { x: 7, y: 8, direction: "down", amount: 5, target: "(scroll at 7,8)" },
    point: { x: 7, y: 8 },
  });
  assert.deepEqual(toolsetCall("zoom", { region: [10, 20, 110, 70] }, s), { tool: "screen_zoom", input: { x: 10, y: 20, w: 100, h: 50 } });
  assert.deepEqual(toolsetCall("type", { text: "hi" }, s), { tool: "computer_type", input: { text: "hi" } });
  assert.deepEqual(toolsetCall("key", { text: "ctrl+s" }, s), { tool: "computer_key", input: { keys: "ctrl+s" } });
  // the docs' xdotool-style names become the ones computer_key knows
  assert.deepEqual(toolsetCall("key", { text: "Page_Down" }, s), { tool: "computer_key", input: { keys: "pagedown" } });
  // super is the Windows key (win), Command on a Mac (cmd)
  assert.deepEqual(toolsetCall("key", { text: "super+e" }, s), { tool: "computer_key", input: { keys: "win+e" } });
  assert.deepEqual(toolsetCall("key", { text: "super+s" }, { mac: true }), { tool: "computer_key", input: { keys: "cmd+s" } });
  assert.deepEqual(toolsetCall("key", { text: "ctrl+Prior" }, s), { tool: "computer_key", input: { keys: "ctrl+pageup" } });
  assert.deepEqual(toolsetCall("key", { text: "shift+Page_Up" }, s), { tool: "computer_key", input: { keys: "shift+pageup" } });
  assert.deepEqual(toolsetCall("key", { text: "Return", repeat: 3 }, s), { tool: "computer_key", input: { keys: "Return" }, repeat: 3 });
  assert.deepEqual(toolsetCall("key", { text: "Tab", repeat: 500 }, s), { tool: "computer_key", input: { keys: "Tab" }, repeat: 100 });
  assert.deepEqual(toolsetCall("wait", { duration: 2 }, s), { ok: "OK", sleepMs: 2000 });
  assert.deepEqual(toolsetCall("wait", { duration: 300 }, s), { ok: "OK", sleepMs: 5000 });

  // the last point: a click or scroll without one uses it, cursor_position reports it
  assert.deepEqual(toolsetCall("cursor_position", {}, {}), { error: "There's no pointer position yet: give a coordinate." });
  assert.deepEqual(toolsetCall("left_click", {}, {}), { error: "There's no pointer position yet: give a coordinate." });
  const at: ToolsetState = { last: { x: 3, y: 4 } };
  assert.deepEqual(toolsetCall("cursor_position", {}, at), { ok: "X=3, Y=4" });
  assert.deepEqual(toolsetCall("left_click", {}, at), { tool: "screen_click", input: { x: 3, y: 4, button: "left", count: 1, target: "(left_click at 3,4)" }, point: { x: 3, y: 4 } });
  assert.deepEqual((toolsetCall("scroll", { scroll_direction: "up", scroll_amount: 2 }, at) as { input: object }).input, { x: 3, y: 4, direction: "up", amount: 2, target: "(scroll at 3,4)" });

  // not supported, withheld or unknown
  for (const m of ["left_click", "double_click", "scroll", "left_click_drag"])
    assert.deepEqual(toolsetCall(m, { coordinate: [1, 1], start_coordinate: [0, 0], scroll_direction: "up", scroll_amount: 1, text: "shift" }, s), { error: NO_MODIFIERS });
  assert.equal(NO_MODIFIERS, "Holding keys while clicking isn't supported; click without them.");
  for (const m of ["hold_key", "left_mouse_down", "left_mouse_up"]) assert.deepEqual(toolsetCall(m, {}, s), { error: NOT_HERE });
  assert.equal(NOT_HERE, "That action isn't available here.");
  assert.ok("error" in toolsetCall("fly", {}, s));
  assert.ok("error" in toolsetCall("toString", { coordinate: [1, 1] }, s), "not a click: only CLICKS' own keys");
  assert.ok("error" in toolsetCall("left_click", { coordinate: [1] }, s));
  assert.ok("error" in toolsetCall("zoom", { region: [10, 10, 5, 20] }, s));
  assert.ok("error" in toolsetCall("type", {}, s));
}

const img = { data: "QUJD", mediaType: "image/jpeg" as const };
const done = (text = "OK") => ({ text, isError: false, image: img });

async function batches(): Promise<void> {
  assert.equal(SKIPPED, "Not executed: an earlier computer action in this turn failed.");
  const ran: string[] = [];
  const state: ToolsetState = {};
  let out = await runToolsetBatch(
    [
      { id: "a", name: "left_click", input: { coordinate: [1, 2] } },
      { id: "b", name: "screenshot", input: {} },
      { id: "c", name: "type", input: { text: "x" } },
      { id: "d", name: "zoom", input: { region: [0, 0, 10, 10] } },
      { id: "e", name: "key", input: { text: "Tab", repeat: 2 } },
    ],
    async (c) => {
      ran.push(`${c.id}:${c.tool}`);
      return done(`ran ${c.tool}`);
    },
    state,
  );
  assert.deepEqual(ran, ["a:screen_click", "b:screen_look", "c:computer_type", "d:screen_zoom", "e:computer_key", "e:computer_key"], "in order; key repeats");
  assert.deepEqual(out.map((r) => r.tool_use_id), ["a", "b", "c", "d", "e"]);
  assert.ok(out.every((r) => r.toolset_name === "computer" && r.type === "tool_result" && !r.is_error));
  // pictures only on screenshot, zoom and the last action
  const hasImage = (r: (typeof out)[number]) => Array.isArray(r.content) && r.content.some((b) => b.type === "image");
  assert.deepEqual(out.map(hasImage), [false, true, false, true, true]);
  assert.equal(out[0]!.content, "ran screen_click");
  assert.deepEqual(state.last, { x: 1, y: 2 });

  // stop at the first failure; a declined or held step counts as one
  // the picture goes on the last action that produced one: a wait after a click leaves it on the click
  out = await runToolsetBatch(
    [
      { id: "a", name: "left_click", input: { coordinate: [1, 2] } },
      { id: "b", name: "mouse_move", input: { coordinate: [3, 3] } },
      { id: "c", name: "wait", input: { duration: 0 } },
    ],
    async (c) => (c.id === "b" ? done() : { text: "OK", isError: false }),
    {},
  );
  assert.deepEqual(out.map(hasImage), [false, true, false]);

  for (const failed of [
    { text: "The window moved since your last look. Look again.", isError: true, image: img },
    { text: "The user declined this action.", isError: false, halted: true },
  ]) {
    ran.length = 0;
    out = await runToolsetBatch(
      [
        { id: "a", name: "mouse_move", input: { coordinate: [9, 9] } },
        { id: "b", name: "left_click", input: { coordinate: [5, 5] } },
        { id: "c", name: "type", input: { text: "x" } },
        { id: "d", name: "hold_key", input: { text: "a", duration: 1 } },
      ],
      async (c) => {
        ran.push(c.id);
        return c.id === "b" ? failed : done();
      },
      state,
    );
    assert.deepEqual(ran, ["a", "b"]);
    assert.deepEqual(out.map((r) => [r.tool_use_id, r.is_error ?? false, typeof r.content === "string" ? r.content : "image"]), [
      ["a", false, "image"],
      ["b", true, failed.text],
      ["c", true, SKIPPED],
      ["d", true, SKIPPED],
    ]);
    assert.ok(out.every((r) => r.toolset_name === "computer"));
    // an error goes back as text only; the picture stays on the last action that worked
    assert.deepEqual(out.map(hasImage), [true, false, false, false]);
    assert.deepEqual(state.last, { x: 9, y: 9 }, "a failed click doesn't move the remembered point");
  }

  // an error from the mapping is a failure too; nothing runs; wait sleeps
  ran.length = 0;
  const slept: number[] = [];
  out = await runToolsetBatch(
    [
      { id: "w", name: "wait", input: { duration: 1 } },
      { id: "p", name: "cursor_position", input: {} },
      { id: "x", name: "left_mouse_down", input: {} },
      { id: "y", name: "screenshot", input: {} },
    ],
    async (c) => {
      ran.push(c.id);
      return done();
    },
    {},
    undefined,
    async (ms) => void slept.push(ms),
  );
  assert.deepEqual(ran, []);
  assert.deepEqual(slept, [1000]);
  assert.deepEqual(out.map((r) => [r.content, r.is_error ?? false]), [
    ["OK", false],
    ["There's no pointer position yet: give a coordinate.", true],
    [SKIPPED, true],
    [SKIPPED, true],
  ]);
  // a wait ends when the run is stopped
  const stop = new AbortController();
  const began = Date.now();
  setTimeout(() => stop.abort(), 50);
  out = await runToolsetBatch([{ id: "w", name: "wait", input: { duration: 5 } }], async () => done(), {}, stop.signal);
  assert.ok(Date.now() - began < 1000, "stopped early");
  assert.equal(out[0]!.content, "OK");
}

/* ------------------------------------------------------- the Anthropic loop */

const spec = (name: string, required: string[] = [], onRun?: (input: Record<string, unknown>) => void, image = false) => ({
  name,
  description: name,
  schema: { type: "object" as const, properties: Object.fromEntries(required.map((k) => [k, { type: k === "target" || k === "text" || k === "keys" || k === "url" ? "string" : "number" }])), required },
  describe: (i: Record<string, unknown>) => `${name} ${JSON.stringify(i)}`,
  run: async (i: Record<string, unknown>) => {
    onRun?.(i);
    return { text: `${name} done`, ...(image ? { image: img } : {}) };
  },
});
const order: string[] = [];
const log = (name: string) => (i: Record<string, unknown>) => order.push(`${name} ${JSON.stringify(i)}`);
const offered = [
  spec("screen_look", [], log("screen_look"), true),
  spec("screen_click", ["target"], log("screen_click"), true),
  spec("screen_drag", ["from", "to", "target"], log("screen_drag"), true),
  spec("screen_move", ["x", "y", "target"], log("screen_move"), true),
  spec("screen_scroll", ["x", "y", "target"], log("screen_scroll"), true),
  spec("screen_zoom", ["x", "y", "w", "h"], log("screen_zoom"), true),
  spec("computer_type", ["text"], log("computer_type")),
  spec("computer_key", ["keys"], log("computer_key")),
  spec("browser_open", ["url"], log("browser_open")),
];

const sent: any[] = [];
let replies: (() => Response)[] = [];
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  sent.push(JSON.parse(String(init.body)));
  return replies.shift()!();
}) as typeof fetch;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = { getItem: () => null };
const sse = (...events: object[]) => () =>
  new Response(events.map((e) => `event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const start = { type: "message_start", message: { id: "1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } };
const use = (index: number, id: string, name: string, input: object, toolset: boolean) => [
  { type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {}, ...(toolset ? { toolset_name: "computer" } : {}) } },
  { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
  { type: "content_block_stop", index },
];
const end = (reason: string) => [{ type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 1 } }, { type: "message_stop" }];
const ok = sse(start, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } }, { type: "content_block_stop", index: 0 }, ...end("end_turn"));

const run = (modelId: string, turns: ChatTurn[] = [{ role: "user", content: "go" }], onTool?: (a: ToolActivity) => void) => {
  sent.length = 0;
  order.length = 0;
  return streamChat({
    connection: { id: "c", kind: "anthropic", name: "Anthropic", baseUrl: "https://x.test", models: [], enabled: true, hasKey: true } as unknown as ProviderConnection,
    modelId,
    system: "s",
    turns,
    thinking: "auto",
    signal: new AbortController().signal,
    onText: () => undefined,
    tools: { client: offered as any, serverWeb: false },
    toolContext: { botId: "b", threadId: "t", signal: new AbortController().signal, requestApproval: async () => false } as any,
    ...(onTool ? { onTool } : {}),
  });
};

async function loop(): Promise<void> {
  // a model without the toolset keeps the screen_* tools
  replies = [ok];
  await run("claude-sonnet-4-6");
  let names = sent[0].tools.map((t: any) => t.name ?? t.type);
  assert.ok(names.includes("screen_click") && !names.includes("computer_toolset_20260801") && !names.includes("screen_click_box"));

  // with it: the toolset entry, no screen_*, a box click, the rest unchanged
  const activity: ToolActivity[] = [];
  replies = [
    sse(
      start,
      ...use(0, "u1", "browser_open", { url: "a.test" }, false),
      ...use(1, "u2", "screenshot", {}, true),
      ...use(2, "u3", "left_click", { coordinate: [10, 20] }, true),
      ...end("tool_use"),
    ),
    ok,
  ];
  await run("claude-opus-5-5", undefined, (a) => activity.push(a));
  names = sent[0].tools.map((t: any) => t.name ?? t.type);
  assert.ok(names.includes("computer_toolset_20260801"));
  assert.deepEqual(sent[0].tools.find((t: any) => t.type === "computer_toolset_20260801"), TOOLSET_ENTRY);
  for (const hidden of TOOLSET_HIDES) assert.ok(!names.includes(hidden), hidden);
  assert.ok(names.includes("screen_click_box") && names.includes("computer_type") && names.includes("computer_key") && names.includes("browser_open"));
  const box = sent[0].tools.find((t: any) => t.name === "screen_click_box");
  assert.deepEqual(box.input_schema.required, ["box", "target"]);
  // toolset calls first, in order; the other calls after
  assert.deepEqual(order, ['screen_look {}', 'screen_click {"x":10,"y":20,"button":"left","count":1,"target":"(left_click at 10,20)"}', 'browser_open {"url":"a.test"}']);
  const assistant = sent[1].messages.at(-2);
  assert.deepEqual(assistant.content.map((b: any) => b.toolset_name ?? null), [null, "computer", "computer"], "the reply goes back as the model sent it");
  const results = sent[1].messages.at(-1);
  assert.equal(results.role, "user");
  assert.deepEqual(results.content.map((r: any) => [r.tool_use_id, r.toolset_name ?? null]), [["u1", null], ["u2", "computer"], ["u3", "computer"]]);
  assert.equal(results.content[0].content, "browser_open done");
  assert.ok(results.content[1].content.some((b: any) => b.type === "image"), "screenshot keeps its picture");
  assert.ok(results.content[2].content.some((b: any) => b.type === "image"), "the last action keeps its picture");
  // the chat keeps the toolset call, to send back later
  const click = activity.filter((a) => a.id === "u3");
  assert.ok(click.some((a) => a.name === "screen_click" && a.toolset?.member === "left_click" && JSON.stringify(a.toolset.input) === '{"coordinate":[10,20]}'));

  // a box click runs screen_click with the box
  replies = [sse(start, ...use(0, "u4", "screen_click_box", { box: 12, target: "Save" }, false), ...end("tool_use")), ok];
  await run("claude-opus-5-5");
  assert.deepEqual(order, ['screen_click {"box":12,"target":"Save"}']);

  // replaying earlier turns: a toolset call goes back as one (both halves), or as its screen_* call without the toolset
  const tools: ToolActivity[] = [
    { id: "x1", name: "screen_click", status: "done", input: { x: 10, y: 20, button: "left", count: 1, target: "(left_click at 10,20)" }, toolset: { member: "left_click", input: { coordinate: [10, 20] } }, result: "Clicked" },
  ];
  const past: ChatTurn[] = [{ role: "user", content: "go" }, { role: "assistant", content: "clicked", calls: pastCalls(tools) }, { role: "user", content: "again" }];
  assert.deepEqual(pastCalls(tools)[0]!.toolset, { member: "left_click", input: { coordinate: [10, 20] } });
  const on = withCalls(past, offered as any, true, true)[1]!.calls[0]!;
  assert.equal(on.name, "left_click");
  assert.deepEqual(on.input, { coordinate: [10, 20] });
  assert.equal(on.toolset, true);
  const off = withCalls(past, offered as any, true)[1]!.calls[0]!;
  assert.equal(off.name, "screen_click");
  assert.equal(off.toolset, undefined);

  replies = [ok];
  await run("claude-opus-5-5", past);
  let m = sent[0].messages;
  assert.deepEqual([m[1].content[0].name, m[1].content[0].toolset_name], ["left_click", "computer"]);
  assert.deepEqual([m[2].content[0].type, m[2].content[0].toolset_name], ["tool_result", "computer"]);
  replies = [ok];
  await run("claude-sonnet-4-6", past);
  m = sent[0].messages;
  assert.deepEqual([m[1].content[0].name, m[1].content[0].toolset_name], ["screen_click", undefined]);
  assert.equal(m[2].content[0].toolset_name, undefined);
  // an earlier plain screen_click isn't sent while screen_click is hidden
  const plainPast: ChatTurn[] = [{ role: "user", content: "go" }, { role: "assistant", content: "clicked", calls: pastCalls([{ ...tools[0]!, toolset: undefined }]) }, { role: "user", content: "again" }];
  replies = [ok];
  await run("claude-opus-5-5", plainPast);
  assert.deepEqual(sent[0].messages.map((x: any) => x.role), ["user", "assistant", "user"]);
}

gating();
platforms();
mapping();
batches()
  .then(loop)
  .then(
    () => console.log("computerToolset checks passed"),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
