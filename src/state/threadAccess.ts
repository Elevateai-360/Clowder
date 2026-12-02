import { useEffect, useSyncExternalStore } from "react";

/** How much agents may do in one thread without asking; the main process keeps the real value. */
export type AccessLevel = "full" | "semi" | "ask" | "none";

export const ACCESS_INFO: Record<AccessLevel, { label: string; hint: string }> = {
  full: { label: "Full access", hint: "Everything runs without asking, except what Permissions denies." },
  semi: { label: "Semi-governed", hint: "Free on the agent's own computers. Asks before touching your files, your PC, your computers, websites or apps." },
  ask: { label: "Ask each time", hint: "Asks before every action that needs permission." },
  none: { label: "No access", hint: "Anything that needs permission is declined. Agents can still read and answer." },
};

// threadId → level (null: not chosen yet); filled from the main process on demand
const cache = new Map<string, AccessLevel | null>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Remember a level the main process now holds (after an access card or the menu). */
export function noteThreadAccess(threadId: string, level: AccessLevel | null): void {
  cache.set(threadId, level);
  emit();
}

async function load(threadId: string): Promise<void> {
  const api = window.desktop?.host?.threadAccess;
  if (!api) return;
  const level = await api(threadId).catch(() => null);
  noteThreadAccess(threadId, level ?? null);
}

/** Change a thread's level; null clears it, so the next action asks again. */
export async function setThreadAccessLevel(threadId: string, level: AccessLevel | null): Promise<void> {
  const api = window.desktop?.host?.setThreadAccess;
  if (!api) return;
  noteThreadAccess(threadId, (await api(threadId, level)) ?? null);
}

/** A thread's level: undefined while loading or outside the desktop app, null when not chosen yet. */
export function useThreadAccess(threadId: string | undefined): AccessLevel | null | undefined {
  const value = useSyncExternalStore(subscribe, () => (threadId ? cache.get(threadId) : undefined));
  useEffect(() => {
    if (threadId && !cache.has(threadId)) void load(threadId);
  }, [threadId]);
  return value;
}
