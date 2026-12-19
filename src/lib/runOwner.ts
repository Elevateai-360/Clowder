import type { Thread } from "../types";

/**
 * The automation whose run a thread belongs to: its own tag, else the thread that opened it (a hand-off) or
 * its parent (a sub-thread), at most 5 steps up.
 */
export function automationOf(threads: Record<string, Thread>, threadId: string): string | undefined {
  let thread: Thread | undefined = threads[threadId];
  for (let step = 0; thread && step <= 5; step++) {
    if (thread.automationId) return thread.automationId;
    const up: string | undefined = thread.origin?.threadId ?? thread.parentId;
    thread = up ? threads[up] : undefined;
  }
  return undefined;
}
