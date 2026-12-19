/**
 * Push-to-talk (voice spec part 3.1, reach design §2): which shortcuts are allowed, the keys the release helper
 * watches, tap or hold, and when the speech engine and the microphone are wanted. Shared by the main process and
 * the page: no node or electron imports.
 */
import type { VoiceListenPhase, VoiceListenSettings } from "./voiceListen";

export const DEFAULT_PUSH_KEYS = "Control+Alt+Space";
/** Released sooner than this: a tap (the request ends when the user stops speaking). Longer: a hold. */
export const HOLD_MS = 400;
/** After a hold is released, audio is still taken for this long, so the last word isn't clipped. */
export const RELEASE_TAIL_MS = 150;

const MODIFIERS: Record<string, number> = { Control: 0x11, Alt: 0x12, Shift: 0x10 };

function keyCode(key: string): number | null {
  if (key === "Space") return 0x20;
  if (/^[A-Z]$/.test(key)) return key.charCodeAt(0);
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
  const f = /^F([1-9]|1[0-9]|2[0-4])$/.exec(key);
  return f ? 0x6f + Number(f[1]) : null;
}

/** Windows virtual-key codes of every key in an Electron accelerator, or null if any part isn't supported. */
export function acceleratorKeys(accel: string): number[] | null {
  const parts = accel.split("+");
  const out: number[] = [];
  for (const p of parts) {
    const code = MODIFIERS[p] ?? keyCode(p);
    if (code === null || code === undefined) return null;
    out.push(code);
  }
  return out.length ? out : null;
}

/** Why this shortcut can't be used, or null when it can. */
export function pushKeysProblem(accel: string): string | null {
  const parts = accel.split("+").filter(Boolean);
  if (parts.some((p) => p === "Escape" || p === "Esc")) return "Esc can't be part of the shortcut.";
  if (parts.includes("Super") || parts.includes("Meta")) return "Windows uses the Windows key for its own shortcuts.";
  if (accel === "Alt+Tab" || accel === "Alt+F4" || accel === "Control+Alt+Delete") return "Windows uses that shortcut.";
  if (accel === "Control+Alt+M") return 'Ctrl+Alt+M already mutes "Hey Chief".';
  const keys = parts.filter((p) => !(p in MODIFIERS));
  if ((!parts.includes("Control") && !parts.includes("Alt")) || keys.length !== 1) return "Use Ctrl or Alt with one other key.";
  if (!acceleratorKeys(accel)) return "Use a letter, a number, Space or F1–F24 with Ctrl or Alt.";
  // the shortcut is taken from every app: one modifier with a letter, number or Space is what apps use
  // (Ctrl+C copies, Alt+Space opens the window menu); F-keys are free enough
  if (parts.length === 2 && !/^F\d+$/.test(keys[0]!)) return "Most apps use that shortcut. Add a second key, like Ctrl+Alt or Ctrl+Shift.";
  return null;
}

/** "Control+Alt+Space" → "Ctrl+Alt+Space", for the card and its messages. */
export function keysLabel(accel: string): string {
  return accel.replace(/\bControl\b/g, "Ctrl");
}

export function pressKind(downAt: number, upAt: number): "tap" | "hold" {
  return upAt - downAt >= HOLD_MS ? "hold" : "tap";
}

/** The speech engine runs while it listens for "Hey Chief", or while a press could come (even when muted). */
export function engineWanted(phase: VoiceListenPhase, s: VoiceListenSettings): boolean {
  if (phase === "starting" || phase === "listening" || phase === "push-only") return true;
  return phase === "muted" && s.pushToTalk;
}

/** The microphone is open while listening for "Hey Chief", and otherwise only during a press. */
export function micWanted(phase: VoiceListenPhase, pushing: boolean): boolean {
  return phase === "listening" || pushing;
}
