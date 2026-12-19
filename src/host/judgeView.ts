// What the voice risk judge may see of a window (spec 2026-12-19): the lines of the agent's last read and what was
// typed into it since. Anything else done in that window since the read (a click, a key, opening or focusing it)
// spoils the view: the controls may no longer be what was read, so the judge isn't asked and the card asks.
// Fed by src/host/computer.ts; no electron imports, so it can be checked on its own.
import type { JudgeView } from "../lib/riskJudge";

/** at most this many typing steps are kept per read */
const TYPED_MAX = 20;

let read: { handle: number; title: string; lines: string[]; typed: { text: string; into?: string }[] } | null = null;

export function noteRead(handle: number, title: string, lines: string[]): void {
  read = { handle, title, lines: [...lines], typed: [] };
}

export function noteTyped(handle: number, text: string, into?: string): void {
  if (!read || read.handle !== handle) return;
  // a typed line break is an Enter: it can submit a form or move to another page, so the read is out of date
  if (/[\r\n]/.test(text)) {
    read = null;
    return;
  }
  read.typed = [...read.typed, into ? { text, into } : { text }].slice(-TYPED_MAX);
}

/** A click, key, open or focus in this window (no handle: every window, e.g. the controls were forgotten). */
export function noteSpoiled(handle?: number): void {
  if (handle === undefined || read?.handle === handle) read = null;
}

export function judgeView(handle: number): JudgeView | null {
  if (!read || read.handle !== handle || !handle) return null;
  return { title: read.title, lines: [...read.lines], typed: read.typed.map((t) => ({ ...t })) };
}
