/**
 * Pausing and playing for computer_media, through Windows' own media controls: the ones behind the
 * keyboard's play/pause key. They reach a video in a background tab, and say what is really playing,
 * so "Paused" is something Windows confirmed and not just a key that was sent.
 */
export interface Media {
  app: string;
  title: string;
  artist: string;
  /** Windows' word: Playing, Paused, Stopped… */
  status: string;
}
export type MediaAction = "pause" | "play";

const named = (m: Media) => `"${m.title || "something without a title"}"`;
const line = (m: Media) => `- ${m.status}: ${named(m)}${m.artist ? ` by ${m.artist}` : ""} (${m.app})`;

/** The video or music this window is showing: a browser puts its title in the window's own. */
export function mediaInWindow(all: Media[], windowTitle: string): Media | undefined {
  return all.find((m) => !!m.title.trim() && windowTitle.toLowerCase().includes(m.title.trim().toLowerCase()));
}

export function mediaList(all: Media[]): string {
  return all.length ? `Video and music on this PC:\n${all.map(line).join("\n")}` : "Nothing on this PC is playing or paused that Windows knows about.";
}

/** The one meant, or an error that says why nothing was done. */
export function pickMedia(all: Media[], action: MediaAction, which = ""): Media {
  if (!all.length) throw new Error("Nothing is playing that Windows knows about, so nothing was changed.");
  const want = which.trim().toLowerCase();
  const fits = want ? all.filter((m) => `${m.title} ${m.artist} ${m.app}`.toLowerCase().includes(want)) : all;
  if (!fits.length) throw new Error(`Nothing was changed: nothing fits "${which.trim().slice(0, 80)}". ${mediaList(all)}`);
  const can = fits.filter((m) => (m.status === "Playing") === (action === "pause"));
  if (!can.length) throw new Error(`It's already ${action === "pause" ? "paused" : "playing"}, so nothing was changed. ${mediaList(fits)}`);
  if (can.length > 1) throw new Error(`More than one fits:\n${can.map(line).join("\n")}\nNothing was changed. Give part of the title or the app's name in "which".`);
  return can[0]!;
}

/** What to say afterwards, from what Windows reports; "" when it's no longer listed. */
export function mediaResult(m: Media, action: MediaAction, after: string): string {
  if (!after) return `Sent ${action} to ${named(m)}, but Windows no longer lists it, so you can't tell whether it worked. Say so.`;
  if ((after === "Playing") === (action === "play")) return `${action === "pause" ? "Paused" : "Playing"} ${named(m)} (${m.app}). Windows confirms it.`;
  return `${named(m)} did NOT ${action}: Windows says it's ${after === "Playing" ? "still playing" : after.toLowerCase()}. Tell the user it didn't work.`;
}
