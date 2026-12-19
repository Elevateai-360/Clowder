// Run: bash .superpowers/all.sh listPriceFetch
// The public price list is fetched at most once a day; a failed fetch keeps the prices we had.
import assert from "node:assert/strict";
import { LIST_PRICES_KEY, LIST_PRICES_URL } from "../lib/listPrices";
import { makeListPriceRefresh } from "../lib/listPriceRefresh";
import { priceFor, setListPrices } from "../lib/pricing";

const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const body = (data: unknown[]) => new Response(JSON.stringify({ data }), { status: 200 });
const ds = { kind: "deepseek" } as const;
const flash = (out: string) => ({ id: "~deepseek/deepseek-flash-latest", pricing: { prompt: "0.0000001", completion: out } });

async function main() {
  // fresh cache: used, not refetched
  store.set(LIST_PRICES_KEY, JSON.stringify({ at: NOW - HOUR, list: { "~deepseek/deepseek-flash-latest": { input: 0.1, output: 0.5 } } }));
  const calls: string[] = [];
  let bumps = 0;
  let refresh = makeListPriceRefresh({ fetcher: async (u) => (calls.push(String(u)), body([flash("0.000001")])), now: () => NOW, bump: () => bumps++ });
  assert.equal(await refresh(), false);
  assert.equal(calls.length, 0, "not refetched");
  assert.equal(priceFor("deepseek-flash", ds, {})?.output, 0.5, "cached price in use");

  // stale cache: fetched once, saved, bumped
  setListPrices({});
  store.set(LIST_PRICES_KEY, JSON.stringify({ at: NOW - 25 * HOUR, list: { "~deepseek/deepseek-flash-latest": { input: 0.1, output: 0.5 } } }));
  refresh = makeListPriceRefresh({ fetcher: async (u) => (calls.push(String(u)), body([flash("0.000001")])), now: () => NOW, bump: () => bumps++ });
  const [a, b] = await Promise.all([refresh(), refresh()]);
  assert.deepEqual([a, b, calls], [true, true, [LIST_PRICES_URL]], "one fetch for two calls");
  assert.equal(bumps, 1);
  assert.equal(Math.round(priceFor("deepseek-flash", ds, {})!.output * 1e6) / 1e6, 1);
  assert.equal(JSON.parse(store.get(LIST_PRICES_KEY)!).at, NOW);

  // failures keep the old prices
  for (const fetcher of [async () => { throw new Error("offline"); }, async () => new Response("no", { status: 500 }), async () => body([])]) {
    store.set(LIST_PRICES_KEY, JSON.stringify({ at: NOW - 25 * HOUR, list: { "~deepseek/deepseek-flash-latest": { input: 0.1, output: 0.5 } } }));
    setListPrices({});
    refresh = makeListPriceRefresh({ fetcher: fetcher as typeof fetch, now: () => NOW, bump: () => bumps++ });
    assert.equal(await refresh(), false);
    assert.equal(priceFor("deepseek-flash", ds, {})?.output, 0.5, "old list still used");
  }
  assert.equal(bumps, 1);
  console.log("listPriceFetch checks passed");
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
