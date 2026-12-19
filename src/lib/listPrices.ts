/**
 * OpenRouter's public price list (https://openrouter.ai/api/v1/models, no key), for models Clowder has no price for.
 * Spec: docs/superpowers/specs/2026-12-19-cost-forecast-design.md. Pure, plus a small localStorage cache.
 */
import type { Price } from "../types";

/** OpenRouter id → $ per million tokens */
export type ListPrices = Record<string, Price>;

export const LIST_PRICES_URL = "https://openrouter.ai/api/v1/models";
export const LIST_PRICES_KEY = "clowder.listPrices";
const DAY = 86_400_000;

/** A per-token price string as $ per million, or null when it's missing, not a number or negative ("varies"). */
function perMillion(v: unknown): number | null {
  const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
}

export function parseListPrices(json: unknown): ListPrices {
  const rows = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) return {};
  const out: ListPrices = {};
  for (const row of rows) {
    const id = (row as { id?: unknown } | null)?.id;
    const pricing = (row as { pricing?: Record<string, unknown> } | null)?.pricing;
    // :batch, :tee, :free are other offers of the same model, never what a plain request costs
    if (typeof id !== "string" || id.includes(":") || !pricing) continue;
    const input = perMillion(pricing.prompt);
    const output = perMillion(pricing.completion);
    if (input === null || output === null) continue;
    const cacheRead = perMillion(pricing.input_cache_read);
    out[id] = cacheRead === null ? { input, output } : { input, output, cacheRead };
  }
  return out;
}

/** OpenRouter's vendor prefix for a connection kind (Groq and OpenRouter ids already carry one). */
const VENDOR: Record<string, string> = { deepseek: "deepseek", gemini: "google", openai: "openai", anthropic: "anthropic", xai: "x-ai" };

export function matchListPrice(model: string, kind: string | undefined, list: ListPrices): Price | null {
  if (model.includes("/")) return list[model] ?? null;
  const vendor = kind ? VENDOR[kind] : undefined;
  if (!vendor) return null;
  return list[`${vendor}/${model}`] ?? list[`~${vendor}/${model}-latest`] ?? null;
}

export function listPricesStale(at: number | undefined, now: number): boolean {
  return at === undefined || now - at > DAY;
}

export function readListPriceCache(): { at: number; list: ListPrices } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LIST_PRICES_KEY) ?? "null") as { at?: unknown; list?: unknown } | null;
    if (!raw || typeof raw.at !== "number" || !raw.list || typeof raw.list !== "object") return null;
    return { at: raw.at, list: raw.list as ListPrices };
  } catch {
    return null;
  }
}

export function writeListPriceCache(at: number, list: ListPrices): void {
  try {
    localStorage.setItem(LIST_PRICES_KEY, JSON.stringify({ at, list }));
  } catch {
    /* storage full or blocked: refetched next time */
  }
}
