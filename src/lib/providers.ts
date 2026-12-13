import type { ModelEntry, ProviderConnection, ProviderKind } from "../types";

/** Sign in with ChatGPT: plan usage goes through the Responses API at this address. */
export const CHATGPT_BASE_URL = "https://api.openai.com/v1";
/** The vault id of the ChatGPT plan's access token (one ChatGPT account per app). */
export const CHATGPT_VAULT_ID = "chatgpt";

/** Clowder credits: the crew's pool, spent through OpenRouter with a key made for this crewmate. */
export const CREDITS_VAULT_ID = "credits";
export const CREDITS_OUT_MESSAGE = "You're out of Clowder credits. Buy more in Plan & billing.";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface ProviderPreset {
  kind: ProviderKind;
  name: string;
  blurb: string;
  baseUrl: string;
  /** false for local servers such as Ollama */
  needsKey: boolean;
  keyPlaceholder: string;
  keyUrl?: string;
  color: string;
  glyph: string;
  /** "anthropic" talks the Messages API; everything else is OpenAI-compatible */
  protocol: "anthropic" | "openai";
  /** connected by signing in to the user's own plan instead of pasting a key */
  signIn?: boolean;
  /** a starting list; "Fetch models" replaces it with the provider's live list */
  suggested: ModelEntry[];
}

export const PRESETS: ProviderPreset[] = [
  {
    kind: "chatgpt",
    name: "ChatGPT plan",
    blurb: "Use the ChatGPT plan you already pay for. No API key.",
    baseUrl: CHATGPT_BASE_URL,
    needsKey: false,
    keyPlaceholder: "not needed",
    color: "#10a37f",
    glyph: "◎",
    protocol: "openai",
    signIn: true,
    suggested: [],
  },
  {
    kind: "credits",
    name: "Clowder credits",
    blurb: "Credits from your crew's plan or ones you bought. No API key.",
    baseUrl: OPENROUTER_BASE_URL,
    needsKey: false,
    keyPlaceholder: "not needed",
    color: "#8b7cf6",
    glyph: "◈",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "anthropic",
    name: "Anthropic",
    blurb: "Claude models through the Claude API",
    baseUrl: "https://api.anthropic.com",
    needsKey: true,
    keyPlaceholder: "sk-ant-…",
    keyUrl: "https://platform.claude.com/settings/keys",
    color: "#d97757",
    glyph: "✳",
    protocol: "anthropic",
    suggested: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
      { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
    ],
  },
  {
    kind: "openai",
    name: "OpenAI",
    blurb: "GPT models via the Chat Completions API",
    baseUrl: "https://api.openai.com/v1",
    needsKey: true,
    keyPlaceholder: "sk-…",
    keyUrl: "https://platform.openai.com/api-keys",
    color: "#10a37f",
    glyph: "◎",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "gemini",
    name: "Google Gemini",
    blurb: "Gemini through Google's OpenAI-compatible endpoint",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    needsKey: true,
    keyPlaceholder: "AIza…",
    keyUrl: "https://aistudio.google.com/apikey",
    color: "#4f8df5",
    glyph: "✦",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "openrouter",
    name: "OpenRouter",
    blurb: "Hundreds of models behind one key",
    baseUrl: "https://openrouter.ai/api/v1",
    needsKey: true,
    keyPlaceholder: "sk-or-…",
    keyUrl: "https://openrouter.ai/keys",
    color: "#8b7cf6",
    glyph: "⇄",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "groq",
    name: "Groq",
    blurb: "Very fast open-weight models",
    baseUrl: "https://api.groq.com/openai/v1",
    needsKey: true,
    keyPlaceholder: "gsk_…",
    keyUrl: "https://console.groq.com/keys",
    color: "#f55036",
    glyph: "G",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "mistral",
    name: "Mistral",
    blurb: "Mistral and Codestral models",
    baseUrl: "https://api.mistral.ai/v1",
    needsKey: true,
    keyPlaceholder: "…",
    keyUrl: "https://console.mistral.ai/api-keys",
    color: "#ff8a00",
    glyph: "M",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "deepseek",
    name: "DeepSeek",
    blurb: "DeepSeek chat and reasoner",
    baseUrl: "https://api.deepseek.com/v1",
    needsKey: true,
    keyPlaceholder: "sk-…",
    color: "#4d6bfe",
    glyph: "D",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "xai",
    name: "xAI",
    blurb: "Grok models",
    baseUrl: "https://api.x.ai/v1",
    needsKey: true,
    keyPlaceholder: "xai-…",
    color: "#d4d4d4",
    glyph: "X",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "together",
    name: "Together AI",
    blurb: "Open models, hosted",
    baseUrl: "https://api.together.xyz/v1",
    needsKey: true,
    keyPlaceholder: "…",
    color: "#0f6fff",
    glyph: "T",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "ollama",
    name: "Ollama",
    blurb: "Models running on this computer",
    baseUrl: "http://localhost:11434/v1",
    needsKey: false,
    keyPlaceholder: "not needed",
    color: "#e5e5e5",
    glyph: "◐",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "lmstudio",
    name: "LM Studio",
    blurb: "Local server from LM Studio",
    baseUrl: "http://localhost:1234/v1",
    needsKey: false,
    keyPlaceholder: "not needed",
    color: "#6c8cff",
    glyph: "▣",
    protocol: "openai",
    suggested: [],
  },
  {
    kind: "custom",
    name: "Custom endpoint",
    blurb: "Any OpenAI-compatible /chat/completions API",
    baseUrl: "https://",
    needsKey: true,
    keyPlaceholder: "optional",
    color: "#a1a1a1",
    glyph: "{}",
    protocol: "openai",
    suggested: [],
  },
];

