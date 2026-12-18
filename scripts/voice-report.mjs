// "Hey Chief" measurements from the audit log: one block per test session (sessions split at gaps over
// 3 minutes) with requests, refusals, wakes that heard nothing, and the voice scores per result.
//
//   node scripts/voice-report.mjs [--file <audit.jsonl>] [--since <YYYY-MM-DD>]
//
// Then how long each stage took, from voice-timing.jsonl in the same folder.
// Reads text only (the audit log never holds audio). Default file: %APPDATA%/Clowder/audit.jsonl
// (macOS: ~/Library/Application Support/Clowder/audit.jsonl).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GAP_MS = 3 * 60_000;
const NOTE = /\((?:voice: (match|no-match|unknown)(?: (\d+(?:\.\d+)?))?(, ignored)?|no voiceprint)\)\s*$/;

function parse(lines, since) {
  const out = [];
  for (const line of lines) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e || e.kind !== "voice" || typeof e.summary !== "string" || typeof e.at !== "number") continue;
    if (since !== undefined && e.at < since) continue;
    const m = NOTE.exec(e.summary);
    const kind = e.summary.startsWith("Voice wake:") ? "miss" : e.summary.startsWith("Spoken approval:") ? "answer" : e.summary.startsWith("Voice request:") ? "request" : null;
    if (!kind) continue;
    out.push({ at: e.at, kind, voice: m ? (m[1] ?? "none") : "none", score: m && m[2] ? Number(m[2]) : null, ignored: !!(m && m[3]) });
  }
  return out.sort((a, b) => a.at - b.at);
}

const fmt = (n) => (Math.round(n * 100 + 1e-6) / 100).toFixed(2); // 0.345 -> 0.35, not 0.34
function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const clock = (ms) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** The report for these audit log lines (newest sessions last). */
export function summarise(lines, since) {
  const entries = parse(lines, since);
  if (!entries.length) return "No voice entries.";
  const sessions = [];
  for (const e of entries) {
    const last = sessions.at(-1);
    if (last && e.at - last.at(-1).at <= GAP_MS) last.push(e);
    else sessions.push([e]);
  }
  return sessions
    .map((s, i) => {
      const requests = s.filter((e) => e.kind === "request");
      const answers = s.filter((e) => e.kind === "answer");
      const rows = [
        `Session ${i + 1}: ${clock(s[0].at)} – ${clock(s.at(-1).at)}`,
        `  requests: ${requests.length}, refused: ${requests.filter((e) => e.ignored).length}, wakes with nothing heard: ${s.filter((e) => e.kind === "miss").length}`,
      ];
      for (const v of ["match", "no-match"]) {
        const scores = requests.filter((e) => e.voice === v && e.score !== null).map((e) => e.score);
        if (scores.length) rows.push(`  ${v} ${scores.length}: ${fmt(Math.min(...scores))} / ${fmt(median(scores))} / ${fmt(Math.max(...scores))}  (min / median / max)`);
      }
      const unknown = requests.filter((e) => e.voice === "unknown").length;
      if (unknown) rows.push(`  unknown ${unknown} (too short to judge)`);
      const none = requests.filter((e) => e.voice === "none").length;
      if (none) rows.push(`  no voiceprint ${none}`);
      if (answers.length) rows.push(`  spoken answers: ${answers.length} (${answers.map((a) => (a.score === null ? a.voice : `${a.voice} ${fmt(a.score)}`)).join(", ")})`);
      return rows.join("\n");
    })
    .join("\n\n");
}

const STAGES = [
  ["pillMs", "wake to pill"],
  ["textMs", "text ready"],
  ["firstTextMs", "model's first text"],
  ["firstWordMs", "first spoken word"],
  ["firstToolMs", "first tool"],
  ["doneMs", "done"],
];

/** How long each stage took, from the end of speech (voice-timing.jsonl lines): count, median, slowest 10%. */
export function summariseTimings(lines, since) {
  const entries = [];
  for (const line of lines) {
    try {
      const t = JSON.parse(line);
      if (t && typeof t.at === "number" && (since === undefined || t.at >= since)) entries.push(t);
    } catch {
      continue;
    }
  }
  if (!entries.length) return "No timings yet.";
  const secs = (n) => (n / 1000).toFixed(1) + " s";
  const rows = [];
  for (const [key, label] of STAGES) {
    const xs = entries.map((e) => e[key]).filter((n) => typeof n === "number").sort((a, b) => a - b);
    if (xs.length) rows.push(`  ${label.padEnd(20)}${String(xs.length).padStart(4)}${secs(median(xs)).padStart(9)}${secs(xs[Math.ceil(xs.length * 0.9) - 1]).padStart(9)}`);
  }
  return ["Time from the end of speech    n   median  slowest 10%", ...rows].join("\n");
}

function defaultFile() {
  const base = process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support") : (process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"));
  return path.join(base, "Clowder", "audit.jsonl");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const file = opt("--file") ?? defaultFile();
  const sinceArg = opt("--since");
  const since = sinceArg ? new Date(sinceArg + (sinceArg.length === 10 ? "T00:00:00" : "")).getTime() : undefined;
  if (sinceArg && !Number.isFinite(since)) {
    console.error(`--since: not a date: ${sinceArg}`);
    process.exit(2);
  }
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    console.error(`Couldn't read ${file}`);
    process.exit(1);
  }
  console.log(summarise(text.split("\n").filter(Boolean), since));
  let times = "";
  try {
    times = fs.readFileSync(path.join(path.dirname(file), "voice-timing.jsonl"), "utf8");
  } catch {
    // none recorded yet
  }
  console.log("\n" + summariseTimings(times.split("\n").filter(Boolean), since));
}
