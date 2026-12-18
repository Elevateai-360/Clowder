/// <reference types="node" />
/** The last few hundred voice timings (src/lib/voiceTiming.ts), one JSON object per line. Local only; no words, no audio. */
import fs from "node:fs";
import path from "node:path";
import { validTiming, type VoiceTiming } from "../lib/voiceTiming";

function read(file: string): string[] {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/** Never throws: a timing that can't be saved is only a lost measurement. */
export function appendTiming(file: string, t: VoiceTiming, keep = 500): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = [...read(file), JSON.stringify(t)].slice(-keep);
    fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
  } catch {
    // a read-only profile or a full disk
  }
}

/** ms to the first spoken word of the latest request that had one. */
export function lastFirstWord(file: string): number | undefined {
  for (const line of read(file).reverse()) {
    try {
      const t = validTiming(JSON.parse(line));
      if (t?.firstWordMs !== undefined) return t.firstWordMs;
    } catch {
      // a broken line
    }
  }
  return undefined;
}
