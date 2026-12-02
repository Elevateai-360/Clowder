import { useEffect, useState } from "react";
import type { UpdateState } from "../desktop";

const SNOOZE_KEY = "tombot:update:snooze";

const initial: UpdateState = {
  phase: "idle",
  current: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0",
  enabled: false,
  portable: false,
  reason: "Updates are available in the installed desktop app.",
};

/** Live updater state from the main process (static in the browser preview). */
export function useUpdates(): UpdateState {
  const [state, setState] = useState<UpdateState>(initial);
  useEffect(() => {
    const api = window.desktop?.updates;
    if (!api) return;
    void api.state().then(setState).catch(() => undefined);
    return api.onStatus(setState);
  }, []);
  return state;
}

export const updatesApi = () => window.desktop?.updates;

/** "Later" hides the prompt for that version for 12 hours. */
export function snoozed(version: string | undefined): boolean {
  if (!version) return false;
  try {
    const raw = JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? "null") as { version: string; until: number } | null;
    return !!raw && raw.version === version && raw.until > Date.now();
  } catch {
    return false;
  }
}

export function snooze(version: string | undefined): void {
  if (!version) return;
  try {
    localStorage.setItem(SNOOZE_KEY, JSON.stringify({ version, until: Date.now() + 12 * 3_600_000 }));
  } catch {
    /* storage blocked: the prompt just comes back */
  }
}

export function formatBytes(n: number | undefined): string {
  if (!n) return "0 MB";
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}
