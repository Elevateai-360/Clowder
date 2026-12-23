/// <reference types="node" />
/**
 * Append-only audit log. Every tool decision and run lands here, one JSON line
 * per event, hash-chained so a later edit or deletion is detectable. Summaries
 * are redacted before they get here: no keys, no file contents.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditEvent } from "./protocol";
import { redact as redactSecrets } from "../lib/redact";

let file = "";
let device = "local";
let seq = 0;
let lastHash = "genesis";
let recent: AuditEvent[] = [];
const listeners = new Set<(e: AuditEvent) => void>();

/** A summary as it is kept: keys masked by the one shared helper, then cut short. */
export function redact(text: string): string {
  return redactSecrets(text).slice(0, 400);
}

export function initAudit(dir: string, deviceId: string): void {
  file = path.join(dir, "audit.jsonl");
  device = deviceId;
  try {
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
    recent = lines.slice(-500).map((l) => JSON.parse(l) as AuditEvent);
    const last = recent.at(-1);
    if (last) {
      seq = last.seq;
      lastHash = last.hash;
    }
  } catch {
    recent = [];
  }
}

export function record(event: Omit<AuditEvent, "seq" | "at" | "device" | "prev" | "hash">): AuditEvent {
  const base = { ...event, summary: redact(event.summary), seq: ++seq, at: Date.now(), device, prev: lastHash };
  const hash = createHash("sha256").update(lastHash).update(JSON.stringify(base)).digest("hex");
  const full: AuditEvent = { ...base, hash };
  lastHash = hash;
  recent.push(full);
  if (recent.length > 500) recent = recent.slice(-500);
  try {
    fs.appendFileSync(file, `${JSON.stringify(full)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    /* a full disk must not stop the agent; the in-memory copy still shows */
  }
  listeners.forEach((l) => l(full));
  return full;
}

export function recentEvents(limit = 200): AuditEvent[] {
  return recent.slice(-limit).reverse();
}

/** Events after `afterSeq`, oldest first (for pushing to the database). */
export function eventsAfter(afterSeq: number): AuditEvent[] {
  return recent.filter((e) => e.seq > afterSeq);
}

export function onAudit(fn: (e: AuditEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Re-walks the chain on disk; returns the first broken sequence number, if any. */
export function verifyChain(): { ok: boolean; brokenAt?: number; count: number } {
  let prev = "genesis";
  let count = 0;
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as AuditEvent;
      const { hash, ...rest } = event;
      const expect = createHash("sha256").update(prev).update(JSON.stringify(rest)).digest("hex");
      if (rest.prev !== prev || expect !== hash) return { ok: false, brokenAt: event.seq, count };
      prev = hash;
      count++;
    }
  } catch {
    /* no log yet */
  }
  return { ok: true, count };
}

export function auditPath(): string {
  return file;
}
