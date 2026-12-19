// Run: bash .superpowers/all.sh listPrices
// Clowder only knew prices for Claude, so DeepSeek, Gemini or Groq spend showed "—" and budgets never counted it.
// Models it doesn't know now take OpenRouter's public list price (spec docs/superpowers/specs/2026-12-19-cost-forecast-design.md).
import assert from "node:assert/strict";
import type { Price } from "../types";
import { listPricesStale, matchListPrice, parseListPrices } from "./listPrices";
import { costFor, priceSource, setListPrices } from "./pricing";

const r6 = (n: number | undefined) => (n === undefined ? undefined : Math.round(n * 1e6) / 1e6);
const round = (p: Price | undefined) => p && Object.fromEntries(Object.entries(p).map(([k, v]) => [k, r6(v as number)]));

const json = {
  data: [
    { id: "~deepseek/deepseek-flash-latest", pricing: { prompt: "0.000000034", completion: "0.00000075", input_cache_read: "0.000000018" } },
    { id: "deepseek/deepseek-v4-pro", pricing: { prompt: "0.000000881228", completion: "0.0000015082" } },
    { id: "openai/gpt-oss-20b", pricing: { prompt: "0.00000003", completion: "0.00000015" } },
    { id: "google/gemini-3.5-flash-lite", pricing: { prompt: "0.0000003", completion: "0.0000025" } },
    { id: "deepseek/deepseek-v4-pro:batch", pricing: { prompt: "0.00000001", completion: "0.00000001" } },
    { id: "~unbiased/pareto-latest", pricing: { prompt: "-1", completion: "-1" } },
    { id: "junk", pricing: { prompt: "abc", completion: "1" } },
  ],
};
const list = parseListPrices(json);
assert.deepEqual(round(list["~deepseek/deepseek-flash-latest"]), { input: 0.034, output: 0.75, cacheRead: 0.018 });
assert.deepEqual(round(list["deepseek/deepseek-v4-pro"]), { input: 0.881228, output: 1.5082 }, "no cache price: none set");
for (const gone of ["deepseek/deepseek-v4-pro:batch", "~unbiased/pareto-latest", "junk"]) assert.ok(!(gone in list), gone);
assert.equal(r6(matchListPrice("deepseek-flash", "deepseek", list)?.output), 0.75, "OpenRouter alias");
assert.equal(r6(matchListPrice("deepseek-v4-pro", "deepseek", list)?.input), 0.881228, "vendor prefix");
assert.equal(r6(matchListPrice("openai/gpt-oss-20b", "groq", list)?.input), 0.03, "id with a slash");
assert.equal(r6(matchListPrice("gemini-3.5-flash-lite", "gemini", list)?.output), 2.5, "Google");
assert.equal(matchListPrice("mystery", "deepseek", list), null);
assert.equal(matchListPrice("gpt-oss-20b", "groq", list), null, "Groq ids carry their vendor");
assert.deepEqual(parseListPrices(null), {});
assert.deepEqual(parseListPrices({ data: "x" }), {});
assert.deepEqual(parseListPrices({ data: [null, { id: 3 }, { id: "a/b" }] }), {});

setListPrices(list);
const ds = { kind: "deepseek" } as const;
assert.equal(priceSource("deepseek-flash", ds, {}), "list");
assert.equal(priceSource("deepseek-flash", ds, { "deepseek-flash": { input: 1, output: 2 } }), "yours");
assert.equal(priceSource("anything", { kind: "chatgpt" }, {}), "free");
assert.equal(priceSource("claude-haiku-5-5", { kind: "anthropic" }, {}), "built-in");
assert.equal(priceSource("mystery", ds, {}), null);
// cache reads at the list's cache price, else 10% of input
assert.equal(costFor({ model: "deepseek-flash", input: 1_000_000, output: 0, cacheRead: 1_000_000 }, ds, {})!.toFixed(3), "0.052");
assert.equal(costFor({ model: "deepseek-v4-pro", input: 0, output: 0, cacheRead: 1_000_000 }, ds, {})!.toFixed(4), "0.0881");
assert.ok(listPricesStale(undefined, 0) && listPricesStale(0, 86_400_001) && !listPricesStale(0, 1000));
console.log("listPrices checks passed");
