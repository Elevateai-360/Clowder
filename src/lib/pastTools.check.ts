// Run: npx esbuild src/lib/pastTools.check.ts --bundle --platform=node --define:import.meta.env={} --outfile=node_modules/.cache/pastTools.cjs && node node_modules/.cache/pastTools.cjs
// An agent's past tool calls go back to the model as real tool calls. Given only its own words ("I checked,
// it's 22°C"), a model learns to write that without checking.
import assert from "node:assert/strict";
import type { AppState } from "../state/store";
import type { Message, ProviderConnection, Thread, ToolActivity } from "../types";
import { buildTurns } from "./agents";
import { buildAgentPayload } from "./agentSnapshot";
import { runClientTool, streamChat, type ChatTurn } from "./llm";
import { keptInput, pastCalls, withCalls } from "./pastTools";
import { unwrapOutside, wrapOutside } from "./outsideData";

const state = { bots: [{ id: "a", name: "Ann" }, { id: "b", name: "Bo" }], prefs: {} } as unknown as AppState;
let n = 0;
const user = (text: string) => ({ id: `m${++n}`, author: "user", at: n, body: { kind: "text", text } }) as Message;
const bot = (text: string, tools?: ToolActivity[], extra: Partial<Message> = {}) =>
  ({ id: `m${++n}`, author: "bot", at: n, body: { kind: "text", text }, ...(tools ? { tools } : {}), ...extra }) as Message;
const turns = (...messages: Message[]) => buildTurns(state, { id: "t", botId: "a", messages } as unknown as Thread);
const tool = (name: string, o: Partial<ToolActivity> = {}): ToolActivity => ({ id: name, name, status: "done", ...o });

function building(): void {
  let t = turns(user("weather?"), bot("It's 22°C.", [tool("browser_open", { detail: "wttr.in", result: "Opened" }), tool("browser_read")]), user("and Sydney?"));
  assert.deepEqual(t, [
    { role: "user", content: "weather?" },
    { role: "assistant", content: "It's 22°C.", calls: [{ name: "browser_open", detail: "wttr.in", result: "Opened" }, { name: "browser_read", result: "Done." }] },
    { role: "user", content: "and Sydney?" },
  ]);
  // what failed, or wasn't allowed, doesn't come back as done
  t = turns(user("go"), bot("ok", [tool("a", { status: "error", result: "Tool failed: reset" }), tool("b", { status: "denied" }), tool("c", { status: "held" }), tool("d", { status: "stopped" }), tool("e", { status: "error" })]), user("x"));
  assert.deepEqual(t[1]!.calls!.map((c) => c.result), ["Tool failed: reset", "Not allowed, so it didn't run.", "Not run: the user took over the screen.", "Stopped by the user.", "Failed."]);
  // long work is kept short, and two replies in a row stay one turn
  t = turns(user("go"), bot("ok", Array.from({ length: 30 }, () => tool("a", { detail: "d".repeat(900), result: "r".repeat(600) }))), bot("and done", [tool("b")]), user("x"));
  assert.deepEqual(t.map((x) => x.role), ["user", "assistant", "user"]);
  assert.equal(t[1]!.content, "ok\n\nand done");
  assert.ok(t[1]!.calls!.length <= 12 && JSON.stringify(t[1]!.calls).length < 6000);
  // a teammate's tools aren't this agent's, and a name no provider would accept is left out
  t = turns(user("go"), bot("hi", [tool("a")], { botId: "b" }), user("x"));
  assert.ok(!JSON.stringify(t).includes("calls"));
  t = turns(user("go"), bot("hi", [tool("bad name!")]), user("x"));
  assert.equal(t[1]!.calls, undefined);
  t = turns(user("go"), bot("hi", [tool("a", { input: { window: 7 } })]), user("x"));
  assert.deepEqual(t[1]!.calls![0]!.input, { window: 7 });
  // a shared agent doesn't take the inputs along
  const shared = buildAgentPayload({ bots: state.bots, skills: [], automations: [], threads: { t: { id: "t", botId: "a", messages: [bot("hi", [tool("a", { detail: "d", input: { window: 7 } })])] } } } as unknown as AppState, "a", ["threads"]);
  assert.deepEqual(shared.threads[0]!.messages[0]!.tools![0], { id: "a", name: "a", status: "done", detail: "d" });
}

