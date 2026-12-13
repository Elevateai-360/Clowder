import type { AppsStatus } from "../host/composio";
import { appConnected, connectableApps } from "../lib/appConnections";
import { selectThread, sendUserMessage } from "./actions";
import { getState, setState } from "./store";

/** Live account state is transient. Persist only the catalog's existing connected flags. */
export function applyAppStatus(status: AppsStatus): void {
  setState((s) => ({ appStatus: status, apps: s.apps.map((a) => ({ ...a, connected: a.id === "composio" ? status.configured : appConnected(status, a.id) })) }));
}

export function chatAppAvailable(appId: string, botId: string): boolean {
  const s = getState();
  const bot = s.bots.find((b) => b.id === botId);
  return !!bot && connectableApps(s.apps, bot.disabledTools).some((a) => a.id === appId);
}

/** An explicit user click continues in the card's original thread, with fresh app tools. */
export async function continueWithApp(threadId: string, botId: string, appId: string): Promise<void> {
  const broker = window.desktop?.apps;
  if (!broker) throw new Error("App connections need the desktop app.");
  const status = await broker.status();
  applyAppStatus(status);
  const s = getState();
  if (!s.threads[threadId] || !s.bots.some((b) => b.id === botId)) throw new Error("This conversation is no longer available.");
  if (!chatAppAvailable(appId, botId)) throw new Error("This app is disabled for this agent.");
  if (!appConnected(status, appId)) throw new Error("Finish connecting this app before continuing.");
  if (s.running[threadId]) throw new Error("Wait for the current reply to finish before continuing.");
  const name = s.apps.find((a) => a.id === appId)!.name;
  selectThread(threadId);
  await sendUserMessage(`${name} is connected. Continue with my previous request using the connected app if needed.`);
}
