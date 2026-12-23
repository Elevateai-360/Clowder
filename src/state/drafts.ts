/**
 * What's typed in each message box but not sent yet, keyed by thread id (or
 * `bot:<id>` for an agent with no thread). An outside agent's draft lands here
 * too, with who wrote it, so the box can show a "Drafted by …" chip. Nothing
 * here ever sends: only the user's Send does that.
 */
const texts = new Map<string, string>();
const authors = new Map<string, string>();
/** when an outside draft arrived, and whether the user has touched the box since */
const arrived = new Map<string, { at: number; touched: boolean }>();
/** an outside draft can't be sent until the user has typed or clicked in the box, and not within this */
export const OUTSIDE_DRAFT_HOLD_MS = 1000;
const listeners = new Set<(key: string) => void>();

export const getDraft = (key: string): string => texts.get(key) ?? "";
/** who wrote the draft when it came from outside Clowder ("Claude Code"), else undefined */
export const draftAuthor = (key: string): string | undefined => authors.get(key);

/** The user typed: their text, and no outside author any more once it's cleared. */
export function setDraft(key: string, text: string): void {
  texts.set(key, text);
  if (!text.trim()) {
    authors.delete(key);
    arrived.delete(key);
  }
}

const CARET_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Backspace", "Delete"]);

/**
 * Whether a key counts as the user working in the box: one that types or deletes a character or
 * moves the caret. Enter (that's the send), modifiers on their own (Control, Meta, Shift, Alt),
 * Tab, Escape and function keys don't. Pastes and other edits count through the box's change event.
 */
export function touchesBox(key: string, withCtrlOrMeta = false): boolean {
  if (CARET_KEYS.has(key)) return true;
  return key.length === 1 && !withCtrlOrMeta;
}

/** An edit, caret move or click in the box after an outside draft arrived. */
export function touchDraft(key: string): void {
  const a = arrived.get(key);
  if (a) a.touched = true;
}

/**
 * Whether Send must wait: an outside draft arrived and the user hasn't typed or clicked in the box
 * since, or it arrived under a second ago. Stops an agent's text going out on a stray Enter.
 */
export function outsideDraftHolds(key: string, now = Date.now()): boolean {
  const a = arrived.get(key);
  return !!a && (!a.touched || now - a.at < OUTSIDE_DRAFT_HOLD_MS);
}

/** An outside agent's draft: it replaces the box's text and is marked as theirs. */
export function putOutsideDraft(key: string, text: string, author: string, now = Date.now()): void {
  texts.set(key, text);
  authors.set(key, author);
  arrived.set(key, { at: now, touched: false });
  for (const fn of listeners) fn(key);
}

export function clearDraftAuthor(key: string): void {
  arrived.delete(key);
  if (authors.delete(key)) for (const fn of listeners) fn(key);
}

export function onDraftChange(fn: (key: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
