/// <reference types="node" />
// Settings → Permissions → "Your domains and numbers" (spec 2026-12-22-outbound-check-design): one domain, address,
// link prefix or phone number per line. The outbound check never holds a step for these. Kept in the main process
// next to the permission rules (userData/outbound-mine.json), device-local and never synced, for the same reason as
// the rules: whoever can write to the database must not be able to widen what agents may send from this machine.
import fs from "node:fs";
import path from "node:path";
import { record } from "./audit";
import { emptyMine, mergeMine, mineLine, type Mine } from "../lib/outboundCheck";

const MAX_LINES = 500;
const MAX_LINE = 200;

let file = "";
let lines: string[] = [];
let parsed: Mine = emptyMine();

function tidy(input: unknown): string[] {
  const list = Array.isArray(input) ? input : typeof input === "string" ? input.split(/\r?\n/) : [];
  const out: string[] = [];
  for (const l of list) {
    const t = typeof l === "string" ? l.trim().slice(0, MAX_LINE) : "";
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_LINES);
}

// the signed-in Clowder account's own address counts as yours too (only that address, never its whole mail domain);
// kept in memory and never written to the file, so signing out or switching accounts drops it
let account: string[] = [];

function use(next: string[]): void {
  lines = next;
  parsed = mergeMine(...lines.map(mineLine), ...account.map(mineLine));
}

/** The signed-in account's email address(es), from the main process's account status. */
export function setAccountMine(emails: Array<string | null | undefined>): void {
  const next = tidy(emails.filter((e): e is string => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim())).map((e) => e.trim().toLowerCase()));
  if (next.join("\n") === account.join("\n")) return;
  account = next;
  use(lines);
}

export function initOutboundMine(dir: string): void {
  file = path.join(dir, "outbound-mine.json");
  try {
    use(tidy((JSON.parse(fs.readFileSync(file, "utf8")) as { lines?: unknown }).lines));
  } catch {
    use([]);
  }
}

function save(): void {
  if (!file) return;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, lines }), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The setting as the user wrote it, one entry per line. */
export function outboundMineLines(): string[] {
  return [...lines];
}

/** The setting, parsed for the outbound check. */
export function outboundMine(): Mine {
  return parsed;
}

/** Replace the whole list (Settings → Permissions). */
export function setOutboundMine(input: unknown): string[] {
  const next = tidy(input);
  const added = next.filter((l) => !lines.includes(l)).length;
  const removed = lines.filter((l) => !next.includes(l)).length;
  use(next);
  save();
  if (added || removed) record({ kind: "policy", decidedBy: "user", summary: `Your domains and numbers changed: ${added} added, ${removed} removed` });
  return outboundMineLines();
}

/** "Always allow …" on a held step's card: adds these to the list. */
export function addOutboundMine(values: string[]): void {
  const next = tidy([...lines, ...values]);
  if (next.length === lines.length) return;
  use(next);
  save();
  record({ kind: "policy", decidedBy: "user", summary: `Always allowed for sending: ${values.map((v) => (/^\d+$/.test(v) ? `number ending ${v.slice(-4)}` : v)).join(", ")}` });
}
