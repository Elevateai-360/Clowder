import Anthropic from "@anthropic-ai/sdk";
import type { ModelEntry, ProviderConnection, ThinkingLevel, ToolActivity } from "../types";
import { CHATGPT_VAULT_ID, CREDITS_OUT_MESSAGE, CREDITS_VAULT_ID, prettyModelName, protocolFor, usesResponses } from "./providers";
import { validateInput, type ClientTool, type ToolContext, type ToolSet } from "./tools";
import { keptInput, withCalls, type PastCall } from "./pastTools";
import { pruneWindowReads } from "./pruneReads";
import { onMac, runToolsetBatch, TOOLSET_ENTRY, TOOLSET_NAME, toolsetTools, canUseComputerToolset, type ToolsetState } from "./computerToolset";
import { proxyFetch } from "./transport";
import { placeholder } from "./vault";
import { clockTime, isPlanLimitCode, limitResetFrom, readPlanHeaders, type PlanSignal } from "./planShare";
import { clipOutside } from "./outsideData";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  /** tools this past reply used, before its text */
  calls?: PastCall[];
}

export interface StreamArgs {
  connection: ProviderConnection;
  modelId: string;
  system: string;
  turns: ChatTurn[];
  thinking: ThinkingLevel;
  /** OpenAI-style servers: send `reasoning_effort` (dropped and retried once if the server refuses it). Chats leave it unset. */
  reasoningEffort?: "low" | "medium" | "high";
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

/** A short copy of a tool's answer, kept with the message so a wrong step can be traced (its wrapper kept whole). */
function clip(text: string): string {
  return clipOutside(text, 600);
}

/** Run one client tool call with validation, reporting progress to the UI. */
export async function runClientTool(
  tools: ClientTool[],
  id: string,
  name: string,
  input: unknown,
  args: Pick<StreamArgs, "signal" | "toolContext" | "onTool">,
): Promise<{ text: string; isError: boolean; image?: ToolImage; halted?: boolean }> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { text: `Unknown tool "${name}".`, isError: true };
  const invalid = validateInput(tool, input);
  const record = (input ?? {}) as Record<string, unknown>;
  const detail = invalid ? undefined : tool.describe(record);
  if (invalid) {
    args.onTool?.({ id, name, detail: "invalid input", status: "error" });
    return { text: `Invalid input: ${invalid} Send the complete arguments again.`, isError: true };
  }
  const kept = keptInput(name, record, detail);
  args.onTool?.({ id, name, detail, status: "running", ...(kept ? { input: kept } : {}) });
  try {
    if (!args.toolContext) throw new Error("Tools are unavailable here.");
    const outcome = await tool.run(record, args.toolContext);
    args.onTool?.({
      id,
      name,
      detail: outcome.detail ?? detail,
      status: outcome.stopped ? "stopped" : outcome.held ? "held" : outcome.denied ? "denied" : outcome.isError ? "error" : "done",
      path: outcome.path,
      appConnection: outcome.appConnection,
      result: clip(outcome.text),
    });
    return {
      text: outcome.text,
      isError: !!outcome.isError,
      ...(outcome.image ? { image: outcome.image } : {}),
      // declined, held for the user or stopped: not an error, but a run of steps shouldn't go on after it
      ...(outcome.denied || outcome.held || outcome.stopped ? { halted: true } : {}),
    };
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
  // Claude's own computer toolset replaces the screen_* tools on models that know it
  const computer = toolsetTools(args.tools?.client ?? [], canUseComputerToolset(args.connection.kind, model));
  const clientTools = computer.runnable;
  const toolsetState: ToolsetState = { mac: onMac() };

  const tools: Anthropic.Beta.BetaToolUnion[] = [];
  // SDK 1.13 doesn't know this toolset's type
  if (computer.on) tools.push(TOOLSET_ENTRY as unknown as Anthropic.Beta.BetaToolUnion);
  if (args.tools?.serverWeb) {
    const modern = MODERN_WEB_MODELS.test(model);
    tools.push(
      { type: modern ? "web_search_20260209" : "web_search_20250305", name: "web_search", max_uses: 5 } as Anthropic.Beta.BetaToolUnion,
      { type: modern ? "web_fetch_20260209" : "web_fetch_20250910", name: "web_fetch", max_uses: 5 } as Anthropic.Beta.BetaToolUnion,
    );
  }
  for (const t of computer.declared) {
    tools.push({
      name: t.name,
      description: t.description,
      input_schema: t.schema,
      // stream large inputs (file contents) as they're generated; validated before running
      eager_input_streaming: true,
    } as Anthropic.Beta.BetaToolUnion);
  }

  // a toolset call and its result both carry toolset_name, or the API refuses the history
  const toolset = (c: { toolset?: true }) => (c.toolset ? { toolset_name: TOOLSET_NAME } : {});
  const messages: Anthropic.Beta.BetaMessageParam[] = withCalls(args.turns, computer.declared, tools.length > 0, computer.on).flatMap((t) => [
    ...(t.calls.length
      ? [
          { role: "assistant" as const, content: t.calls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.input, ...toolset(c) })) as Anthropic.Beta.BetaContentBlockParam[] },
          { role: "user" as const, content: t.calls.map((c) => ({ type: "tool_result" as const, tool_use_id: c.id, content: c.result, ...toolset(c) })) as Anthropic.Beta.BetaContentBlockParam[] },
        ]
      : []),
    { role: t.role, content: t.content },
  ]);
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
      // the toolset's actions first, one after another and stopping at a failure; then the rest as before
      const isToolset = (b: Anthropic.Beta.BetaToolUseBlock) => (b as { toolset_name?: string }).toolset_name === TOOLSET_NAME;
      const batch = await runToolsetBatch(
        calls.filter(isToolset),
        (c) =>
          runClientTool(clientTools, c.id, c.tool, c.input, {
            ...args,
            // the chat keeps the member and its input (when the call's input is kept), to send back as that call later
            onTool: (a) => args.onTool?.(a.input ? { ...a, toolset: { member: c.member, input: c.sent } } : a),
          }),
        toolsetState,
        args.signal,
      );
      const others = await Promise.all(
        calls.filter((c) => !isToolset(c)).map(async (call) => {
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
      const byId = new Map<string, unknown>([...batch, ...others].map((r) => [r.tool_use_id, r]));
      const results = calls.map((c) => byId.get(c.id));
      // every result for this turn goes back in one user message
      messages.push({ role: "user", content: results as Anthropic.Beta.BetaToolResultBlockParam[] });
      pruneImages(messages as unknown as { content: unknown }[]);
      pruneWindowReads(messages);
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
  // the crew's credits always use their own placeholder, whatever this connection's id is
  if (connection.kind === "credits") headers.authorization = `Bearer ${placeholder(CREDITS_VAULT_ID)}`;
  else if (connection.hasKey) headers.authorization = `Bearer ${placeholder(connection.id)}`;
  if (connection.kind === "openrouter" || connection.kind === "credits") headers["x-title"] = "Clowder";
  return headers;
}

/**
 * Readable messages from the host or the credits function about credits, passed through untouched:
 * anything naming Clowder credits, the sign-in messages, and "… Try again in a moment.".
 */
const CREDITS_PASS_THROUGH = /Clowder credits|Sign in to use|Sign in first\.$|Try again in a moment\.$/;

/** A failed request. The host's own readable messages about credits pass through untouched. */
function reachError(connection: ProviderConnection, error: unknown): ProviderError {
  const message = error instanceof Error ? error.message : String(error);
  if (connection.kind === "credits" && (message === CREDITS_OUT_MESSAGE || CREDITS_PASS_THROUGH.test(message))) return new ProviderError(message);
  return new ProviderError(`Couldn't reach ${connection.name}.`, message);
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
  let effort = args.reasoningEffort;
  const history = (calls: boolean): OpenAIMessage[] => [
    { role: "system", content: args.system },
    ...withCalls(args.turns, clientTools, calls).flatMap((t): OpenAIMessage[] => [
      ...(t.calls.length
        ? [
            { role: "assistant" as const, content: null, tool_calls: t.calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.input) } })) },
            ...t.calls.map((c) => ({ role: "tool" as const, tool_call_id: c.id, content: c.result })),
          ]
        : []),
      { role: t.role, content: t.content },
    ]),
  ];
  let pastCalls = !!toolSpecs && args.turns.some((t) => t.calls?.length);
  let messages = history(pastCalls);

  let text = "";
  let input = 0;
  let output = 0;
  let cacheRead = 0;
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
          ...(effort ? { reasoning_effort: effort } : {}),
          ...(toolSpecs ? { tools: toolSpecs } : {}),
          messages,
        }),
        signal: args.signal,
      });
    } catch (error) {
      if (args.signal.aborted) throw error;
      throw reachError(connection, error);
    }

    if (!res.ok) {
      const detail = await readError(res);
      // compatible servers vary: retry once without the optional parts they reject
      if (res.status === 400 && effort && /reasoning/i.test(detail)) {
        effort = undefined;
        step--;
        continue;
      }
      if (res.status === 400 && includeUsage && /stream_options|include_usage/i.test(detail)) {
        includeUsage = false;
        step--;
        continue;
      }
      // past calls go before the tools themselves: an agent without tools is worse off than one without that history
      if (res.status === 400 && pastCalls && step === 0) {
        pastCalls = false;
        messages = history(false);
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
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number } | null;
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
        const sent = json.usage.prompt_tokens ?? 0;
        // DeepSeek's name for what it had cached, and charges much less for. Others leave it out
        const cached = Math.min(sent, json.usage.prompt_cache_hit_tokens ?? 0);
        input += sent - cached;
        cacheRead += cached;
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
    pruneWindowReads(messages);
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
  if (!input && !cacheRead) input = Math.ceil((args.system.length + args.turns.reduce((n, t) => n + t.content.length, 0)) / 4);
  return { text, input, output, cacheRead, servedBy };
}

