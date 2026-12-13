import type { Message } from "../types";

export interface ResultCardData {
  label: string;
  attention: boolean;
  notes: string[];
  files: string[];
  steps: number;
}

/** Describe recorded work, without treating a finished model turn as verified success. */
export function resultCardFor(message: Message, routine = false): ResultCardData | null {
  if (message.author !== "bot" || message.body.kind !== "text" || message.streaming || !message.runDone || !message.completion) return null;
  const tools = message.tools ?? [];
  if (tools.length && tools.every((t) => t.name === "request_app_connection") && tools.some((t) => t.appConnection)) return null;
  if (!tools.length && !routine && !message.checked) return null;
  const failed = tools.filter((tool) => tool.status === "error").length;
  const denied = tools.filter((tool) => tool.status === "denied").length;
  const unfinished = tools.filter((tool) => tool.status === "running").length;
  const stopped = message.completion === "stopped";
  const declined = message.completion === "declined";
  const attention = stopped || declined || !!(failed || denied || unfinished) || message.checked === "flagged";
  const notes: string[] = [];
  if (stopped) notes.push("This run was stopped. Review any work already performed before continuing.");
  if (declined) notes.push("The agent declined this request. Review its explanation below.");
  if (failed) notes.push(`${failed} tool ${failed === 1 ? "step failed" : "steps failed"}. Review the steps and evidence.`);
  if (denied) notes.push(`${denied} tool ${denied === 1 ? "step was" : "steps were"} not allowed.`);
  if (unfinished) notes.push(`${unfinished} tool ${unfinished === 1 ? "step has" : "steps have"} no recorded outcome.`);
  if (message.checked === "flagged") notes.push(message.checkNote || "The answer check flagged an issue that still needs review.");
  return {
    label: stopped ? "Stopped" : declined ? "Declined" : attention ? "Needs attention" : "Ready to review",
    attention,
    notes,
    // Only successful writes are outputs. Reads and failed attempts are evidence, not deliverables.
    files: [...new Set(tools.filter((tool) => tool.status === "done" && (tool.name === "write_file" || tool.name === "canvas_edit") && tool.path).map((tool) => tool.path!))],
    steps: tools.length,
  };
}
