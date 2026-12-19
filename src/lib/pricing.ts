import type { Price, ProviderConnection, UsageRecord } from "../types";
import { matchListPrice, type ListPrices } from "./listPrices";

/**
 * Anthropic list prices, $ per million tokens (first-party API). Other
 * providers change prices often, so they are entered in Settings → Spending.
 */
const ANTHROPIC: [RegExp, Price][] = [
  [/claude-(fable|mythos)-5-2/, { input: 8, output: 40 }],
  [/claude-(fable|mythos)-5(-1)?\b/, { input: 10, output: 50 }],
  [/claude-opus-5-5/, { input: 4, output: 20 }],
  [/claude-opus-(5|4-[5-8])/, { input: 5, output: 25 }],
  [/claude-sonnet-5/, { input: 2, output: 10 }],
  [/claude-sonnet-4/, { input: 3, output: 15 }],
  [/claude-haiku-5-5/, { input: 0.1, output: 0.5 }],
  [/claude-haiku-4/, { input: 1, output: 5 }],
];

// local models, the demo, and the user's ChatGPT plan (paid by their subscription, not per token)
const FREE_KINDS = new Set(["ollama", "lmstudio", "demo", "chatgpt"]);

/** OpenRouter's public list prices, last fetched (state/listPrices.ts keeps this fresh). */
let listPrices: ListPrices = {};

export function setListPrices(list: ListPrices): void {
  listPrices = list;
}

export type PriceSource = "yours" | "free" | "built-in" | "list";

/** Where a model's price comes from, first hit wins; null when nobody has told us. */
export function priceSource(
  model: string,
  connection: Pick<ProviderConnection, "kind"> | undefined,
  overrides: Record<string, Price>,
): PriceSource | null {
  if (overrides[model]) return "yours";
  if (connection && FREE_KINDS.has(connection.kind)) return "free";
  if (ANTHROPIC.some(([pattern]) => pattern.test(model))) return "built-in";
  return matchListPrice(model, connection?.kind, listPrices) ? "list" : null;
}

/** The price for a model, or null when nobody has told us. */
export function priceFor(
  model: string,
  connection: Pick<ProviderConnection, "kind"> | undefined,
  overrides: Record<string, Price>,
): Price | null {
  if (overrides[model]) return overrides[model]!;
  if (connection && FREE_KINDS.has(connection.kind)) return { input: 0, output: 0 };
  for (const [pattern, price] of ANTHROPIC) if (pattern.test(model)) return price;
  return matchListPrice(model, connection?.kind, listPrices);
}

/**
 * Clowder credits cost the crew list price times the server's markup. The host learns the markup
 * from the credits function; until then the server's default is assumed.
 */
export const DEFAULT_CREDITS_MARKUP = 1.25;
let creditsMarkup = DEFAULT_CREDITS_MARKUP;

export function setCreditsMarkup(markup: number): void {
  if (Number.isFinite(markup) && markup >= 1) creditsMarkup = markup;
}

/** What a connection charges over the price of its models: the markup for credits, else 1. */
export function markupFor(connection: Pick<ProviderConnection, "kind"> | undefined): number {
  return connection?.kind === "credits" ? creditsMarkup : 1;
}

/** What `usage` cost on `connection`, markup included; null when the model has no price. */
export function costFor(
  usage: Pick<UsageRecord, "input" | "output" | "cacheRead" | "model">,
  connection: Pick<ProviderConnection, "kind"> | undefined,
  overrides: Record<string, Price>,
): number | null {
  const cost = costOf(usage, priceFor(usage.model, connection, overrides));
  return cost === null ? null : cost * markupFor(connection);
}

export function costOf(
  usage: Pick<UsageRecord, "input" | "output" | "cacheRead">,
  price: Price | null,
): number | null {
  if (!price) return null;
  const cached = (usage.cacheRead ?? 0) * (price.cacheRead ?? price.input * 0.1);
  return (usage.input * price.input + cached + usage.output * price.output) / 1_000_000;
}

export function formatUsd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) return "—";
  if (amount === 0) return "$0";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 10) return `$${amount.toFixed(2)}`;
  return `$${amount.toFixed(0)}`;
}

/** Total spend since `since`, per connection; unpriced usage is counted separately. */
export function spendSince(
  usage: UsageRecord[],
  connections: ProviderConnection[],
  overrides: Record<string, Price>,
  since: number,
  filter: (r: UsageRecord) => boolean = () => true,
): { total: number; unpricedTokens: number } {
  let total = 0;
  let unpricedTokens = 0;
  for (const r of usage) {
    if (r.at < since || !filter(r)) continue;
    const connection = connections.find((c) => c.id === r.connectionId);
    const cost = costFor(r, connection, overrides);
    if (cost === null) unpricedTokens += r.input + r.output + (r.cacheRead ?? 0);
    else total += cost;
  }
  return { total, unpricedTokens };
}

export function startOfMonth(at = Date.now()): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}
