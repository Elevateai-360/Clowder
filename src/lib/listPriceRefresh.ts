import { LIST_PRICES_URL, listPricesStale, parseListPrices, readListPriceCache, writeListPriceCache } from "./listPrices";
import { setListPrices } from "./pricing";

/**
 * Loads the cached list prices, and refetches the public list when it's over a day old. A failed fetch keeps
 * what we had. Resolves true when new prices arrived. Calls made while one runs share it.
 */
export function makeListPriceRefresh(deps: { fetcher: typeof fetch; now: () => number; bump: () => void }): () => Promise<boolean> {
  let loaded = false;
  let running: Promise<boolean> | null = null;
  const run = async (): Promise<boolean> => {
    const cached = readListPriceCache();
    if (!loaded && cached) setListPrices(cached.list);
    loaded = true;
    if (!listPricesStale(cached?.at, deps.now())) return false;
    try {
      const res = await deps.fetcher(LIST_PRICES_URL);
      if (!res.ok) return false;
      const list = parseListPrices(await res.json());
      if (!Object.keys(list).length) return false;
      writeListPriceCache(deps.now(), list);
      setListPrices(list);
      deps.bump();
      return true;
    } catch {
      return false;
    }
  };
  return () => (running ??= run().finally(() => (running = null)));
}
