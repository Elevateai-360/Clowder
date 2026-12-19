import { useMemo } from "react";
import { forecastThreadsKey, type ForecastState } from "../lib/costForecast";
import { getState, useApp } from "./store";

/**
 * What the cost forecast reads, redrawn when any of it changes (new list prices included). Threads count only when a
 * thread starts, gets a message or finishes: streamed words change `threads` many times a second.
 */
export function useForecastState(): ForecastState {
  const automations = useApp((s) => s.automations);
  const threadsKey = useApp((s) => forecastThreadsKey(s.threads));
  const usage = useApp((s) => s.usage);
  const bots = useApp((s) => s.bots);
  const connections = useApp((s) => s.connections);
  const prefs = useApp((s) => s.prefs);
  const epoch = useApp((s) => s.listPricesEpoch);
  return useMemo(
    () => ({ automations, threads: getState().threads, usage, bots, connections, prefs }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- threadsKey stands for threads; epoch: prices live outside the store
    [automations, threadsKey, usage, bots, connections, prefs, epoch],
  );
}