/** Past calls were half of a long voice request: only enough is sent to show that the work was really done. */
function trimming(): void {
  const spec = (name: string, required: string[] = []) => ({ name, description: "", schema: { type: "object", properties: { url: { type: "string" } }, required }, describe: () => "", run: async () => ({ text: "" }) }) as any;
  const tools = [spec("open", ["url"]), spec("read"), spec("list")];
  const open = (url: string) => tool("open", { input: { url }, result: "Opened " + url });
  const read = (result: string) => tool("read", { input: {}, result });
  const shown = (...calls: ToolActivity[]) => withCalls(turns(user("go"), bot("ok", calls), user("x")), tools, true)[1]!.calls;

  // the last three: they led to the answer
  assert.deepEqual(shown(open("a"), read("1"), open("b"), read("2"), open("c")).map((c) => c.result), ["Opened b", "2", "Opened c"]);
  // the same call again and again counts once, with what it found in the end
  assert.deepEqual(shown(open("a"), read("loading"), read("loading"), read("22°C")).map((c) => c.result), ["Opened a", "22°C"]);
  assert.deepEqual(shown(open("a"), open("b")).length, 2, "another page is another call");
  // a call that can't be shown doesn't use up a place
  assert.deepEqual(shown(open("a"), tool("open"), tool("gone"), tool("gone"), tool("open")).map((c) => c.name), ["open"]);
  // window numbers from an earlier reply may be closed by now: the model is told so where it sees them
  const win = withCalls(turns(user("go"), bot("ok", [tool("computer_windows", { input: {}, result: "- 3933222: Notepad" })]), user("x")), [spec("computer_windows")], true)[1]!.calls;
  assert.match(win[0]!.result, /^\(Earlier.*list the windows again.*\) - 3933222: Notepad$/);
  assert.equal(shown(read("22°C"))[0]!.result, "22°C");
  // results are cut short
  assert.ok(shown(read("r".repeat(5000)))[0]!.result.length <= 100);
  // ids belong to the call, so the same history is sent the same way every time (the prompt cache)
  assert.deepEqual(shown(open("a"), open("b"), open("c"), open("d")), shown(open("a"), open("b"), open("c"), open("d")));
}

async function keeping(): Promise<void> {
  assert.deepEqual(keptInput("computer_focus", { window: 7 }, "window 7"), { window: 7 });
  assert.equal(keptInput("write_file", { path: "a", content: "x".repeat(3000) }, "a"), undefined);
  // typed text is kept only when the chat shows all of it
  assert.deepEqual(keptInput("computer_type", { text: "hello" }, '"hello"'), { text: "hello" });
  assert.equal(keptInput("computer_type", { text: "a".repeat(50) }, `"${"a".repeat(40)}"`), undefined);
  assert.equal(keptInput("cloud_type", { text: "hunter2" }, "type 7 characters"), undefined);
  const seen: ToolActivity[] = [];
  const one = { name: "computer_focus", description: "", schema: { type: "object", properties: { window: { type: "number" } }, required: ["window"] }, describe: () => "window 7", run: async () => ({ text: "Focused." }) } as any;
  await runClientTool([one], "1", "computer_focus", { window: 7 }, { signal: new AbortController().signal, toolContext: {} as any, onTool: (a) => seen.push(a) });
  assert.deepEqual(seen[0]!.input, { window: 7 }); // later updates of the same call merge into this one
}