/* --------------------------------------------- Responses API (ChatGPT plan) */

const MANAGE_USAGE = "https://chatgpt.com/settings/usage";

/**
 * Who hears what ChatGPT responses say about the plan (its usage windows, or that the limit was reached), for
 * keeping background work under its share. The desktop app's main process passes it on to the page.
 */
let planObserver: ((connectionId: string, signal: PlanSignal) => void) | null = null;

export function setPlanObserver(fn: ((connectionId: string, signal: PlanSignal) => void) | null): void {
  planObserver = fn;
}

function tellPlan(connectionId: string, signal: PlanSignal): void {
  try {
    planObserver?.(connectionId, signal);
  } catch {
    /* a listener's problem is never the reply's */
  }
}

/** OpenAI's plan error codes, in words people can act on. `resetsAt`: when a usage limit resets, if known. */
function planError(status: number, code: string | undefined, detail: string, resetsAt?: number): ProviderError {
  switch (code) {
    case "usage_limit_reached":
    case "subscription_sharing_usage_limit_exceeded":
      return new ProviderError(
        resetsAt
          ? `You've reached your ChatGPT plan's usage limit. It resets at ${clockTime(resetsAt, Date.now())}; until then switch this agent to another provider.`
          : `You've reached your ChatGPT plan's usage limit. See when it resets at ${MANAGE_USAGE}, or switch this agent to another provider.`,
        detail,
      );
    case "subscription_sharing_user_not_eligible":
      return new ProviderError("This ChatGPT account's plan can't be used in other apps. Use another provider for this agent.", detail);
    case "subscription_sharing_invalid_user":
      return new ProviderError("Your ChatGPT sign-in is no longer valid. Sign in again in AI providers → ChatGPT plan.", detail);
    case "subscription_sharing_usage_unavailable":
    case "subscription_sharing_user_unavailable":
      return new ProviderError("ChatGPT plan usage is busy right now. Try again in a moment.", detail);
  }
  if (status === 401) return new ProviderError("OpenAI didn't accept the ChatGPT sign-in. Sign in again in AI providers → ChatGPT plan.", detail);
  if (status === 403) return new ProviderError("OpenAI didn't allow this request on your ChatGPT plan (it can depend on your region or plan).", detail);
  if (status === 503) return new ProviderError("ChatGPT plan usage is unavailable right now. Try again shortly.", detail);
  return new ProviderError(statusMessage(status, "ChatGPT"), detail);
}

