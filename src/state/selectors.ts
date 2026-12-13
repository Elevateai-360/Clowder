import { useMemo } from "react";
import type { Message, Thread } from "../types";
import { activeThreadId, isApprovalLive } from "./actions";
import { useApp } from "./store";
import { useReceivedShares, waitingShares } from "./sharing";
import type { ReceivedShare } from "../desktop";
import type { InviteToMe } from "../lib/crew";
import { useCrewPlan } from "./crew";

export interface InboxItem {
  thread: Thread;
  message: Message;
  kind: "question" | "approval" | "reply" | "handoff";
}

/** What needs the user, what came back, what finished. */
export function useInbox(): { needs: InboxItem[]; replies: InboxItem[]; finished: Thread[]; shares: ReceivedShare[]; crewInvites: InviteToMe[]; count: number } {
  const received = useReceivedShares();
  const crewInvites = useCrewPlan()?.invitesToMe;
  const imported = useApp((s) => s.prefs.importedShares);
  const threads = useApp((s) => s.threads);
  const answers = useApp((s) => s.answers);
  const dismissed = useApp((s) => s.dismissed);
  const seen = useApp((s) => s.seen);
  const activeBotId = useApp((s) => s.activeBotId);
  const activeByBot = useApp((s) => s.activeThreadByBot);

  return useMemo(() => {
    const gone = new Set(dismissed);
    const needs: InboxItem[] = [];
    const replies: InboxItem[] = [];
    const visibleThread = activeByBot[activeBotId];

    for (const thread of Object.values(threads)) {
      const lastUser = thread.messages.map((m) => m.author).lastIndexOf("user");
      thread.messages.forEach((message, index) => {
        if (message.body.kind === "question" && !answers[message.id] && !gone.has(message.id) && index > lastUser) {
          needs.push({ thread, message, kind: "question" });
        }
        // an action waiting for the user's OK (only while it can still be answered)
        if (message.body.kind === "approval" && message.body.status === "pending" && isApprovalLive(message.id)) {
          needs.push({ thread, message, kind: "approval" });
        }
      });
      const last = thread.messages.at(-1);
      if (
        last &&
        last.author === "bot" &&
        !last.streaming &&
        last.at > (seen[thread.id] ?? 0) &&
        thread.id !== visibleThread &&
        last.body.kind === "text"
      ) {
        replies.push({ thread, message: last, kind: thread.origin ? "handoff" : "reply" });
      }
    }
    needs.sort((a, b) => b.message.at - a.message.at);
    replies.sort((a, b) => b.message.at - a.message.at);
    const finished = Object.values(threads)
      .filter((t) => t.status === "finished")
      .sort((a, b) => b.at - a.at)
      .slice(0, 24);
    // agents shared with this user that aren't on the team yet
    const shares = waitingShares(received);
    const invites = crewInvites ?? [];
    return { needs, replies: replies.slice(0, 30), finished, shares, crewInvites: invites, count: needs.length + replies.length + shares.length + invites.length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, answers, dismissed, seen, activeBotId, activeByBot, received, imported, crewInvites]);
}

export function useActiveBot() {
  const bots = useApp((s) => s.bots);
  const activeBotId = useApp((s) => s.activeBotId);
  return useMemo(() => bots.find((b) => b.id === activeBotId) ?? bots[0], [bots, activeBotId]);
}

export function useActiveThread(): Thread | undefined {
  const threads = useApp((s) => s.threads);
  const activeBotId = useApp((s) => s.activeBotId);
  const activeByBot = useApp((s) => s.activeThreadByBot);
  return useMemo(() => {
    // activeThreadId only reads these three fields
    const id = activeThreadId({ threads, activeBotId, activeThreadByBot: activeByBot } as never, activeBotId);
    return id ? threads[id] : undefined;
  }, [threads, activeBotId, activeByBot]);
}
