import { useSyncExternalStore } from "react";
import { externalSignature, type ExternalWatchStatus } from "../lib/externalEvents";
import { claimJob, shouldRunHere } from "../lib/devices";
import { getState } from "./store";
import { isRoutineRunning, isRoutineWaiting, runRoutine } from "./actions";

const statuses = new Map<string, ExternalWatchStatus>();
const listeners = new Set<() => void>();
function publish(id: string, status: ExternalWatchStatus) {
  if (JSON.stringify(statuses.get(id)) === JSON.stringify(status)) return;
  statuses.set(id, status); for (const fn of listeners) fn();
}
export function useExternalStatus(id: string) {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => statuses.get(id));
}
export function startExternalEvents(): () => void {
  const api = window.desktop?.events;
  if (!api) return () => undefined;
  let stopped = false, checking = false;
  const busy = new Set<string>();
  const tick = async () => {
    if (checking || stopped) return; checking = true;
    try {
      for (const a of getState().automations) {
        if (stopped) break;
        if (!a.enabled || a.trigger !== "external" || busy.has(a.id)) continue;
        try {
          if (!(await shouldRunHere(a.runOn ?? "any"))) { publish(a.id, { phase: "off", pending: 0, error: "Waiting for the selected device." }); continue; }
          const sig = externalSignature(a), status = await api.check(a.id, sig);
          if (stopped) break;
          publish(a.id, status);
          if (status.phase === "running" && status.flight) {
            // The renderer was reloaded. Never replay an ambiguous run.
            if (!status.flight.threadId || !getState().running[status.flight.threadId]) await api.complete(a.id, sig, status.flight.id, "The run was interrupted. Review its chat before resuming; it will not be repeated.");
          }
          // a routine waiting on the ChatGPT plan keeps its batch queued until it's clear
          if (!status.batch || status.phase !== "queued" || isRoutineRunning(a.id) || isRoutineWaiting(a.id, true)) continue;
          const latest = getState().automations.find((x) => x.id === a.id);
          if (!latest?.enabled || latest.trigger !== "external" || externalSignature(latest) !== sig) continue;
          // Persist in-flight first: a crash between claiming and execution must be reviewable.
          const batch = await api.begin(a.id, sig, status.batch.id, status.batch.records.map((r) => r.id));
          if (!batch) continue;
          busy.add(a.id); publish(a.id, { ...status, phase: "running", batch: undefined });
          void (async () => {
            let started = false;
            try {
              const stillEnabled = () => {
                const current = getState().automations.find((x) => x.id === a.id);
                if (stopped || !current?.enabled || current.trigger !== "external" || externalSignature(current) !== sig) throw Error("This watch changed before the run started.");
              };
              stillEnabled();
              const records = [];
              for (const record of batch.records) if (a.externalWatch?.kind === "file" || await claimJob(`external:${a.id}:${a.externalWatch?.armedAt}:${record.id}`, 7 * 86400)) records.push(record);
              if (!records.length) { await api.complete(a.id, sig, batch.id); return; }
              batch.records = records;
              await runRoutine(a.id, { externalBatch: batch, onStarted: async (thread) => { stillEnabled(); await api.link(a.id, sig, batch.id, thread); stillEnabled(); started = true; } });
              const outcome = getState().automations.find((x) => x.id === a.id)?.lastOutcome;
              await api.complete(a.id, sig, batch.id, started && outcome?.ok ? undefined : outcome?.summary ?? "The run did not finish. Review its chat before resuming.");
            } catch (e) { await api.complete(a.id, sig, batch.id, e instanceof Error ? e.message : "The run failed. Review before resuming.").catch(() => undefined); }
            finally { busy.delete(a.id); }
          })();
        } catch (e) { publish(a.id, { phase: "error", pending: 0, error: e instanceof Error ? e.message : "Couldn't check this watch." }); }
      }
    } finally { checking = false; }
  };
  const timer = window.setInterval(() => void tick(), 2000); void tick();
  return () => { stopped = true; window.clearInterval(timer); };
}
