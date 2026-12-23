/**
 * How a CLI agent's failure is put to the user. The CLI usually says exactly
 * what went wrong ("You've hit your weekly limit · resets Dec 21"), so that
 * reason becomes the headline, named after the CLI, instead of a generic
 * "Something went wrong."; the full text stays under the error's details.
 */

const HEADLINE_MAX = 200;
/** JSON-RPC's stock messages, which say nothing on their own */
const GENERIC = /^(internal error|server error|unknown error|cli agent error)\.?$/i;

/** The real reason inside a JSON-RPC error's data, when it has one */
function fromData(data: unknown): string {
  if (typeof data === "string") return data;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    for (const key of ["details", "message", "error"]) if (typeof d[key] === "string") return d[key] as string;
  }
  return "";
}

export function cliFailure(name: string, error: unknown): { message: string; detail: string } {
  let text = (error instanceof Error ? error.message : String(error ?? "")).trim();
  if (error instanceof Error && (!text || GENERIC.test(text))) {
    const real = fromData((error as Error & { data?: unknown }).data).trim();
    if (real) text = real;
  }
  if (!text) return { message: `${name} stopped without saying why.`, detail: "" };
  const first = text.split("\n")[0].trim();
  // the sign-in hint (and other messages) already start with the CLI's name
  let message = first.startsWith(name) ? first : `${name}: ${first}`;
  if (message.length > HEADLINE_MAX) message = `${message.slice(0, HEADLINE_MAX - 1).trimEnd()}…`;
  return { message, detail: text };
}
