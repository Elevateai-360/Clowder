import type { Bot, FirstTask, Message, ProviderConnection, Thread } from "../types";
import type { StarterPack } from "./starterPacks";
import { resolveModel } from "./providers";
import { connectionOffers } from "./appConnections";

/** Reuse the chosen packs' examples, resolving them to actual agents after setup. */
export function firstTaskFromPacks(packs: StarterPack[], bots: Bot[]): FirstTask | null {
  const choices: FirstTask["choices"] = [];
  for (const pack of packs) {
    for (const example of pack.tryAsking) {
      const agent = pack.agents.find((a) => a.name === example.agent);
      const bot = (agent?.reuse ? bots.find((b) => b.id === agent.reuse) : undefined)
        ?? bots.find((b) => b.name.toLowerCase() === example.agent.toLowerCase());
      if (!bot || bot.hidden || choices.some((c) => c.botId === bot.id && c.prompt === example.text)) continue;
      choices.push({ botId: bot.id, prompt: example.text });
    }
  }
  return choices.length ? { ...choices[0]!, choices: choices.slice(0, 6) } : null;
}

export function firstTaskReady(bot: Bot | undefined, connections: ProviderConnection[]): boolean {
  return !!bot && !bot.paused && (bot.engine?.kind === "acp" || resolveModel(bot.modelId, connections).connection.kind !== "demo");
}

export type FirstTaskPhase = "draft" | "missing" | "working" | "waiting" | "attention" | "review";

/** A model finishing a turn isn't proof that the user's job is complete. */
export function firstTaskPhase(task: Pick<FirstTask, "threadId">, thread: Thread | undefined, running: boolean, answers: Record<string, string>, dismissed: string[], connectedApps: string[] = []): FirstTaskPhase {
  if (!task.threadId) return "draft";
  if (!thread) return "missing";
  if (thread.messages.some((m) =>
    (running && m.body.kind === "approval" && m.body.status === "pending") ||
    (m.body.kind === "question" && !answers[m.id] && !dismissed.includes(m.id)))) return "waiting";
  if (running || thread.messages.some((m) => m.body.kind === "handoff" && m.body.status === "asking")) return "working";
  const last = thread.messages.filter((m) => m.author === "bot" && (m.body.kind === "text" || m.body.kind === "error")).at(-1);
  if (!last || last.streaming) return "attention";
  if (last.body.kind === "error" || last.completion === "stopped" || last.completion === "declined") return "attention";
  const offers = connectionOffers(last.tools);
  if (offers.some((offer) => !connectedApps.includes(offer.appId)) || (offers.length && last.tools?.every((t) => t.name === "request_app_connection"))) return "waiting";
  return reviewable(last) ? "review" : "attention";
}

function reviewable(message: Message): boolean {
  return message.body.kind === "text" && !!message.body.text.trim() && !!message.runDone && message.completion === "finished" && message.checked !== "flagged"
    && !(message.tools ?? []).some((t) => t.status !== "done");
}
