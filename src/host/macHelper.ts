/** Where the Mac "This PC" helper (native/mac-computer, clowder-computer) lives. Pure: no Electron here, so checks can load it. */
import path from "node:path";

/** Whether the watcher also needs Input Monitoring; the real-Mac early check (docs/mac-this-pc-early-check.md) decides it. */
export const MAC_NEEDS_INPUT_MONITORING = false;

export const MAC_HELPER_MISSING = "The Mac helper isn't built. Run npm run mac-helper, then restart Clowder.";

/** The first words of the helper's answer when Accessibility isn't granted. */
export const MAC_NO_ACCESS = "Clowder doesn't have Accessibility permission yet";

/** The helper's answer to a capture when Screen Recording isn't granted (macOS is asked once per helper run). */
export const MAC_NO_SCREEN_RECORDING = "Clowder needs Screen Recording permission to see this window.";

/** Packaged: <resources>/bin/clowder-computer. Development: the local Swift build. */
export function macHelperPath(o: { packaged: boolean; resourcesPath: string; appRoot: string }): string {
  return o.packaged
    ? path.join(o.resourcesPath, "bin", "clowder-computer")
    : path.join(o.appRoot, "native", "mac-computer", ".build", "release", "clowder-computer");
}

/** Send each line the helper writes to stderr to the app's log, prefixed with `tag`. */
export function logHelperStderr(
  child: { stderr: NodeJS.ReadableStream },
  tag: string,
  log: (s: string) => void = (s) => console.warn(s),
): void {
  let rest = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string | Buffer) => {
    const lines = (rest + String(chunk)).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) if (l.trim()) log(`${tag} ${l.trimEnd()}`);
  });
  child.stderr.on("end", () => {
    if (rest.trim()) log(`${tag} ${rest.trimEnd()}`);
    rest = "";
  });
}
