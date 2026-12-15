import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { editTurn, MAX_TRANSCRIPT, meetingUrl, parseMeetingSummary, segmentsFromClips, SPEAKER_LABELS, type Meeting, type MeetingPart, type MeetingSummary, type MeetingTrack } from "../lib/meetings";
import type { ProviderConnection } from "../types";

interface Deps {
  dir: string; changed: () => void;
  /** Cloud providers return text; local speech also returns timed parts relative to the clip. */
  transcribe: (connection: ProviderConnection, audio: string, mime: string, language: string, signal: AbortSignal) => Promise<string | { text: string; parts: MeetingPart[] }>;
}
export class MeetingStore {
  private root: string;
  private jobs = new Map<string, AbortController>();
  constructor(private deps: Deps) {
    this.root = path.join(deps.dir, "meetings");
    for (const m of this.list()) {
      let changed = false;
      if (m.audio?.phase === "recording") { m.audio.phase = "interrupted"; changed = true; }
      if (m.transcribing) { m.transcribing = false; m.transcriptionError = "Transcription was interrupted. Retry to continue from the saved audio."; changed = true; }
      if (changed) this.save(m);
    }
  }
  private location(id: string): string {
    if (!/^mtg-[a-f0-9-]{36}$/.test(id)) throw Error("Invalid meeting.");
    return path.join(this.root, id + ".json");
  }
  private audioDir(id: string): string { this.location(id); return path.join(this.root, id); }
  get(id: string): Meeting { return JSON.parse(fs.readFileSync(this.location(id), "utf8")); }
  list(): Meeting[] {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root).filter((p) => /^mtg-[a-f0-9-]{36}\.json$/.test(p)).map((p) => this.get(p.slice(0, -5))).sort((a, b) => b.createdAt - a.createdAt);
  }
  private save(m: Meeting): Meeting {
    const file = this.location(m.id), tmp = `${file}.${randomUUID()}.tmp`;
    fs.mkdirSync(this.root, { recursive: true });
    try { fs.writeFileSync(tmp, JSON.stringify(m), { mode: 0o600 }); fs.renameSync(tmp, file); }
    finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    this.deps.changed(); return m;
  }
  create(title: string, url: string): Meeting {
    if (typeof title !== "string" || !title.trim() || title.length > 200) throw Error("Give the meeting a title (up to 200 characters).");
    if (typeof url !== "string" || url.length > 3000) throw Error("Check the meeting link.");
    return this.save({ id: "mtg-" + randomUUID(), title: title.trim(), url: meetingUrl(url), createdAt: Date.now(), transcript: { revision: 0, segments: [], source: "text" } });
  }
  recover(exceptId?: string): void {
    for (const m of this.list()) if (m.id !== exceptId && m.audio?.phase === "recording") { m.audio.phase = "interrupted"; this.save(m); }
  }
  begin(id: string): Meeting {
    if (this.list().some((m) => m.audio?.phase === "recording")) throw Error("Stop the current recording first.");
    const m = this.get(id);
    if (m.audio?.clips.length) throw Error("Create a new meeting to record again; the original audio is kept.");
    if (this.jobs.has(id)) throw Error("Stop transcription first.");
    m.audio = { phase: "recording", durationMs: 0, clips: [] };
    return this.save(m);
  }
  append(id: string, index: number, startMs: number, endMs: number, base64: string, mime: string, track: MeetingTrack = "mixed"): Meeting {
    const m = this.get(id);
    if (m.audio?.phase !== "recording") throw Error("This meeting is not recording.");
    if (!["you", "others", "mixed"].includes(track)) throw Error("Unknown recording track.");
    // Up to 125 one-minute clips per track: two tracks share an index space of 250.
    if (!Number.isInteger(index) || index < 0 || index >= 250 || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || endMs > 2 * 3600_000 + 5000 || endMs - startMs > 150_000) throw Error("Invalid recording segment or recording exceeds two hours.");
    if (!/^audio\/(webm|ogg|mp4)(;.*)?$/.test(mime) || typeof base64 !== "string" || base64.length > 28_000_000) throw Error("Unsupported recording segment.");
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw Error("Audio segment must be under 20 MB.");
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (index < m.audio.clips.length && m.audio.clips[index]?.hash === hash) return m;
    if (index !== m.audio.clips.length || (index && startMs < m.audio.clips[index - 1]!.startMs)) throw Error("Recording segments arrived out of order.");
    if (m.audio.clips.filter((c) => (c.track ?? "mixed") === track).length >= 125) throw Error("Recording reached the two-hour limit.");
    if (m.audio.clips.reduce((s, c) => s + c.bytes, 0) + bytes.length > 128 * 1024 * 1024) throw Error("Recording reached the 128 MB limit.");
    const dir = this.audioDir(id); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${index}.audio`), tmp = file + ".tmp";
    try { fs.writeFileSync(tmp, bytes, { mode: 0o600 }); fs.renameSync(tmp, file); }
    finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    m.audio.clips.push({ index, startMs, endMs, mime, bytes: bytes.length, hash, ...(track === "mixed" ? {} : { track }) }); m.audio.durationMs = endMs;
    return this.save(m);
  }
  finish(id: string, interrupted = false): Meeting {
    const m = this.get(id); if (m.audio?.phase === "recording") { m.audio.phase = interrupted ? "interrupted" : "stopped"; this.save(m); } return m;
  }
  setTranscript(id: string, text: string): Meeting {
    const m = this.get(id);
    if (m.audio?.phase === "recording" || this.jobs.has(id)) throw Error("Stop recording or transcription before editing the transcript.");
    if (typeof text !== "string" || text.length > MAX_TRANSCRIPT) throw Error(`Transcript must be under ${MAX_TRANSCRIPT.toLocaleString()} characters.`);
    m.transcript = { revision: m.transcript.revision + 1, source: "text", segments: text.trim() ? [{ id: "text", startMs: 0, text: text.trim() }] : [] };
    m.summaryError = undefined;
    return this.save(m);
  }
  /** Replaces one turn (consecutive segments) with new text, keeping every other segment as is. */
  editTurn(id: string, revision: number, ids: string[], text: string): Meeting {
    const m = this.get(id);
    if (m.audio?.phase === "recording" || this.jobs.has(id)) throw Error("Stop recording or transcription before editing the transcript.");
    if (m.transcript.revision !== revision) throw Error("The transcript changed. Reopen the meeting.");
    if (!Array.isArray(ids) || ids.length > 5000 || ids.some((x) => typeof x !== "string") || typeof text !== "string") throw Error("Invalid transcript edit.");
    const segments = editTurn(m.transcript.segments, ids, text);
    if (segments.reduce((n, s) => n + s.text.length, 0) > MAX_TRANSCRIPT) throw Error(`Transcript must be under ${MAX_TRANSCRIPT.toLocaleString()} characters.`);
    m.transcript = { ...m.transcript, revision: revision + 1, segments };
    m.summaryError = undefined;
    return this.save(m);
  }
  /** Title, notes and speaker names. None of these changes the transcript revision. */
  update(id: string, patch: { title?: string; notes?: string; speakers?: Record<string, string> }): Meeting {
    const m = this.get(id);
    if (!patch || typeof patch !== "object") throw Error("Invalid meeting update.");
    if (patch.title !== undefined) {
      if (typeof patch.title !== "string" || !patch.title.trim() || patch.title.trim().length > 200) throw Error("Give the meeting a title (up to 200 characters).");
      m.title = patch.title.trim();
    }
    if (patch.notes !== undefined) {
      if (typeof patch.notes !== "string" || patch.notes.length > 20_000) throw Error("Notes must be under 20,000 characters.");
      m.notes = patch.notes;
    }
    if (patch.speakers !== undefined) {
      if (!patch.speakers || typeof patch.speakers !== "object") throw Error("Invalid speaker names.");
      const speakers = { ...m.speakers };
      for (const [label, value] of Object.entries(patch.speakers)) {
        if (!(SPEAKER_LABELS as readonly string[]).includes(label) || typeof value !== "string" || value.trim().length > 40) throw Error("Speaker names must be up to 40 characters, for You or Others.");
        if (value.trim()) speakers[label] = value.trim(); else delete speakers[label];
      }
      m.speakers = speakers;
    }
    return this.save(m);
  }
  askRun(id: string, revision: number, threadId: string): Meeting {
    const m = this.get(id);
    if (m.transcript.revision !== revision || !m.transcript.segments.length) throw Error("The transcript changed. Reopen the meeting.");
    if (typeof threadId !== "string" || !threadId || threadId.length > 150) throw Error("Invalid meeting conversation.");
    m.askRun = { threadId, revision }; return this.save(m);
  }
  async transcribe(id: string, connection: ProviderConnection, language = ""): Promise<Meeting> {
    let m = this.get(id);
    if (this.jobs.has(id) || m.audio?.phase === "recording") throw Error("Stop recording or the current transcription first.");
    if (!m.audio?.clips.length) throw Error("Record some audio first, or paste a transcript instead.");
    language = /^[a-z]{2}$/i.test(language) ? language.toLowerCase() : "";
    const rerun = !m.transcriptionError && m.audio.clips.every((c) => c.text !== undefined);
    // Keep the prior transcript until new results arrive, but never resume a
    // failed rerun using unprocessed checkpoints from the previous attempt.
    if (rerun) for (const clip of m.audio.clips) { delete clip.text; delete clip.parts; delete clip.provider; delete clip.language; }
    const controller = new AbortController();
    m.transcribing = true; m.transcriptionError = undefined; this.save(m);
    this.jobs.set(id, controller);
    try {
      for (let index = 0; index < m.audio!.clips.length; index++) {
        controller.signal.throwIfAborted(); m = this.get(id);
        const clip = m.audio!.clips[index]!;
        if (rerun || !clip.text?.trim() || clip.provider !== connection.id || clip.language !== language) {
          const audio = fs.readFileSync(path.join(this.audioDir(id), `${index}.audio`)).toString("base64");
          const result = await this.deps.transcribe(connection, audio, clip.mime, language, controller.signal);
          controller.signal.throwIfAborted();
          // Re-read after the (long) wait so notes, title and names saved meanwhile aren't overwritten.
          m = this.get(id); const fresh = m.audio!.clips[index]!;
          if (typeof result === "string") { fresh.text = result; delete fresh.parts; }
          else { fresh.text = result.text; fresh.parts = result.parts.map((p) => ({ startMs: fresh.startMs + p.startMs, endMs: fresh.startMs + p.endMs, text: p.text })); }
          fresh.provider = connection.id; fresh.language = language;
        }
        const segments = segmentsFromClips(m.audio!.clips, connection.id, language);
        if (segments.reduce((n, s) => n + s.text.length, 0) > MAX_TRANSCRIPT) throw Error("Transcript exceeds the supported size; saved audio is retained.");
        m.transcript = { revision: m.transcript.revision + 1, source: "audio", segments, language }; this.save(m);
      }
      m = this.get(id); m.transcribing = false;
      if (!m.transcript.segments.length) m.transcriptionError = "No clear speech was recognized. Your audio is saved. Check the spoken language and retry when speech is audible.";
      return this.save(m);
    } catch (e) {
      m = this.get(id); m.transcribing = false; m.transcriptionError = controller.signal.aborted ? "Transcription stopped. Retry to continue from saved segments." : e instanceof Error ? e.message : "Transcription failed. Saved audio is retained.";
      return this.save(m);
    } finally { this.jobs.delete(id); }
  }
  cancelTranscription(id: string): void { this.jobs.get(id)?.abort(); }
  summaryRun(id: string, revision: number, threadId: string): Meeting {
    const m = this.get(id);
    if (m.transcript.revision !== revision || !m.transcript.segments.length || m.transcribing || m.audio?.phase === "recording") throw Error("Save the completed transcript before summarizing.");
    if (typeof threadId !== "string" || threadId.length > 150) throw Error("Invalid summary conversation.");
    m.summaryRun = { revision, threadId }; m.summaryError = undefined; return this.save(m);
  }
  saveSummary(id: string, revision: number, threadId: string, replyId: string, summary?: MeetingSummary, error?: string): Meeting {
    const m = this.get(id);
    if (m.transcript.revision !== revision || m.summaryRun?.threadId !== threadId) throw Error("The transcript changed. Generate a new summary.");
    if (typeof replyId !== "string" || !replyId || replyId.length > 150) throw Error("Invalid summary reply.");
    if (summary) m.summary = { revision, replyId, value: parseMeetingSummary(JSON.stringify(summary), m.transcript.segments) };
    m.summaryError = error?.slice(0, 1000); return this.save(m);
  }
  remove(id: string): void {
    const m = this.get(id); if (m.audio?.phase === "recording" || this.jobs.has(id)) throw Error("Stop recording/transcription before deleting this meeting.");
    const dir = path.resolve(this.audioDir(id));
    if (path.dirname(dir) !== path.resolve(this.root)) throw Error("Invalid meeting folder.");
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true });
    fs.unlinkSync(this.location(id)); this.deps.changed();
  }
  stop(): void { for (const c of this.jobs.values()) c.abort(); }
}
