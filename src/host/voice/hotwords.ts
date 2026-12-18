// The on-PC word list ("hotwords"): names the speech model should lean towards. Parakeet's folder has
// no bpe.vocab, so sherpa-onnx wants each phrase as pieces from tokens.txt, separated by spaces.

/** Greedy longest match against the model's pieces; "▁" starts each word. Null when a character has no piece. */
export function toPieces(phrase: string, vocab: Set<string>): string | null {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const out: string[] = [];
  for (const word of words) {
    let rest = "▁" + word;
    while (rest) {
      let n = rest.length;
      while (n > 0 && !vocab.has(rest.slice(0, n))) n--;
      if (!n) return null;
      out.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
  }
  return out.join(" ");
}

/** The phrases sherpa-onnx takes per stream: "/"-separated, unique, at most `cap` of them. */
export function hotwordString(phrases: string[], vocab: Set<string>, cap = 300): string {
  const seen = new Set<string>();
  for (const p of phrases) {
    if (seen.size >= cap) break;
    const pieces = toPieces(p, vocab);
    if (pieces) seen.add(pieces);
  }
  return [...seen].join("/");
}
