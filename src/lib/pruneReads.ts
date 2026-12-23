/**
 * Old window reads leave a conversation once the same window has been read again.
 *
 * Every computer_read result is a full numbered list of a window's controls, and the
 * tool loop sends the whole conversation back on every step. After a few
 * read → click → read rounds on one window, the model re-reads every earlier list,
 * all of them out of date (the host keeps only the newest read's numbers). Only a
 * read of the SAME window is replaced: a read of another window may hold text the
 * agent still needs, such as the email it is replying to.
 *
 * Works in place on the message shapes of all three tool loops in llm.ts:
 * Anthropic (tool_use / tool_result), OpenAI-compatible (tool_calls / role "tool")
 * and the Responses API (function_call / function_call_output).
 */

import { withoutWrappers } from "./outsideData";

const READ_TOOL = "computer_read";

type Result = { window: number; get: () => string; set: (text: string) => void };

function gone(window: number, text: string): string {
  // the read is wrapped in <outside-data> (src/lib/outsideData.ts): the title is its first line inside
  const title = withoutWrappers(text).split("\n", 1)[0]!.trim();
  return `[An older read of window ${window}${title ? ` ("${title}")` : ""} was removed to save space. A newer read of the same window comes later: use that one.]`;
}

function windowOf(input: unknown): number | undefined {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const w = (value as { window?: unknown } | null)?.window;
  return typeof w === "number" && Number.isFinite(w) ? w : undefined;
}

/** Text of an Anthropic tool_result's content: a string, or text blocks. */
function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("");
}

export function pruneWindowReads(messages: unknown[]): void {
  // which call ids are window reads, and of which window
  const reads = new Map<string, number>();
  const note = (id: unknown, name: unknown, input: unknown) => {
    if (name !== READ_TOOL || typeof id !== "string") return;
    const w = windowOf(input);
    if (w !== undefined) reads.set(id, w);
  };
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const msg = m as Record<string, unknown>;
    if (msg.type === "function_call") note(msg.call_id, msg.name, msg.arguments);
    if (Array.isArray(msg.tool_calls)) {
      for (const c of msg.tool_calls as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[]) note(c?.id, c?.function?.name, c?.function?.arguments);
    }
    if (Array.isArray(msg.content)) {
      for (const b of msg.content as Record<string, unknown>[]) if (b && b.type === "tool_use") note(b.id, b.name, b.input);
    }
  }
  if (!reads.size) return;

  // their results, oldest first
  const results: Result[] = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const msg = m as Record<string, unknown>;
    if (msg.type === "function_call_output" && reads.has(msg.call_id as string)) {
      results.push({ window: reads.get(msg.call_id as string)!, get: () => String(msg.output ?? ""), set: (t) => (msg.output = t) });
    } else if (msg.role === "tool" && reads.has(msg.tool_call_id as string)) {
      results.push({ window: reads.get(msg.tool_call_id as string)!, get: () => String(msg.content ?? ""), set: (t) => (msg.content = t) });
    } else if (Array.isArray(msg.content)) {
      for (const b of msg.content as Record<string, unknown>[]) {
        if (b && b.type === "tool_result" && reads.has(b.tool_use_id as string)) {
          results.push({ window: reads.get(b.tool_use_id as string)!, get: () => blockText(b.content), set: (t) => (b.content = t) });
        }
      }
    }
  }

  // every read but the newest of each window becomes a short note
  const newest = new Map<number, Result>();
  for (const r of results) newest.set(r.window, r);
  for (const r of results) {
    if (newest.get(r.window) === r) continue;
    const text = r.get();
    if (text.startsWith("[An older read of window ")) continue;
    r.set(gone(r.window, text));
  }
}
