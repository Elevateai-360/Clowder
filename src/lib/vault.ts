/**
 * API keys. In the desktop app they live in the main process, encrypted with
 * the OS keychain (Electron safeStorage), and never come back to the page:
 * requests carry a `vault:<id>` placeholder that the main process swaps for the
 * key on the way out. The browser preview has no main process, so it keeps keys
 * in this browser's local storage and swaps the placeholder itself.
 */
const LOCAL_KEY = "tombot:vault:v1";

function readLocal(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function writeLocal(map: Record<string, string>): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(map));
  } catch {
    /* storage blocked: the key just won't persist */
  }
}

export function placeholder(id: string): string {
  return `vault:${id}`;
}

export function previewKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, Math.min(7, trimmed.length - 4))}…${trimmed.slice(-4)}`;
}

/**
 * Store a key for one address. The desktop app ties the key to that address's
 * origin and will never send it anywhere else; a new address needs the key
 * entered again.
 */
export async function storeKey(
  id: string,
  key: string,
  forUrl: string,
): Promise<{ encrypted: boolean; where: "desktop" | "browser" }> {
  const api = window.desktop?.vault;
  if (api) {
    const { encrypted } = await api.set(id, key.trim(), forUrl);
    return { encrypted, where: "desktop" };
  }
  const map = readLocal();
  map[id] = key.trim();
  writeLocal(map);
  return { encrypted: false, where: "browser" };
}

export async function removeKey(id: string): Promise<void> {
  const api = window.desktop?.vault;
  if (api) return api.remove(id);
  const map = readLocal();
  delete map[id];
  writeLocal(map);
}

export async function vaultStatus(): Promise<{
  where: "desktop" | "browser";
  encrypted: boolean;
  path: string;
}> {
  const api = window.desktop?.vault;
  if (api) {
    const status = await api.status();
    return { where: "desktop", ...status };
  }
  return { where: "browser", encrypted: false, path: "this browser's local storage" };
}

/** Browser preview only: put the real key where the placeholder is. */
export function substituteLocal(value: string): string {
  if (!value.includes("vault:")) return value;
  const map = readLocal();
  return value.replace(/vault:([A-Za-z0-9_-]+)/g, (_m, id: string) => map[id] ?? "");
}
