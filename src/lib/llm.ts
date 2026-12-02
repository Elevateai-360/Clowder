import Anthropic from "@anthropic-ai/sdk";
import type { ModelEntry, ProviderConnection, ThinkingLevel, ToolActivity } from "../types";
import { prettyModelName, protocolFor } from "./providers";
import { validateInput, type ClientTool, type ToolContext, type ToolSet } from "./tools";
import { proxyFetch } from "./transport";
import { placeholder } from "./vault";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface StreamArgs {
  connection: ProviderConnection;
  modelId: string;
  system: string;
  turns: ChatTurn[];
  thinking: ThinkingLevel;
  signal: AbortSignal;
  onText: (delta: string) => void;
  /** tools this run may use */
  tools?: ToolSet;
  toolContext?: ToolContext;
  onTool?: (activity: ToolActivity) => void;
  /** used by the offline demo provider instead of a network call */
  demoReply?: () => string;
}

export interface StreamResult {
  text: string;
  input: number;
  output: number;
  cacheRead: number;
  refused?: boolean;
  /** the model that actually answered (differs when a fallback ran) */
  servedBy?: string;
}

export class ProviderError extends Error {
  detail?: string;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = "ProviderError";
    this.detail = detail;
  }
}

/** Tool rounds per reply; computer use takes one or two per click. */
export const MAX_STEPS = 30;

/** Said when a reply runs out of steps, so the user isn't left with silence. */
function stepLimitNote(args: StreamArgs, text: string): string {
  const note = `${text && !text.endsWith("\n") ? "\n\n" : ""}I stopped after ${MAX_STEPS} steps without finishing. Say **continue** and I'll pick up from here.`;
  args.onText(note);
  return note;
}

/** A short copy of a tool's answer, kept with the message so a wrong step can be traced. */
function clip(text: string): string {
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

/** Run one client tool call with validation, reporting progress to the UI. */
async function runClientTool(
  tools: ClientTool[],
  id: string,
  name: string,
  input: unknown,
  args: StreamArgs,
): Promise<{ text: string; isError: boolean; image?: ToolImage }> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { text: `Unknown tool "${name}".`, isError: true };
  const invalid = validateInput(tool, input);
  const record = (input ?? {}) as Record<string, unknown>;
  const detail = invalid ? undefined : tool.describe(record);
  if (invalid) {
    args.onTool?.({ id, name, detail: "invalid input", status: "error" });
    return { text: `Invalid input: ${invalid} Send the complete arguments again.`, isError: true };
  }
  args.onTool?.({ id, name, detail, status: "running" });
  try {
    if (!args.toolContext) throw new Error("Tools are unavailable here.");
    const outcome = await tool.run(record, args.toolContext);
    args.onTool?.({
      id,
      name,
      detail,
      status: outcome.denied ? "denied" : outcome.isError ? "error" : "done",
      path: outcome.path,
      result: clip(outcome.text),
    });
    return { text: outcome.text, isError: !!outcome.isError, ...(outcome.image ? { image: outcome.image } : {}) };
  } catch (error) {
    if (args.signal.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    args.onTool?.({ id, name, detail, status: "error", result: clip(`Tool failed: ${message}`) });
    return { text: `Tool failed: ${message}`, isError: true };
  }
}

/* -------------------------------------------------------------- Anthropic */

/** Models that take the server-side refusal fallback (opt-in, on by default here). */
const FALLBACK_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
]);

/** Models that accept `output_config.effort`. */
const EFFORT_MODELS = /claude-(opus|fable|mythos)|claude-sonnet-(5|4-6)|claude-haiku-5/;
const LONG_OUTPUT_MODELS = /claude-(opus|sonnet|haiku|fable|mythos)-(5|4-[6-9])/;
/** Models with the dynamic-filtering web tools; older ones use the basic variants. */
const MODERN_WEB_MODELS = /claude-(fable|mythos)|claude-opus-(5|4-[6-8])|claude-sonnet-(5|4-6)/;

function anthropicClient(connection: ProviderConnection): Anthropic {
  return new Anthropic({
    apiKey: connection.hasKey ? placeholder(connection.id) : "missing",
    baseURL: connection.baseUrl.replace(/\/$/, "") || undefined,
    // the request is made by the main process in the desktop app (see transport.ts)
    dangerouslyAllowBrowser: true,
    fetch: proxyFetch,
    maxRetries: 1,
  });
}

function anthropicError(error: unknown): ProviderError {
  if (error instanceof Anthropic.AuthenticationError) {
    return new ProviderError("Anthropic rejected the API key.", error.message);
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError("This key can't use that model.", error.message);
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new ProviderError("Anthropic doesn't know that model id.", error.message);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ProviderError("Rate limited by Anthropic — try again shortly.", error.message);
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new ProviderError("Anthropic refused the request.", error.message);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError("Couldn't reach Anthropic.", error.message);
  }
  if (error instanceof Anthropic.APIError) {
    return new ProviderError(`Anthropic error ${error.status ?? ""}`.trim(), error.message);
  }
  if (error instanceof ProviderError) return error;
  return new ProviderError("Request failed.", error instanceof Error ? error.message : String(error));
}

