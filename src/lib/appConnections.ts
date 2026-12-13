import { seedApps } from "../data";
import type { AppIntegration, ToolActivity } from "../types";
import type { AppsStatus } from "../host/composio";
import type { ClientTool } from "./tools";

/** Shared with the connector: only these catalog apps can be offered in chat. */
export const APP_TOOLKITS: Record<string, string[]> = {
  gmail: ["gmail"], calendar: ["googlecalendar", "google_calendar"], drive: ["googledrive", "google_drive"],
  slack: ["slack"], notion: ["notion"], github: ["github"], linear: ["linear"], supabase: ["supabase"],
  firecrawl: ["firecrawl"], serpapi: ["serpapi"], exa: ["exa"], snowflake: ["snowflake"],
  pdl: ["peopledatalabs", "people_data_labs"], x: ["twitter", "x"], hubspot: ["hubspot"],
};

export function connectableApps(apps: AppIntegration[], disabled: string[] = []): AppIntegration[] {
  return apps.filter((app) => Object.hasOwn(APP_TOOLKITS, app.id) && !disabled.includes(app.id) && !disabled.includes("composio"));
}

export function appConnected(status: AppsStatus | null | undefined, appId: string): boolean {
  return !!status?.configured && status.accounts.some((a) => a.appId === appId && a.status === "ACTIVE");
}

/** Pure offer: never opens a URL, starts OAuth, or stores a credential. */
export function appConnectionTool(allowedIds: string[]): ClientTool | null {
  const apps = connectableApps(seedApps).filter((a) => allowedIds.includes(a.id));
  if (!apps.length) return null;
  return {
    name: "request_app_connection",
    description: "Offer a connection card in this chat when the user asks to connect an app, or an app is needed for their request. The user clicks the card to sign in. This tool does not connect anything. Do not ask for passwords or API keys in chat, invent a sign-in link, or claim the app is connected. Pause app-dependent work until the user connects and continues.",
    schema: { type: "object", properties: {
      app_id: { type: "string", enum: apps.map((a) => a.id), description: apps.map((a) => `${a.id}: ${a.name}`).join(", ") },
      reason: { type: "string", description: "Briefly explain why this app is needed, without requesting credentials." },
    }, required: ["app_id"], additionalProperties: false },
    describe: (input) => apps.find((a) => a.id === input.app_id)?.name ?? "App connection",
    run: async (input) => {
      const app = apps.find((a) => a.id === input.app_id);
      if (!app) return { text: "That app is unavailable or disabled for this agent.", isError: true };
      const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 400) : undefined;
      return { text: `A ${app.name} connection card is available in this chat. No sign-in was started by this tool. The card checks the current account status. If needed, the user chooses Connect and finishes sign-in, then chooses Continue in chat.`, appConnection: { appId: app.id, reason } };
    },
  };
}

/** Repeated model offers share one card per app in a reply. Failed calls never render cards. */
export function connectionOffers(tools: ToolActivity[] = []): NonNullable<ToolActivity["appConnection"]>[] {
  const offers = new Map<string, NonNullable<ToolActivity["appConnection"]>>();
  for (const tool of tools) {
    const offer = tool.appConnection;
    if (tool.name === "request_app_connection" && tool.status === "done" && offer && Object.hasOwn(APP_TOOLKITS, offer.appId)) offers.set(offer.appId, offer);
  }
  return [...offers.values()];
}
