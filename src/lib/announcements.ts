import { useSyncExternalStore } from "react";

/** Which release's announcements this person has opened; the red dot shows until they open the current one. */
const KEY = "clowder.announcementsSeen";
const listeners = new Set<() => void>();

function unread(): boolean {
  try {
    return localStorage.getItem(KEY) !== __APP_VERSION__;
  } catch {
    return false;
  }
}

export function markAnnouncementsSeen(): void {
  try {
    localStorage.setItem(KEY, __APP_VERSION__);
  } catch {
    return;
  }
  listeners.forEach((fn) => fn());
}

export function useAnnouncementsUnread(): boolean {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, unread);
}