const past: ChatTurn[] = [
  { role: "user", content: "weather?" },
  { role: "assistant", content: "It's 22°C.", calls: [
    { name: "browser_open", detail: "wttr.in", result: "Opened" },
    { name: "browser_read", result: "22°C" },
    { name: "computer_focus", input: { window: 7 }, result: "Focused." },
    // the model copies what it sees, so a call that can't be shown correctly is left out
    { name: "computer_click", detail: "control [3]", result: "Clicked." },
    { name: "cloud_type", detail: "type 7 characters", result: "Typed." },
    { name: "gone_tool", input: {}, result: "Done." },
  ] },
  { role: "user", content: "and Sydney?" },
];
const spec = (name: string, required: string[] = [], type = "string") => ({ name, description: "", schema: { type: "object", properties: Object.fromEntries(required.map((k) => [k, { type }])), required }, describe: () => "", run: async () => ({ text: "" }) });
const offered = [spec("browser_open", ["url"]), spec("browser_read"), spec("computer_focus", ["window"], "number"), spec("computer_click", ["control"], "number"), spec("cloud_type", ["text"])];
const sent: { url: string; body: any }[] = [];
let replies: (() => Response)[] = [];
globalThis.fetch = (async (url: string, init: RequestInit) => {
  sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
  return replies.shift()!();
}) as typeof fetch;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = { getItem: () => null };
const sse = (...events: object[]) => () => new Response(events.map((e) => `event: ${(e as any).type ?? "message"}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const refuse = (message: string) => () => new Response(JSON.stringify({ error: { message } }), { status: 400 });
const openaiOk = sse({ choices: [{ delta: { content: "ok" } }] });
const run = (kind: string, withTools = true) => {
  sent.length = 0;
  return streamChat({
    connection: { id: "c", kind, name: "P", baseUrl: "https://x.test/v1", models: [], enabled: true, hasKey: true } as unknown as ProviderConnection,
    modelId: "m", system: "s", turns: past, thinking: "auto", signal: new AbortController().signal, onText: () => undefined,
    ...(withTools ? { tools: { client: offered, serverWeb: false } as any } : {}),
  });
};
const plain = past.map(({ role, content }) => ({ role, content }));

async function sending(): Promise<void> {
  // OpenAI-compatible: ids are nine letters and digits, the only form Mistral takes
  replies = [openaiOk];
  await run("deepseek");
  let m = sent[0]!.body.messages;
  assert.deepEqual(m.map((x: any) => x.role), ["system", "user", "assistant", "tool", "tool", "tool", "assistant", "user"]);
  assert.deepEqual(m[2].tool_calls.map((c: any) => c.function.name), ["browser_open", "browser_read", "computer_focus"]);
  assert.deepEqual(m[2].tool_calls.map((c: any) => JSON.parse(c.function.arguments)), [{ url: "wttr.in" }, {}, { window: 7 }]);
  for (const [i, c] of m[2].tool_calls.entries()) {
    assert.match(c.id, /^[a-zA-Z0-9]{9}$/);
    assert.equal(m[3 + i].tool_call_id, c.id);
  }
  assert.equal(m[4].content, "22°C");
  assert.equal(m[6].content, "It's 22°C.");

  // a provider that refuses past calls gets the plain history, and keeps its tools
  replies = [refuse("tool calls need a thought_signature"), openaiOk];
  await run("gemini");
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1]!.body.messages.slice(1), plain);
  assert.equal(sent[1]!.body.tools.length, offered.length);

  // no tools in this run: no calls either (providers refuse calls without tools)
  replies = [openaiOk];
  await run("deepseek", false);
  assert.deepEqual(sent[0]!.body.messages.slice(1), plain);

  // Anthropic
  replies = [
    sse(
      { type: "message_start", message: { id: "1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ),
  ];
  await run("anthropic");
  m = sent[0]!.body.messages;
  assert.deepEqual(m.map((x: any) => x.role), ["user", "assistant", "user", "assistant", "user"]);
  assert.deepEqual(m[1].content.map((b: any) => [b.type, b.name]), [["tool_use", "browser_open"], ["tool_use", "browser_read"], ["tool_use", "computer_focus"]]);
  assert.deepEqual(m[2].content.map((b: any) => [b.type, b.tool_use_id, b.content]), m[1].content.map((b: any, i: number) => ["tool_result", b.id, ["Opened", "22°C", "Focused."][i]]));
  assert.equal(m[3].content, "It's 22°C.");

  // ChatGPT plan (Responses)
  const done = sse({ type: "response.output_text.delta", delta: "ok" }, { type: "response.completed", response: { model: "m", output: [], usage: { input_tokens: 1, output_tokens: 1 } } });
  replies = [done];
  await run("chatgpt");
  assert.deepEqual(sent[0]!.body.input.map((x: any) => x.type), ["message", "function_call", "function_call", "function_call", "function_call_output", "function_call_output", "function_call_output", "message", "message"]);
  assert.equal(sent[0]!.body.input[1].call_id, sent[0]!.body.input[4].call_id);
  replies = [refuse("bad input item"), done];
  await run("chatgpt");
  assert.deepEqual(sent[1]!.body.input, plain.map((t) => ({ type: "message", ...t })));
}

building();

trimming();
// a replayed result from outside is cut inside its wrapper: the closing tag survives
{
  const long = wrapOutside("page text ".repeat(200), "abcdefghij", "web page");
  const [call] = pastCalls([{ id: "1", name: "fetch_url", status: "done", result: long } as ToolActivity]);
  assert.ok(call!.result.endsWith('\n</outside-data id="abcdefghij">'), call!.result);
  assert.match(unwrapOutside(call!.result)!.text, /^page text .*…$/);
}
keeping().then(sending).then(
  () => console.log("pastTools checks passed"),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
