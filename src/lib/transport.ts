import { substituteLocal } from "./vault";

type Sink = {
  push: (chunk: Uint8Array) => void;
  end: () => void;
  fail: (message: string) => void;
};

const sinks = new Map<string, Sink>();
let wired = false;

function wire(): void {
  const net = window.desktop?.net;
  if (wired || !net) return;
  wired = true;
  net.onChunk((id, chunk) => sinks.get(id)?.push(chunk));
  net.onEnd((id) => sinks.get(id)?.end());
  net.onError((id, message) => sinks.get(id)?.fail(message));
}

const DROP_HEADERS = new Set(["content-length", "content-encoding", "transfer-encoding"]);

/**
 * A `fetch` with the standard signature. In the desktop app the request is
 * made by the main process (no CORS limits, and `vault:<id>` placeholders are
 * replaced by the stored key there); the body streams back over IPC. In the
 * browser preview it is a plain fetch.
 */
export const proxyFetch = async (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  const request = new Request(input, init);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const body =
    request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
  const signal = init?.signal ?? undefined;

  const net = window.desktop?.net;
  if (!net) {
    // the crew's key exists only in the desktop app's main process
    if (Object.values(headers).some((v) => /vault:credits(?![A-Za-z0-9_-])/.test(v))) throw new Error("Clowder credits work in the desktop app.");
    for (const key of Object.keys(headers)) headers[key] = substituteLocal(headers[key]!);
    return fetch(request.url, { method: request.method, headers, body, signal });
  }

  wire();
  if (signal?.aborted) throw new DOMException("The request was aborted", "AbortError");

  const id = crypto.randomUUID();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      sinks.delete(id);
      void net.abort(id);
    },
  });

  sinks.set(id, {
    push: (chunk) => {
      try {
        controller.enqueue(chunk);
      } catch {
        /* reader already gone */
      }
    },
    end: () => {
      sinks.delete(id);
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
    fail: (message) => {
      sinks.delete(id);
      try {
        controller.error(
          message === "aborted"
            ? new DOMException("The request was aborted", "AbortError")
            : new TypeError(message),
        );
      } catch {
        /* already errored */
      }
    },
  });

  signal?.addEventListener(
    "abort",
    () => {
      void net.abort(id);
      sinks.get(id)?.fail("aborted");
    },
    { once: true },
  );

  try {
    const meta = await net.start(id, { url: request.url, method: request.method, headers, body });
    const outHeaders = new Headers();
    for (const [key, value] of Object.entries(meta.headers)) {
      if (!DROP_HEADERS.has(key.toLowerCase())) outHeaders.set(key, value);
    }
    const noBody = [101, 204, 205, 304].includes(meta.status);
    return new Response(noBody ? null : stream, {
      status: meta.status,
      statusText: meta.statusText,
      headers: outHeaders,
    });
  } catch (error) {
    sinks.delete(id);
    if (signal?.aborted) throw new DOMException("The request was aborted", "AbortError");
    const message = error instanceof Error ? error.message : String(error);
    throw new TypeError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
  }
};
