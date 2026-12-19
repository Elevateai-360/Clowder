import { makeListPriceRefresh } from "../lib/listPriceRefresh";
import { proxyFetch } from "../lib/transport";
import { setState } from "./store";

/** OpenRouter's public price list for models Clowder has no price for; at most once a day. */
export const refreshListPrices = makeListPriceRefresh({
  fetcher: proxyFetch,
  now: Date.now,
  bump: () => setState((s) => ({ listPricesEpoch: (s.listPricesEpoch ?? 0) + 1 })),
});