type ResponsesItem = Record<string, unknown>;

async function streamResponses(args: StreamArgs): Promise<StreamResult> {
  const { connection } = args;
  const clientTools = args.tools?.client ?? [];
  const tools = clientTools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.schema }));
  // optional parts OpenAI may refuse on a plan (it names them in error.param); dropped on the first refusal
  const optional: Record<string, unknown> = {
    ...(args.thinking !== "auto" ? { reasoning: { effort: args.thinking } } : {}),
    include: ["reasoning.encrypted_content"],
  };
  // no system-role items on a plan: the system prompt goes in `instructions`
  const history = (calls: boolean): ResponsesItem[] =>
    withCalls(args.turns, clientTools, calls).flatMap((t): ResponsesItem[] => [
      ...t.calls.map((c) => ({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) })),
      ...t.calls.map((c) => ({ type: "function_call_output", call_id: c.id, output: c.result })),
      { type: "message", role: t.role, content: t.content },
    ]);
  let pastCalls = tools.length > 0 && args.turns.some((t) => t.calls?.length);
  let input = history(pastCalls);

  let text = "";
  let input_tokens = 0;
  let output_tokens = 0;
  let cacheRead = 0;
  let servedBy: string | undefined;
  let finished = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    let res: Response;
    try {
      res = await proxyFetch(`${base(connection)}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${placeholder(CHATGPT_VAULT_ID)}` },
        body: JSON.stringify({
          model: args.modelId,
          instructions: args.system,
          input,
          store: false,
          stream: true,
          ...(tools.length ? { tools } : {}),
          ...optional,
        }),
        signal: args.signal,
      });
    } catch (error) {
      if (args.signal.aborted) throw error;
      throw new ProviderError("Couldn't reach OpenAI.", error instanceof Error ? error.message : String(error));
    }

    const header = (name: string) => res.headers?.get?.(name) ?? null;
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      let err: { code?: string; type?: string; param?: string; message?: string; resets_at?: unknown; resets_in_seconds?: unknown } = {};
      try {
        const json = JSON.parse(raw) as { error?: typeof err; detail?: string };
        err = json.error ?? { message: json.detail };
      } catch {
        /* not JSON */
      }
      const code = err.code ?? err.type;
      if (isPlanLimitCode(code)) {
        const until = limitResetFrom(err, header, Date.now());
        tellPlan(connection.id, { kind: "limit", ...(until ? { until } : {}) });
        throw planError(res.status, code, err.message ?? raw.slice(0, 400), until);
      }
      // a field the plan doesn't support: drop it and ask again (once per field)
      const field = err.param?.split(".")[0];
      if (res.status === 400 && field && field in optional) {
        delete optional[field];
        step--;
        continue;
      }
      // past tool calls it won't take: send the words alone
      if (res.status === 400 && pastCalls && step === 0) {
        pastCalls = false;
        input = history(false);
        step--;
        continue;
      }
      throw planError(res.status, err.code, err.message ?? raw.slice(0, 400));
    }
    if (!res.body) throw new ProviderError("OpenAI sent an empty response.");
    // the plan's usage windows, when the response carries them
    const windows = readPlanHeaders(header, Date.now());
    if (windows) tellPlan(connection.id, { kind: "reading", windows });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let stepText = "";
    let completed = false;
    const outputs: ResponsesItem[] = [];

    const handle = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let ev: {
        type?: string;
        delta?: string;
        item?: ResponsesItem;
        response?: { model?: string; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } }; error?: { code?: string; message?: string }; incomplete_details?: { reason?: string } };
        code?: string;
        message?: string;
      };
      try {
        ev = JSON.parse(data);
      } catch {
        return;
      }
      if (ev.type === "response.output_text.delta" && ev.delta) {
        if (!stepText && text && !text.endsWith("\n")) {
          text += "\n\n";
          args.onText("\n\n");
        }
        stepText += ev.delta;
        text += ev.delta;
        args.onText(ev.delta);
      } else if (ev.type === "response.output_item.done" && ev.item) {
        outputs.push(ev.item);
      } else if (ev.type === "response.completed") {
        completed = true;
        if (ev.response?.model) servedBy = ev.response.model;
        const usage = ev.response?.usage;
        const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
        input_tokens += (usage?.input_tokens ?? 0) - cached;
        cacheRead += cached;
        output_tokens += usage?.output_tokens ?? 0;
      } else if (ev.type === "response.failed") {
        const e = ev.response?.error;
        if (isPlanLimitCode(e?.code)) tellPlan(connection.id, { kind: "limit" });
        throw planError(0, e?.code, e?.message ?? "The reply failed.");
      } else if (ev.type === "response.incomplete") {
        throw new ProviderError("ChatGPT stopped before finishing the reply.", ev.response?.incomplete_details?.reason);
      } else if (ev.type === "error") {
        if (isPlanLimitCode(ev.code)) tellPlan(connection.id, { kind: "limit" });
        throw planError(0, ev.code, ev.message ?? "The reply failed.");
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
    // only a completed response counts; a dropped stream is a failure
    if (!completed) throw new ProviderError("The connection to ChatGPT dropped mid-reply. Try again.");

    // the whole turn goes back next time (store:false keeps nothing on OpenAI's side);
    // reasoning only when it came with its encrypted content
    for (const item of outputs) {
      if (item.type === "reasoning" && !item.encrypted_content) continue;
      input.push(item);
    }
    const calls = outputs.filter((o) => o.type === "function_call") as { call_id: string; name: string; arguments?: string }[];
    if (!calls.length) {
      finished = true;
      break;
    }

    const results = await Promise.all(
      calls.map(async (call) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(call.arguments || "{}");
        } catch {
          return { id: call.call_id, text: "Invalid JSON arguments — send them again.", isError: true };
        }
        const result = await runClientTool(clientTools, call.call_id, call.name, parsed, args);
        return { id: call.call_id, ...result };
      }),
    );
    for (const r of results) input.push({ type: "function_call_output", call_id: r.id, output: r.text });
    pruneWindowReads(input);
    // tool outputs carry text only, so screenshots follow in one user message
    const pictures = results.filter((r) => r.image);
    if (pictures.length) {
      input.push({
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: pictures.length === 1 ? "The screenshot from that tool call:" : "The screenshots from those tool calls, in order:" },
          ...pictures.map((r) => ({ type: "input_image", image_url: `data:${r.image!.mediaType};base64,${r.image!.data}` })),
        ],
      });
      pruneImages(input as unknown as { content: unknown }[]);
    }
  }
  if (!finished) text += stepLimitNote(args, text);
  return { text, input: input_tokens, output: output_tokens, cacheRead, servedBy };
}