async function streamAnthropic(args: StreamArgs): Promise<StreamResult> {
  const client = anthropicClient(args.connection);
  const model = args.modelId;
  const clientTools = args.tools?.client ?? [];

  const tools: Anthropic.Beta.BetaToolUnion[] = [];
  if (args.tools?.serverWeb) {
    const modern = MODERN_WEB_MODELS.test(model);
    tools.push(
      { type: modern ? "web_search_20260209" : "web_search_20250305", name: "web_search", max_uses: 5 } as Anthropic.Beta.BetaToolUnion,
      { type: modern ? "web_fetch_20260209" : "web_fetch_20250910", name: "web_fetch", max_uses: 5 } as Anthropic.Beta.BetaToolUnion,
    );
  }
  for (const t of clientTools) {
    tools.push({
      name: t.name,
      description: t.description,
      input_schema: t.schema,
      // stream large inputs (file contents) as they're generated; validated before running
      eager_input_streaming: true,
    } as Anthropic.Beta.BetaToolUnion);
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = args.turns.map((t) => ({ role: t.role, content: t.content }));
  let text = "";
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let refused = false;
  let servedBy: string | undefined;
  let finished = false;

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      let stepStarted = false;
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: LONG_OUTPUT_MODELS.test(model) ? 64000 : 8192,
          system: args.system,
          messages,
          ...(tools.length ? { tools } : {}),
          ...(args.thinking !== "auto" && EFFORT_MODELS.test(model)
            ? { output_config: { effort: args.thinking } }
            : {}),
          ...(FALLBACK_MODELS.has(model)
            ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
            : {}),
        },
        { signal: args.signal },
      );
      stream.on("text", (delta) => {
        if (!stepStarted && text && !text.endsWith("\n")) {
          text += "\n\n";
          args.onText("\n\n");
        }
        stepStarted = true;
        text += delta;
        args.onText(delta);
      });
      stream.on("streamEvent", (event) => {
        if (event.type !== "content_block_start") return;
        const block = event.content_block as { type: string; id?: string; name?: string; tool_use_id?: string };
        if (block.type === "server_tool_use" && block.id) {
          args.onTool?.({ id: block.id, name: block.name ?? "web", status: "running" });
        } else if (block.type.endsWith("_tool_result") && block.tool_use_id) {
          args.onTool?.({ id: block.tool_use_id, name: block.type.replace("_tool_result", ""), status: "done" });
        }
      });

      const final = await stream.finalMessage();
      const usage = final.usage;
      input += (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
      cacheRead += usage.cache_read_input_tokens ?? 0;
      output += usage.output_tokens ?? 0;
      servedBy = final.model;

      // keep the full content (thinking and server-tool blocks included) for the next turn
      messages.push({ role: "assistant", content: final.content as unknown as Anthropic.Beta.BetaContentBlockParam[] });

      if (final.stop_reason === "refusal") {
        refused = true;
        finished = true;
        break;
      }
      if (final.stop_reason === "pause_turn") continue;
      const calls = final.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (final.stop_reason !== "tool_use" || !calls.length) {
        finished = true;
        break;
      }
      const results = await Promise.all(
        calls.map(async (call) => {
          const result = await runClientTool(clientTools, call.id, call.name, call.input, args);
          return {
            type: "tool_result" as const,
            tool_use_id: call.id,
            // a screenshot goes back as an image the model can see
            content: result.image
              ? [
                  { type: "text" as const, text: result.text },
                  { type: "image" as const, source: { type: "base64" as const, media_type: result.image.mediaType, data: result.image.data } },
                ]
              : result.text,
            ...(result.isError ? { is_error: true } : {}),
          };
        }),
      );
      // every result for this turn goes back in one user message
      messages.push({ role: "user", content: results as Anthropic.Beta.BetaToolResultBlockParam[] });
      pruneImages(messages as unknown as { content: unknown }[]);
    }
  } catch (error) {
    if (args.signal.aborted) throw error;
    throw anthropicError(error);
  }

  if (!finished) text += stepLimitNote(args, text);
  return { text, input, output, cacheRead, refused, servedBy };
}

/* ------------------------------------------------------ OpenAI-compatible */

function openaiHeaders(connection: ProviderConnection): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (connection.hasKey) headers.authorization = `Bearer ${placeholder(connection.id)}`;
  if (connection.kind === "openrouter") headers["x-title"] = "Clowder";
  return headers;
}

