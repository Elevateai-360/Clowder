/**
 * Notifications: a feed (the bell) that keeps the last 500, plus a system
 * notification and a short chime when you're not looking at that thread.
 */
import { getState, setState } from "../state/store";
import type { Notice } from "../types";

let seq = 0;
let audio: AudioContext | null = null;

function chime(kind: Notice["kind"]): void {
  try {
    audio ??= new AudioContext();
    const ctx = audio;
    const notes = kind === "needs-you" ? [880, 1175] : kind === "error" ? [440, 330] : [660, 990];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = ctx.currentTime + i * 0.11;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  } catch {
    /* no audio device */
  }
}

/** Is the user looking at this thread right now? */
function watching(threadId?: string): boolean {
  if (typeof document === "undefined" || document.hidden || !document.hasFocus()) return false;
  const s = getState();
  if (s.ui.sheet) return false;
  return !!threadId && s.activeThreadByBot[s.activeBotId] === threadId;
}

export function notify(kind: Notice["kind"], title: string, body: string, threadId?: string, opts?: { quiet?: boolean }): void {
  // a cloud desktop has nobody to tell; this computer hears about its work through sync
  if (window.desktop?.worker) return;
  const s = getState();
  const prefs = s.prefs.notify ?? { desktop: true, sounds: true, routines: true };
  if (kind === "routine" && !prefs.routines) return;
  const looking = watching(threadId);
  const notice: Notice = { id: `n-${Date.now().toString(36)}${(++seq).toString(36)}`, at: Date.now(), title, body: body.slice(0, 300), threadId, kind, read: looking };
  setState((st) => ({ notices: [...st.notices, notice].slice(-500) }));
  if (looking || opts?.quiet) return;
  if (prefs.sounds) chime(kind);
  if (prefs.desktop) void window.desktop?.notify?.show({ title, body: notice.body, threadId, silent: true }).catch(() => undefined);
}

export function markNoticesRead(): void {
  setState((s) => (s.notices.some((n) => !n.read) ? { notices: s.notices.map((n) => (n.read ? n : { ...n, read: true })) } : {}));
}

export function clearNotices(): void {
  setState({ notices: [] });
}

/** First line of a reply, as plain text, for a notification body. */
export function summary(text: string): string {
  return (
    text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#*_>`[\]]/g, "")
      .split(/\n+/)
      .map((l) => l.trim())
      .find(Boolean) ?? ""
  ).slice(0, 160);
}
