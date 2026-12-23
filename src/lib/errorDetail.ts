/**
 * The details under a failed reply: the error's own detail, plus whatever the
 * agent had written before it failed, unless that text is only the error again
 * (a CLI agent often prints its limit message and then fails with it).
 */
export function errorDetail(message: string, detail: string | undefined, partial: string): string | undefined {
  const written = partial.trim();
  const repeats = !!written && (message.includes(written) || !!detail?.includes(written));
  return [detail, written && !repeats && `What it had written:\n${partial}`].filter(Boolean).join("\n\n") || undefined;
}
