/// <reference types="node" />
/**
 * Main-process stand-in for src/lib/transport.ts. The host bundle aliases
 * `./transport` to this file, so the shared LLM and MCP code makes its
 * requests straight from the main process, where `vault:<id>` placeholders are
 * swapped for the real key and never cross back to the page.
 */

let substitute: (value: string, url: string) => string = (v) => v;

/** Swaps `vault:<id>` for the key, which main only does for the key's own origin. */
export function setSubstitute(fn: (value: string, url: string) => string): void {
  substitute = fn;
}

type Guard = (url: string, carriesCredits: boolean, send: () => Promise<Response>, signal?: AbortSignal | null) => Promise<Response>;
let guard: Guard = (_url, _carries, send) => send();

/** Wraps each outgoing request (used for Clowder credits: fetch the key first, retry once on a 402). */
export function setGuard(fn: Guard): void {
  guard = fn;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function allowedUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
  } catch {
    return false;
  }
}

export const proxyFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  if (!allowedUrl(request.url)) throw new TypeError("Only https:// endpoints (or http://localhost) are allowed.");
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
  let carriesCredits = false;
  request.headers.forEach((value) => {
    if (/vault:credits(?![A-Za-z0-9_-])/.test(value)) carriesCredits = true;
  });
  // placeholders are swapped on every send, so a retry after a key refresh carries the new key
  const send = async (): Promise<Response> => {
    const headers: Record<string, string> = {};
    let carriesSecret = false;
    request.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "content-length" || lower === "connection") return;
      if (value.includes("vault:") || lower === "authorization" || /key|token|secret/.test(lower)) carriesSecret = true;
      headers[key] = substitute(value, request.url);
    });
    try {
      return await fetch(request.url, {
        method: request.method,
        headers,
        body,
        signal: init?.signal ?? undefined,
        // a redirect would carry custom key headers (x-api-key) to another origin
        redirect: carriesSecret ? "error" : "follow",
      });
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      const cause = (error as { cause?: { message?: string } })?.cause?.message;
      throw new TypeError(cause || (error instanceof Error ? error.message : String(error)));
    }
  };
  return guard(request.url, carriesCredits, send, init?.signal);
};
