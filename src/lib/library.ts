/**
 * Crew library, pure helpers: how one shelf entry relates to this workspace's agents.
 */
import type { LibraryEntry } from "../host/library";
import type { Bot } from "../types";

export interface LibraryStatus {
  /** add: not here yet · added: a copy at this version · update: an older copy · mine: this user's published agent */
  kind: "add" | "added" | "update" | "mine";
  botId?: string;
}

export function libraryStatus(entry: LibraryEntry, bots: Bot[]): LibraryStatus {
  const own = bots.find((b) => b.libraryEntry === entry.id);
  if (own) return { kind: "mine", botId: own.id };
  const copy = bots.find((b) => b.library?.entryId === entry.id);
  if (!copy) return { kind: "add" };
  return { kind: copy.library!.version < entry.version ? "update" : "added", botId: copy.id };
}

/** How many entries have a newer version than the copy here. */
export function updatesAvailable(entries: LibraryEntry[], bots: Bot[]): number {
  return entries.filter((e) => libraryStatus(e, bots).kind === "update").length;
}