function base(connection: ProviderConnection): string {
  return connection.baseUrl.replace(/\/+$/, "");
}

async function readError(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const json = JSON.parse(raw) as { error?: { message?: string } | string; message?: string };
    if (typeof json.error === "string") return json.error;
    return json.error?.message ?? json.message ?? raw.slice(0, 400);
  } catch {
    return raw.slice(0, 400) || res.statusText;
  }
}

function statusMessage(status: number, name: string): string {
  if (status === 401 || status === 403) return `${name} rejected the API key.`;
  if (status === 404) return `${name} couldn't find that model or endpoint.`;
  if (status === 429) return `Rate limited by ${name} — try again shortly.`;
  if (status >= 500) return `${name} had a server error.`;
  return `${name} refused the request.`;
}

type OpenAIMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

async function streamOpenAI(args: StreamArgs): Promise<StreamResult> {
  const { connection } = args;
  const clientTools = args.tools?.client ?? [];
  let toolSpecs: unknown[] | undefined = clientTools.length
    ? clientTools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } }))
    : undefined;
  let includeUsage = true;
  const messages: OpenAIMessage[] = [{ role: "system", content: args.system }, ...args.turns];

  let text = "";
  let input = 0;
  let output = 0;
  let servedBy: string | undefined;
  let finished = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    let res: Response;
    try {
      res = await proxyFetch(`${base(connection)}/chat/completions`, {
        method: "POST",
        headers: openaiHeaders(connection),
        body: JSON.stringify({
          model: args.modelId,
          stream: true,
          ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
          ...(toolSpecs ? { tools: toolSpecs } : {}),
          messages,
        }),
        signal: args.signal,
      });
    } catch (error) {
      if (args.signal.aborted) throw error;
      throw new ProviderError(`Couldn't reach ${connection.name}.`, error instanceof Error ? error.message : String(error));
    }

    if (!res.ok) {
      const detail = await readError(res);
      // compatible servers vary: retry once without the optional parts they reject
      if (res.status === 400 && includeUsage && /stream_options|include_usage/i.test(detail)) {
        includeUsage = false;
        step--;
        continue;
      }
      if (res.status === 400 && toolSpecs && /tool|function/i.test(detail)) {
        toolSpecs = undefined;
        step--;
        continue;
      }
      throw new ProviderError(statusMessage(res.status, connection.name), detail);
    }
    if (!res.body) throw new ProviderError(`${connection.name} sent an empty response.`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let stepText = "";
    const calls: { id: string; name: string; args: string }[] = [];

    const handle = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let json: {
        model?: string;
        choices?: {
          delta?: {
            content?: string | null;
            tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
          };
        }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
        error?: { message?: string };
      };
      try {
        json = JSON.parse(data);
      } catch {
        return; /* keep-alive or partial line */
      }
      if (json.error) throw new ProviderError(`${connection.name} stopped mid-reply.`, json.error.message);
      if (json.model) servedBy = json.model;
      const delta = json.choices?.[0]?.delta;
      if (delta?.content) {
        if (!stepText && text && !text.endsWith("\n")) {
          text += "\n\n";
          args.onText("\n\n");
        }
        stepText += delta.content;
        text += delta.content;
        args.onText(delta.content);
      }
      for (const tc of delta?.tool_calls ?? []) {
        const i = tc.index ?? calls.length;
        calls[i] ??= { id: tc.id ?? `call_${step}_${i}`, name: "", args: "" };
        if (tc.id) calls[i]!.id = tc.id;
        if (tc.function?.name) calls[i]!.name += tc.function.name;
        if (tc.function?.arguments) calls[i]!.args += tc.function.arguments;
      }
      if (json.usage) {
        input += json.usage.prompt_tokens ?? 0;
        output += json.usage.completion_tokens ?? 0;
      }
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handle(line);
    }
    if (buffer) handle(buffer);

    const real = calls.filter(Boolean);
    messages.push({
      role: "assistant",
      content: stepText || null,
      ...(real.length ? { tool_calls: real.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" } })) } : {}),
    });
    if (!real.length) {
      finished = true;
      break;
    }

    const results = await Promise.all(
      real.map(async (call) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(call.args || "{}");
        } catch {
          return { id: call.id, text: "Invalid JSON arguments — send them again.", isError: true };
        }
        const result = await runClientTool(clientTools, call.id, call.name, parsed, args);
        return { id: call.id, ...result };
      }),
    );
    for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: r.text });
    // tool messages carry text only, so screenshots follow in one user message
    const pictures = results.filter((r) => r.image);
    if (pictures.length) {
      messages.push({
        role: "user",
        content: [
          { type: "text", text: pictures.length === 1 ? "The screenshot from that tool call:" : "The screenshots from those tool calls, in order:" },
          ...pictures.map((r) => ({ type: "image_url" as const, image_url: { url: `data:${r.image!.mediaType};base64,${r.image!.data}` } })),
        ],
      });
      pruneImages(messages as unknown as { content: unknown }[]);
    }
  }
  if (!finished) text += stepLimitNote(args, text);

  // rough estimate when the server sends no usage
  if (!output && text) output = Math.ceil(text.length / 4);
  if (!input) input = Math.ceil((args.system.length + args.turns.reduce((n, t) => n + t.content.length, 0)) / 4);
  return { text, input, output, cacheRead: 0, servedBy };
}

