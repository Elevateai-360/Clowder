/**
 * Opening an app for computer_open: which Start menu app was meant, and which window is the new one.
 * Only an app the Start menu lists can be started, by its name. Anything else an agent might write
 * (a command, a path, a link, a document) matches nothing and starts nothing.
 */
export interface StartApp {
  name: string;
  /** Windows' own id for it (Get-StartApps), the only thing ever started */
  id: string;
}

export interface Win {
  handle: number;
  title: string;
  /** process name */
  app: string;
}

/** The Start menu also lists links, documents and uninstallers: not apps to work in. */
function isApp(a: StartApp): boolean {
  return !/^[a-z][a-z0-9+.-]+:\/\//i.test(a.id) && !/\.(url|html?|txt|chm|pdf|rtf|md|docx?)$/i.test(a.id) && !/\buninstall/i.test(a.name);
}

const clean = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const wordsOf = (s: string) => clean(s).split(/[^\p{L}\p{N}+#]+/u).filter(Boolean);

/** The one app meant by this name, or an error that says what to do instead. */
export function pickApp(apps: StartApp[], asked: string): StartApp {
  const want = clean(asked).replace(/[.!?]+$/, "").replace(/^the /, "").replace(/ app(lication)?$/, "").replace(/\.exe$/, "");
  if (!want) throw new Error("Say which app to open, by its name in the Start menu. Nothing was opened.");
  if (want === "clowder") throw new Error("That's Clowder's own window; agents can't use it. Nothing was opened.");
  const usable = apps.filter((a) => isApp(a) && clean(a.name) !== "clowder");
  const exact = usable.find((a) => clean(a.name) === want);
  if (exact) return exact;
  // a path, link or command isn't a name: never guess an app from its parts
  if (!/[\\/:|<>"]/.test(want)) {
    const list = wordsOf(want);
    const holdsAll = (a: StartApp) => list.length > 0 && list.every((w) => wordsOf(a.name).some((x) => x.startsWith(w)));
    for (const fits of [usable.filter((a) => clean(a.name).startsWith(want)), usable.filter(holdsAll)]) {
      if (fits.length === 1) return fits[0]!;
      if (fits.length > 1) {
        const names = fits.slice(0, 8).map((a) => a.name).join(", ");
        throw new Error(`More than one app fits "${asked.trim().slice(0, 60)}": ${names}${fits.length > 8 ? "…" : ""}. Nothing was opened. Use one of these names exactly.`);
      }
    }
  }
  throw new Error(`"${asked.trim().slice(0, 60)}" isn't in the Start menu, so it can't be opened. Nothing was opened. Give just the app's name, or tell the user it isn't installed; don't start it another way.`);
}

/** Notepad's "Add New Tab" button in a window reading: pressing it needs no keys, so the window needn't be in front. */
export function newTabButton(reading: string): number | null {
  const m = /^\[(\d+)\] Button "(?:Add New Tab|New tab)"$/im.exec(reading);
  return m ? Number(m[1]) : null;
}

/**
 * The window the app opened: one that wasn't there before and carries the app's name, in its title or its
 * process. `settle`: nothing better came in time, so a lone unnamed newcomer will do. Two of those is a guess.
 */
export function pickOpened(before: Win[], now: Win[], name: string, settle: boolean): Win | null {
  const old = new Set(before.map((w) => w.handle));
  const fresh = now.filter((w) => !old.has(w.handle));
  const list = wordsOf(name).filter((w) => w.length > 2);
  const named = fresh.filter((w) => list.some((x) => clean(`${w.title} ${w.app}`).includes(x)));
  if (named.length) return named.at(-1)!;
  return settle && fresh.length === 1 ? fresh[0]! : null;
}
