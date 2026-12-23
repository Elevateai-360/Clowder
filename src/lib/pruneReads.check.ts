/** Run: npx esbuild src/lib/pruneReads.check.ts --bundle --platform=node --format=cjs --outfile=node_modules/.cache/pruneReads.cjs && node node_modules/.cache/pruneReads.cjs. Not part of the app bundle. */
import assert from "node:assert/strict";
import { pruneWindowReads } from "./pruneReads";
import { wrapOutside } from "./outsideData";

const READ_A1 = "Untitled - Notepad\n\n[1] Edit \"Text editor\"\n[2] Button \"Close\"";
const READ_A2 = "Untitled - Notepad\n\n[1] Edit \"Text editor\" = \"hello\"\n[2] Button \"Close\"";
const READ_B = "Inbox - Outlook\n\n[1] ListItem \"Invoice from Sam\"";
const GONE_A = '[An older read of window 5 ("Untitled - Notepad") was removed to save space. A newer read of the same window comes later: use that one.]';

// Anthropic: tool_use blocks in assistant turns, tool_result blocks in user turns
{
  const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
  const res = (id: string, content: unknown) => ({ type: "tool_result", tool_use_id: id, content });
  const messages: { role: string; content: unknown }[] = [
    { role: "user", content: "Type hello in Notepad" },
    { role: "assistant", content: [use("a", "computer_read", { window: 5 }), use("w", "computer_windows", {})] },
    { role: "user", content: [res("a", READ_A1), res("w", "5 Untitled - Notepad\n7 Inbox - Outlook")] },
    { role: "assistant", content: [use("b", "computer_read", { window: 7 })] },
    { role: "user", content: [res("b", [{ type: "text", text: READ_B }])] },
    { role: "assistant", content: [use("c", "computer_type", { text: "hello" }), use("d", "computer_read", { window: 5 })] },
    { role: "user", content: [res("c", "Typed 5 characters."), res("d", READ_A2)] },
  ];
  pruneWindowReads(messages);
  const r = (i: number) => messages[i]!.content as { content: unknown }[];
  assert.equal(r(2)[0]!.content, GONE_A, "the older read of window 5 is replaced");
  assert.equal(r(2)[1]!.content, "5 Untitled - Notepad\n7 Inbox - Outlook", "other tools are left alone");
  assert.deepEqual(r(4)[0]!.content, [{ type: "text", text: READ_B }], "a read of another window stays");
  assert.equal(r(6)[1]!.content, READ_A2, "the newest read of window 5 stays");
  assert.equal(r(6)[0]!.content, "Typed 5 characters.");
  // running again changes nothing
  const before = JSON.stringify(messages);
  pruneWindowReads(messages);
  assert.equal(JSON.stringify(messages), before, "pruning twice is the same as once");
}

// OpenAI-compatible: tool_calls on assistant messages, role "tool" results
{
  const call = (id: string, name: string, args: string) => ({ id, type: "function", function: { name, arguments: args } });
  const messages: Record<string, unknown>[] = [
    { role: "system", content: "You are an agent." },
    { role: "assistant", content: null, tool_calls: [call("a", "computer_read", '{"window":5}')] },
    { role: "tool", tool_call_id: "a", content: READ_A1 },
    { role: "assistant", content: null, tool_calls: [call("x", "computer_read", "{not json")] },
    { role: "tool", tool_call_id: "x", content: "Invalid JSON arguments — send them again." },
    { role: "assistant", content: null, tool_calls: [call("b", "computer_read", '{"window":5}')] },
    { role: "tool", tool_call_id: "b", content: READ_A2 },
  ];
  pruneWindowReads(messages);
  assert.equal(messages[2]!.content, GONE_A, "OpenAI: the older read of window 5 is replaced");
  assert.equal(messages[4]!.content, "Invalid JSON arguments — send them again.", "OpenAI: unreadable arguments are left alone");
  assert.equal(messages[6]!.content, READ_A2, "OpenAI: the newest read stays");
}

// Responses API (ChatGPT plan): function_call and function_call_output items
{
  const messages: Record<string, unknown>[] = [
    { type: "message", role: "user", content: [{ type: "input_text", text: "Reply to Sam" }] },
    { type: "function_call", call_id: "a", name: "computer_read", arguments: '{"window":7}' },
    { type: "function_call_output", call_id: "a", output: READ_B },
    { type: "function_call", call_id: "b", name: "computer_read", arguments: '{"window":5}' },
    { type: "function_call_output", call_id: "b", output: READ_A1 },
    { type: "function_call", call_id: "c", name: "computer_read", arguments: '{"window":7}' },
    { type: "function_call_output", call_id: "c", output: READ_B },
  ];
  pruneWindowReads(messages);
  assert.equal(
    messages[2]!.output,
    '[An older read of window 7 ("Inbox - Outlook") was removed to save space. A newer read of the same window comes later: use that one.]',
    "Responses: the older read of window 7 is replaced",
  );
  assert.equal(messages[4]!.output, READ_A1, "Responses: the only read of window 5 stays");
  assert.equal(messages[6]!.output, READ_B, "Responses: the newest read of window 7 stays");
}

// a read with no title line still gets a clear note
{
  const messages: Record<string, unknown>[] = [
    { type: "function_call", call_id: "a", name: "computer_read", arguments: '{"window":9}' },
    { type: "function_call_output", call_id: "a", output: "\n\nNo readable controls found (some apps don't expose them)." },
    { type: "function_call", call_id: "b", name: "computer_read", arguments: '{"window":9}' },
    { type: "function_call_output", call_id: "b", output: "\n\n[1] Button \"OK\"" },
  ];
  pruneWindowReads(messages);
  assert.equal(messages[1]!.output, "[An older read of window 9 was removed to save space. A newer read of the same window comes later: use that one.]");
}

// a read wrapped in <outside-data>: the note names the window's real title, with no leftover tag
{
  const messages: Record<string, unknown>[] = [
    { type: "function_call", call_id: "a", name: "computer_read", arguments: '{"window":5}' },
    { type: "function_call_output", call_id: "a", output: wrapOutside(READ_A1, "abcdefghij", "screen") },
    { type: "function_call", call_id: "b", name: "computer_read", arguments: '{"window":5}' },
    { type: "function_call_output", call_id: "b", output: wrapOutside(READ_A2, "klmnopqrst", "screen") },
  ];
  pruneWindowReads(messages);
  assert.equal(messages[1]!.output, GONE_A);
}

console.log("pruneReads: all checks passed");