/** Always available, needs nothing: canned replies so the app works offline. */
export const DEMO_CONNECTION: ProviderConnection = {
  id: "demo",
  kind: "demo",
  name: "Offline demo",
  baseUrl: "",
  models: [{ id: "tombot-demo", label: "Clowder demo (no API)" }],
  enabled: true,
  hasKey: false,
  createdAt: 0,
};

export const DEMO_MODEL = "demo::tombot-demo";

export function presetFor(kind: ProviderKind): ProviderPreset | undefined {
  return PRESETS.find((p) => p.kind === kind);
}

/** ChatGPT plans only answer on the Responses API, not Chat Completions. */
export function usesResponses(kind: ProviderKind): boolean {
  return kind === "chatgpt";
}

export function protocolFor(kind: ProviderKind): "anthropic" | "openai" | "demo" {
  if (kind === "demo") return "demo";
  return presetFor(kind)?.protocol ?? "openai";
}

export function splitModelRef(ref: string): { connectionId: string; modelId: string } {
  const at = ref.indexOf("::");
  if (at < 0) return { connectionId: "demo", modelId: "tombot-demo" };
  return { connectionId: ref.slice(0, at), modelId: ref.slice(at + 2) };
}

export function modelRef(connectionId: string, modelId: string): string {
  return `${connectionId}::${modelId}`;
}

export function allConnections(list: ProviderConnection[]): ProviderConnection[] {
  return [...list, DEMO_CONNECTION];
}

export function resolveModel(
  ref: string,
  list: ProviderConnection[],
): { connection: ProviderConnection; model: ModelEntry } {
  const { connectionId, modelId } = splitModelRef(ref);
  const connection = allConnections(list).find((c) => c.id === connectionId && c.enabled);
  if (!connection) return { connection: DEMO_CONNECTION, model: DEMO_CONNECTION.models[0]! };
  const model = connection.models.find((m) => m.id === modelId) ?? {
    id: modelId,
    label: modelId,
  };
  return { connection, model };
}

/** The look of a connection in rails and pills. */
export function brandOf(connection: ProviderConnection): { color: string; glyph: string } {
  if (connection.kind === "demo") return { color: "#8a8a8a", glyph: "◇" };
  const preset = presetFor(connection.kind);
  return { color: preset?.color ?? "#a1a1a1", glyph: preset?.glyph ?? "•" };
}

export function prettyModelName(id: string): string {
  return id
    .replace(/^models\//, "")
    .replace(/[-_]/g, " ")
    .replace(/\b(\w)/g, (c) => c.toUpperCase());
}

/* ------------------------------------------------- help choosing one */

/** A short label on each provider card, so the choice is easier. */
export const PROVIDER_TAGS: Partial<Record<ProviderKind, { label: string; tone: "best" | "free" | "cheap" | "local" | "many" }>> = {
  chatgpt: { label: "No key", tone: "free" },
  anthropic: { label: "Best results", tone: "best" },
  gemini: { label: "Free tier", tone: "free" },
  groq: { label: "Free tier", tone: "free" },
  deepseek: { label: "Low cost", tone: "cheap" },
  openrouter: { label: "Many models", tone: "many" },
  ollama: { label: "Free · on this computer", tone: "local" },
  lmstudio: { label: "Free · on this computer", tone: "local" },
};

/** "Not sure? Start here": the three picks shown first, with the honest trade-off. */
export const START_HERE: { kind: ProviderKind; title: string; why: string; caveat: string }[] = [
  {
    kind: "gemini",
    title: "Free to try",
    why: "Google Gemini offers a free tier with daily limits, enough to try Clowder properly.",
    caveat: "On the free tier, Google may use what you send to improve its products.",
  },
  {
    kind: "anthropic",
    title: "Best results",
    why: "Claude gives the most reliable answers and is best at using tools. Pay as you go.",
    caveat: "Needs a payment method; set a monthly limit in Settings → Spending.",
  },
  {
    kind: "ollama",
    title: "Private and free",
    why: "Runs a model on this computer, so nothing you write leaves it.",
    caveat: "Needs the free Ollama app, a model download and a fairly powerful PC. Slower and less capable.",
  },
];

/** How to get going with a provider, in three plain steps. */
export function setupSteps(preset: { name: string; needsKey: boolean; kind: ProviderKind }): string[] {
  if (preset.kind === "chatgpt")
    return [
      "Press Sign in with ChatGPT. Your browser opens on OpenAI's sign-in page.",
      "Sign in with the account that has your ChatGPT plan and allow Clowder.",
      "Come back here. Agents now run on your plan and its usage limits; nothing extra is charged.",
    ];
  if (preset.kind === "ollama")
    return ["Install Ollama from ollama.com and open it.", "Download a model: in a terminal run  ollama pull llama3.2", "Keep Ollama running, then press Test & connect."];
  if (preset.kind === "lmstudio") return ["Install LM Studio and download a model in it.", "Start its local server (Developer tab).", "Press Test & connect."];
  if (!preset.needsKey) return ["Start your local server.", "Check the address under Advanced.", "Press Test & connect."];
  return [`Click "Get a key" to open ${preset.name} and sign in.`, "Create an API key and copy it.", "Paste it below and press Test & connect. The key stays on this computer."];
}
