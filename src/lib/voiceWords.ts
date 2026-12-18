// Names the speech recognition should lean towards: agents, connected apps and installed apps.
// No action words ("open", "stop"): weighting those made the model invent words (2026-12-18 measurement).

const MAX_WORDS = 4;
const PROMPT_MAX = 600; // characters; Groq's prompt limit is 224 tokens

function clean(name: string): string {
  return name.replace(/\(.*?\)/g, " ").replace(/[^A-Za-z0-9 '+.-]/g, " ").replace(/\s+/g, " ").trim();
}

/** "Hey Chief" and "Chief", then agents, connected apps and Start-menu apps, cleaned and without repeats. */
export function voiceWordList(o: { bots: string[]; apps: string[]; startApps: string[] }): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ["Hey Chief", "Chief", ...o.bots, ...o.apps, ...o.startApps]) {
    const name = clean(String(raw ?? ""));
    if (!name || name.split(" ").length > MAX_WORDS || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

/** The cloud recogniser's prompt: "Hey Chief. Agents: … Apps: …", whole names only, at most 600 characters. */
export function cloudPrompt(o: { bots: string[]; apps: string[] }): string {
  let prompt = "Hey Chief.";
  for (const [label, names] of [["Agents", o.bots], ["Apps", o.apps]] as const) {
    const kept: string[] = [];
    for (const raw of names) {
      const name = clean(String(raw ?? ""));
      if (!name) continue;
      const next = `${prompt} ${label}: ${[...kept, name].join(", ")}.`;
      if (next.length > PROMPT_MAX) break;
      kept.push(name);
    }
    if (kept.length) prompt = `${prompt} ${label}: ${kept.join(", ")}.`;
  }
  return prompt;
}

const START_APPS_EVERY_MS = 10 * 60_000;
const START_APPS_RETRY_MS = 60_000;

/**
 * A fresh read of the Start-menu names, or nothing when the read failed. A failed read keeps the
 * good list and tries again sooner; a working one is used and read again in 10 minutes.
 */
export function nextStartApps(prev: string[], got: string[]): { names: string[]; retryMs: number } {
  if (got.length) return { names: got, retryMs: START_APPS_EVERY_MS };
  return { names: prev, retryMs: START_APPS_RETRY_MS };
}
