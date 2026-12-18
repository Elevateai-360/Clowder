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

/** The sentences of `text` that are ready to speak, in order. `final`: the reply is done. */
export function readySentences(text: string, final: boolean): string[] {
  let t = text.replace(/```[\s\S]*?```/g, "\n");
  // code still being written, or never closed: nothing from it is said
  const open = t.indexOf("```");
  if (open >= 0) t = t.slice(0, open);
  const lines = t.split("\n");
  const ready: string[] = [];
  lines.forEach((raw, i) => {
    let line = raw;
    const writing = !final && i === lines.length - 1;
    if (HAND_OFF.test(line) || (writing && /^\s*@/.test(line))) return;
    // a callout's marker, such as "> [!TIP]", isn't said; its text is
    line = line.replace(/^(\s*>\s*)\[![a-z]+\][+-]?\s*/i, "$1");
    const pieces = sentencesOf(line);
    // the last piece of the line being written may still grow
    if (writing) pieces.pop();
    for (const p of pieces) if (/[\p{L}\p{N}]/u.test(p)) ready.push(p.trim());
  });
  return ready;
}

const same = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Ready sentences that haven't been spoken yet. Nothing is said twice, even if the text was rewritten. */
export function nextToSay(text: string, final: boolean, spoken: string[]): string[] {
  const said = new Set(spoken.map(same));
  return readySentences(text, final).filter((s) => !said.has(same(s)));
}
