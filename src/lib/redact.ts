/**
 * Keys out of logs. The one implementation lives in electron/redact.cjs, so main.cjs can use it for the startup log
 * before the host is loaded; this re-exports it for the host (console, audit summaries, error text sent to the page).
 */
import { redact as redactCjs } from "../../electron/redact.cjs";

/** The text with secret values and known key shapes replaced by "[redacted]"; other text passes through unchanged. */
export function redact(text: unknown): string {
  return redactCjs(text);
}