/** The models this ChatGPT account may use (GET /v1/models, `models[].slug`). */
async function listPlanModels(connection: ProviderConnection): Promise<ModelEntry[]> {
  let res: Response;
  try {
    res = await proxyFetch(`${base(connection)}/models`, { method: "GET", headers: { authorization: `Bearer ${placeholder(CHATGPT_VAULT_ID)}` } });
  } catch (error) {
    throw new ProviderError("Couldn't reach OpenAI.", error instanceof Error ? error.message : String(error));
  }
  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let code: string | undefined;
    try {
      code = (JSON.parse(raw) as { error?: { code?: string } }).error?.code;
    } catch {
      /* not JSON */
    }
    throw planError(res.status, code, raw.slice(0, 400));
  }
  const json = (await res.json()) as { models?: { slug?: string; display_name?: string; visibility?: string }[]; data?: { id: string }[] };
  const rows = json.models
    ? json.models.filter((m) => m.slug && (!m.visibility || m.visibility === "list")).map((m) => ({ id: m.slug!, label: m.display_name || prettyModelName(m.slug!) }))
    : (json.data ?? []).map((m) => ({ id: m.id, label: prettyModelName(m.id) }));
  return rows;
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
  if (usesResponses(args.connection.kind)) return streamResponses(args);
  return streamOpenAI(args);
}

export async function listModels(connection: ProviderConnection): Promise<ModelEntry[]> {
  const protocol = protocolFor(connection.kind);
  if (protocol === "demo") return connection.models;
  if (usesResponses(connection.kind)) return listPlanModels(connection);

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
    throw reachError(connection, error);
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
 * tool results, OpenAI image_url parts, Responses input_image parts) with a short note, in place.
 */
export function pruneImages(messages: { content: unknown }[]): void {
  const spots: { parent: unknown[]; index: number }[] = [];
  const visit = (list: unknown[]) => {
    list.forEach((part, index) => {
      if (!part || typeof part !== "object") return;
      const p = part as { type?: string; content?: unknown };
      if (p.type === "image" || p.type === "image_url" || p.type === "input_image") spots.push({ parent: list, index });
      else if (Array.isArray(p.content)) visit(p.content);
    });
  };
  for (const m of messages) if (Array.isArray(m.content)) visit(m.content);
  for (const spot of spots.slice(0, Math.max(0, spots.length - KEEP_IMAGES))) spot.parent[spot.index] = { type: "text", text: IMAGE_GONE };
}
