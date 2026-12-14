import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Automation } from "../types";
import { externalSignature, parseExternalWatch, type ExternalBatch, type ExternalWatchStatus } from "../lib/externalEvents";
import { digest, readExternal, type WatchRead } from "./externalReaders";

interface Entry {
  signature: string; since: number; seen: string[]; pending: ExternalBatch[];
  lastCheck?: number; nextCheck?: number; baseline?: string; root?: string;
  flight?: { id: string; at: number; threadId?: string }; error?: string; attention?: boolean;
}
interface Deps {
  dir: string; deviceId: string; snapshot: () => { automations?: Automation[] } | null;
  files: { root(bot?: string): string | null; read(rel: string, bot?: string): string };
  read: WatchRead;
}
/** Main-process journal. A batch is removed only in the same atomic write that marks it in flight. */
export class ExternalEvents {
  private entries: Record<string, Entry> = {};
  private active = new Map<string, AbortController>();
  private file: string;
  constructor(private deps: Deps) {
    this.file = path.join(deps.dir, "external-events.json");
    if (fs.existsSync(this.file)) {
      // Corruption must remain visible; never silently reset cursors and replay events.
      this.entries = JSON.parse(fs.readFileSync(this.file, "utf8"));
      for (const e of Object.values(this.entries)) if (e.flight) { e.attention = true; e.error = "The previous run was interrupted. Review its chat before resuming; it will not be repeated."; }
      this.commit(this.entries);
    }
  }
  private commit(next: Record<string, Entry>) {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 }); fs.renameSync(tmp, this.file); this.entries = next; }
    finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  private update(id: string, e?: Entry) { const next = { ...this.entries }; if (e) next[id] = e; else delete next[id]; this.commit(next); }
  private config(id: string, sig: string): Automation | undefined {
    const a = this.deps.snapshot()?.automations?.find((a) => a.id === id && a.enabled && a.trigger === "external");
    if (!a || externalSignature(a) !== sig) return;
    parseExternalWatch(a.externalWatch, true);
    return a;
  }
  private status(e: Entry): ExternalWatchStatus {
    return { phase: e.attention ? "attention" : e.flight ? "running" : e.error ? "error" : e.pending.length ? "queued" : "watching", lastCheck: e.lastCheck, nextCheck: e.nextCheck, error: e.error, pending: e.pending.length, batch: e.pending[0], flight: e.flight };
  }
  async check(id: string, sig: string): Promise<ExternalWatchStatus> {
    const a = this.config(id, sig);
    if (!a) return { phase: "saving", pending: 0 };
    const w = parseExternalWatch(a.externalWatch, true);
    if (w.kind === "file" && w.deviceId !== this.deps.deviceId) return { phase: "off", pending: 0, error: "This file watch runs on the computer where it was saved." };
    let e = this.entries[id];
    if (!e || e.signature !== sig) {
      if (this.active.has(id)) return { phase: "checking", pending: 0 };
      e = { signature: sig, since: Math.max(w.armedAt!, Date.now() - 60_000), seen: [], pending: [] };
      this.update(id, e);
    }
    if (e.attention || e.flight || e.pending.length || (e.nextCheck ?? 0) > Date.now()) return this.status(e);
    if (this.active.has(id)) return { ...this.status(e), phase: "checking" };
    const controller = new AbortController(); this.active.set(id, controller);
    const started = Date.now(), before = e;
    try {
      let next = structuredClone(e);
      let records;
      if (w.kind === "file") {
        const root = this.deps.files.root(a.botId);
        if (!root) throw Error("Choose this agent's working folder first.");
        const hash = digest(this.deps.files.read(w.path, a.botId));
        if (next.root && next.root !== root) throw Error("The working folder changed. Edit and save this watch to use the new folder.");
        records = next.baseline && next.baseline !== hash ? [{ id: `file:${randomUUID()}`, at: started, kind: "file", data: { path: w.path, previousHash: next.baseline, hash } }] : [];
        next.baseline = hash; next.root = root;
      } else records = await readExternal(w, Math.max(w.armedAt!, e.since - (w.kind === "github" ? 6 * 3600_000 : 120_000)), this.deps.read, AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]), e.seen);
      if (!this.config(id, sig) || this.entries[id] !== before || controller.signal.aborted) return { phase: "off", pending: 0 };
      const fresh = records.filter((r) => !next.seen.includes(r.id));
      next.seen = [...new Set([...next.seen, ...records.map((r) => r.id)])].slice(-2000);
      if (fresh.length) next.pending.push({ id: randomUUID(), at: started, records: fresh });
      next.since = started; next.lastCheck = started; next.nextCheck = started + (w.kind === "file" ? 10_000 : 120_000); next.error = undefined;
      this.update(id, next); return this.status(next);
    } catch (err) {
      if (this.entries[id] !== before || controller.signal.aborted) return { phase: "off", pending: 0 };
      const next = { ...before, error: err instanceof Error ? err.message : "Couldn't check this watch.", nextCheck: Date.now() + 120_000 };
      this.update(id, next); return this.status(next);
    } finally { this.active.delete(id); }
  }
  begin(id: string, sig: string, batchId: string, recordIds: string[]): ExternalBatch | null {
    if (!this.config(id, sig)) return null;
    const e = this.entries[id], batch = e?.pending[0];
    if (!e || e.signature !== sig || e.attention || e.flight || batch?.id !== batchId) return null;
    const records = batch.records.filter((r) => recordIds.includes(r.id));
    this.update(id, { ...e, pending: e.pending.slice(1), flight: records.length ? { id: batchId, at: Date.now() } : undefined });
    return records.length ? { ...batch, records } : null;
  }
  link(id: string, sig: string, batch: string, threadId: string) {
    const e = this.entries[id];
    if (!e || e.signature !== sig || e.flight?.id !== batch || !this.config(id, sig)) throw Error("This watch changed before the run started.");
    this.update(id, { ...e, flight: { ...e.flight, threadId } });
  }
  complete(id: string, sig: string, batch: string, error?: string) {
    const e = this.entries[id];
    if (!e || e.signature !== sig || e.flight?.id !== batch) return;
    this.update(id, { ...e, flight: error ? e.flight : undefined, attention: !!error, error: error?.slice(0, 500) });
  }
  resume(id: string, sig: string) {
    const e = this.entries[id]; if (!e || e.signature !== sig || !this.config(id, sig)) return;
    this.update(id, { ...e, flight: undefined, attention: false, error: undefined, nextCheck: 0 });
  }
  reset(id: string) { this.active.get(id)?.abort(); this.update(id); }
  stop() { for (const c of this.active.values()) c.abort(); }
}
