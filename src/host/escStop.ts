/**
 * Esc pressed twice (the key watch, This PC): stop every run that is using the user's screen.
 * Runs waiting on the take-over banner are stopped too. Nothing shows when no agent was on This PC.
 */
export function escStop(deps: {
  /** end the runs held by the take-over banner */
  stopWaiting: () => void;
  /** live runs that used This PC in their current reply */
  runIds: () => string[];
  cancel: (id: string) => void;
  notify: (stopped: number) => void;
}): number {
  deps.stopWaiting();
  const ids = deps.runIds();
  for (const id of ids) deps.cancel(id);
  if (ids.length > 0) deps.notify(ids.length);
  return ids.length;
}
