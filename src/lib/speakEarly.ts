/**
 * Speaking a voice reply while it is still being written (voice spec, part 2.1): which sentences are
 * ready to be read out, and which of them haven't been read yet. A sentence is ready once something
 * follows it or its line has ended; once the model has used a tool, a sentence that ends the text so far
 * is ready too (what it wrote before the tool is finished). Hand-off lines (@ask/@tell) are
 * never spoken, not even half of one, and code is skipped.
 */

/** Words whose full stop doesn't end a sentence. */
const ABBREVIATIONS = new Set(["e.g.", "i.e.", "etc.", "vs.", "mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "a.m.", "p.m.", "approx.", "no.", "fig."]);

const HAND_OFF = /^\s*@(ask|tell)\(/i;

/** A piece that runs on into the next: an abbreviation, an initial, or a list number such as "1.". */
function runsOn(piece: string): boolean {
  const last = piece.split(/\s+/).pop() ?? "";
  return ABBREVIATIONS.has(last.toLowerCase()) || /^[A-Z]\.$/.test(last) || /^\d+[.)]$/.test(piece.trim());
}

function sentencesOf(line: string): string[] {
  const out: string[] = [];
  for (const piece of line.split(/(?<=[.!?…]["')\]]*)\s+/)) {
    const prev = out.at(-1);
    if (prev !== undefined && runsOn(prev)) out[out.length - 1] = `${prev} ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Whether the text so far ends at the end of a sentence (not after "e.g.", an initial or a number like "3."). */
export function endsSentence(text: string): boolean {
  const t = text.replace(/[^\p{L}\p{N}.!?…"')\]]+$/u, "");
  if (!/[.!?…]["')\]]*$/.test(t)) return false;
  const last = t.split(/\s+/).pop() ?? "";
  return !runsOn(last) && !/^\d+\.$/.test(last);
}

/** `short`: the voice thread's spoken form: a list stops after its first three items, and asides aren't read. */
export interface SpeakOptions {
  short?: boolean;
}
/** Items of one list read aloud in the voice thread; the rest are left to the chat. */
export const LIST_SPOKEN = 3;
export const REST_LINE = "The rest is in the chat.";

const LIST_ITEM = /^(\s*)(\d+[.)]|[-*•])\s/;
/** Words before an item's dash or colon, at most this many, are its heading. */
const HEAD_WORDS = 8;
const HEAD_SEP = /\s+[—–-]\s+|:\s+/;

/**
 * A list item with a heading ("1. **Owl** — hunts at night", "- Pack light: one bag") as its marker and heading
 * ("1. Owl."); null when it has none (yet).
 */
function itemHead(line: string, marker: string): string | null {
  const body = line.slice(line.indexOf(marker) + marker.length).trimStart();
  const sep = HEAD_SEP.exec(body);
  if (!sep) return null;
  const head = body.slice(0, sep.index).replace(/\*\*|__/g, "").trim();
  if (!/[\p{L}\p{N}]/u.test(head) || head.split(/\s+/).length > HEAD_WORDS) return null;
  return `${marker} ${head}${/[.!?…]$/.test(head) ? "" : "."}`;
}

/** Callouts, tables, images and bare links: shown in the chat, never read in the voice thread. */
const ASIDE = /^\s*(>|\||!\[)|^\s*<?https?:\/\/\S+>?\s*$/;

/** The sentences of `text` that are ready to speak, in order. `final`: the reply is done. */
export function readySentences(text: string, final: boolean, opts: SpeakOptions = {}): string[] {
  let t = text.replace(/```[\s\S]*?```/g, "\n");
  // code still being written, or never closed: nothing from it is said
  const open = t.indexOf("```");
  if (open >= 0) t = t.slice(0, open);
  const lines = t.split("\n");
  const ready: string[] = [];
  /** the list being read (short only): its items' indent and how many there were so far */
  let list: { indent: number; items: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    const writing = !final && i === lines.length - 1;
    if (HAND_OFF.test(line) || (writing && /^\s*@/.test(line))) continue;
    if (opts.short) {
      if (ASIDE.test(line)) continue;
      const item = LIST_ITEM.exec(line);
      const indent = (/^\s*/.exec(line)?.[0] ?? "").length;
      if (item) {
        if (list && indent > list.indent) continue; // a nested item belongs to the one before it
        if (!list || indent < list.indent) list = { indent, items: 0 };
        // a fourth item has begun (its marker is enough): the rest is left to the chat, and nothing after it is said
        if (++list.items > LIST_SPOKEN) {
          ready.push(REST_LINE);
          return ready;
        }
        // read as its heading; the details stay in the chat. Without one (yet), a line still being written waits
        const head = itemHead(line, item[2]!);
        if (head) {
          ready.push(head);
          continue;
        }
        if (writing) continue;
      } else if (list && line.trim()) {
        if (indent > list.indent) continue; // more of the item above, under it
        list = null;
      }
    }
    // a callout's marker, such as "> [!TIP]", isn't said; its text is
    line = line.replace(/^(\s*>\s*)\[![a-z]+\][+-]?\s*/i, "$1");
    const pieces = sentencesOf(line);
    // the last piece of the line being written may still grow
    if (writing) pieces.pop();
    for (const p of pieces) if (/[\p{L}\p{N}]/u.test(p)) ready.push(p.trim());
  }
  return ready;
}

const same = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Ready sentences that haven't been spoken yet. Nothing is said twice, even if the text was rewritten. */
export function nextToSay(text: string, final: boolean, spoken: string[], opts: SpeakOptions = {}): string[] {
  const said = new Set(spoken.map(same));
  return readySentences(text, final, opts).filter((s) => !said.has(same(s)));
}
