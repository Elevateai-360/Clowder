import type { Bot } from "../types";

/** A named set of browser logins agents can share ("Work", "Personal"). */
export interface BrowserProfile {
  id: string;
  name: string;
}

/**
 * Which browser session an agent uses: a profile it was given, its own, or the
 * team's shared one. The key names a separate set of cookies and logins in main.
 */
export function browserKeyFor(bot: Pick<Bot, "id" | "ownBrowser" | "browserProfile">, profiles: BrowserProfile[] | undefined): string {
  if (bot.browserProfile && profiles?.some((p) => p.id === bot.browserProfile)) return `profile-${bot.browserProfile}`;
  return bot.ownBrowser ? bot.id : "shared";
}