/* -------------------------------------------------------------------- demo */

async function streamDemo(args: StreamArgs): Promise<StreamResult> {
  const reply = args.demoReply?.() ?? "I'm running offline. Connect a provider to get real answers.";
  const pieces = reply.match(/\S+\s*|\s+/g) ?? [reply];
  let text = "";
  await new Promise((r) => setTimeout(r, 250));
  // a few words at a time: it should feel live, not slow
  for (let i = 0; i < pieces.length; i += 3) {
    if (args.signal.aborted) throw new DOMException("The request was aborted", "AbortError");
    const chunk = pieces.slice(i, i + 3).join("");
    text += chunk;
    args.onText(chunk);
    await new Promise((r) => setTimeout(r, 12 + Math.random() * 14));
  }
  return { text, input: 0, output: 0, cacheRead: 0 };
}

/* ------------------------------------------------------------------ public */

export function streamChat(args: StreamArgs): Promise<StreamResult> {
  const protocol = protocolFor(args.connection.kind);
  if (protocol === "demo") return streamDemo(args);
  if (protocol === "anthropic") return streamAnthropic(args);
  return streamOpenAI(args);
}

export async function listModels(connection: ProviderConnection): Promise<ModelEntry[]> {
  const protocol = protocolFor(connection.kind);
  if (protocol === "demo") return connection.models;

  if (protocol === "anthropic") {
    const client = anthropicClient(connection);
    try {
      const out: ModelEntry[] = [];
      for await (const model of client.models.list({ limit: 100 })) {
        out.push({ id: model.id, label: model.display_name || prettyModelName(model.id) });
      }
      return out;
    } catch (error) {
      throw anthropicError(error);
    }
  }

  let res: Response;
  try {
    res = await proxyFetch(`${base(connection)}/models`, {
      method: "GET",
      headers: openaiHeaders(connection),
    });
  } catch (error) {
    throw new ProviderError(
      `Couldn't reach ${connection.name}.`,
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!res.ok) throw new ProviderError(statusMessage(res.status, connection.name), await readError(res));
  const json = (await res.json()) as { data?: { id: string; name?: string }[]; models?: { name: string }[] };
  const rows = json.data ?? json.models?.map((m) => ({ id: m.name })) ?? [];
  return rows
    .map((row) => {
      const id = row.id.replace(/^models\//, "");
      const name = (row as { name?: string }).name;
      return { id, label: name && name !== row.id ? name : prettyModelName(id) };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Lists models as the connectivity check: it proves the key and the URL. */
export async function testConnection(
  connection: ProviderConnection,
): Promise<{ ok: boolean; message: string; models?: ModelEntry[] }> {
  try {
    const models = await listModels(connection);
    return {
      ok: true,
      message: models.length ? `Connected · ${models.length} model${models.length === 1 ? "" : "s"}` : "Connected",
      models,
    };
  } catch (error) {
    const e = error instanceof ProviderError ? error : new ProviderError(String(error));
    return { ok: false, message: e.detail ? `${e.message} ${e.detail}` : e.message };
  }
}

export type ToolImage = { data: string; mediaType: "image/jpeg" | "image/png" };

/** How many screenshots stay in a conversation; older ones become a note, so requests stay small. */
export const KEEP_IMAGES = 3;
const IMAGE_GONE = "[An earlier screenshot was removed to save space. Take a new one if you need to see the screen.]";

/**
 * Replace all but the newest KEEP_IMAGES pictures (Anthropic image blocks inside
 * tool results, OpenAI image_url parts) with a short note, in place.
 */
export function pruneImages(messages: { content: unknown }[]): void {
  const spots: { parent: unknown[]; index: number }[] = [];
  const visit = (list: unknown[]) => {
    list.forEach((part, index) => {
      if (!part || typeof part !== "object") return;
      const p = part as { type?: string; content?: unknown };
      if (p.type === "image" || p.type === "image_url") spots.push({ parent: list, index });
      else if (Array.isArray(p.content)) visit(p.content);
    });
  };
  for (const m of messages) if (Array.isArray(m.content)) visit(m.content);
  for (const spot of spots.slice(0, Math.max(0, spots.length - KEEP_IMAGES))) spot.parent[spot.index] = { type: "text", text: IMAGE_GONE };
}
