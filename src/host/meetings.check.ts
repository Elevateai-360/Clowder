import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MeetingStore } from "./meetings";
import { meetingUrl, parseMeetingSummary, meetingNotes } from "../lib/meetings";
import type { ProviderConnection } from "../types";

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-meetings-check-"));
  const connection = { id: "fixture", kind: "groq" } as ProviderConnection;
  let calls: string[] = [], failSecond = true;
  const deps = { dir, changed: () => {}, transcribe: async (_c: ProviderConnection, audio: string, _mime: string, _lang: string, _signal: AbortSignal) => {
    const data = Buffer.from(audio, "base64").toString(); calls.push(data);
    if (data === "second" && failSecond) throw Error("fixture network interruption");
    return data === "first" ? "Maya will send the report on Monday." : "We decided to launch the pilot.";
  } };
  const store = new MeetingStore(deps);
  try {
    for (const u of ["https://meet.google.com/abc-defg-hij", "https://us02web.zoom.us/j/123456789?pwd=test", "https://teams.microsoft.com/l/meetup-join/test", "https://teams.live.com/meet/123"]) assert.ok(meetingUrl(u));
    for (const u of ["http://meet.google.com/abc-defg-hij", "https://zoom.us.evil.test/j/123", "https://evil.test/meet", "https://user:pass@meet.google.com/abc-defg-hij", "https://meet.google.com:444/abc-defg-hij"]) assert.throws(() => meetingUrl(u));
    const m = store.create("Fixture meeting", "https://meet.google.com/abc-defg-hij");
    store.begin(m.id);
    const append = (index: number, value: string) => store.append(m.id, index, index * 60_000, (index + 1) * 60_000, Buffer.from(value).toString("base64"), "audio/webm");
    append(0, "first"); append(0, "first");
    assert.equal(store.get(m.id).audio!.clips.length, 1, "a retried clip is idempotent");
    assert.throws(() => append(0, "different"), /out of order/);
    assert.throws(() => append(2, "third"), /out of order/);
    assert.throws(() => store.setTranscript(m.id, "overwrite while recording"), /Stop/);
    append(1, "second"); store.finish(m.id);
    assert.equal(store.get(m.id).transcript.segments.length, 0, "capture doesn't trigger transcription");
    const partial = await store.transcribe(m.id, connection);
    assert.match(partial.transcriptionError!, /network interruption/);
    assert.equal(partial.transcript.segments.length, 1, "completed transcription is saved before failure");
    failSecond = false; calls = [];
    const done = await store.transcribe(m.id, connection);
    assert.deepEqual(calls, ["second"], "retry reuses the completed first segment");
    assert.equal(done.transcript.segments.length, 2);
    assert.equal(done.transcript.segments[1].startMs, 60_000);
    assert.equal(done.summary, undefined, "transcription doesn't generate a summary");
    const raw = { overview: "The team discussed a pilot.", decisions: ["Launch the pilot."], actions: [{ title: "Send the report", owner: "Maya", due: "Monday", evidence: "Maya will send the report on Monday." }], questions: [] };
    const summary = parseMeetingSummary(JSON.stringify(raw), done.transcript.segments);
    assert.equal(parseMeetingSummary(JSON.stringify({ ...raw, actions: [{ title: "Invented", evidence: "An unspoken promise" }] }), done.transcript.segments).actions[0]!.verified, false, "an unfound quote is kept, marked unverified");
    store.summaryRun(m.id, done.transcript.revision, "summary-thread");
    for (const bad of ["", "x".repeat(151), 42 as unknown as string]) assert.throws(() => store.saveSummary(m.id, done.transcript.revision, "summary-thread", bad, summary), /Invalid summary reply/);
    store.saveSummary(m.id, done.transcript.revision, "summary-thread", "reply", summary);
    assert.match(meetingNotes(store.get(m.id)), /Maya/);
    store.setTranscript(m.id, "Edited transcript. No decisions made.");
    assert.throws(() => store.saveSummary(m.id, done.transcript.revision, "summary-thread", "reply", summary), /transcript changed/);
    assert.match(meetingNotes(store.get(m.id)), /Summary \(from an earlier transcript\)[\s\S]*Send the report/, "stale summaries are exported under a notice");
    calls = [];
    const english = await store.transcribe(m.id, connection, "EN");
    assert.deepEqual(calls, ["first", "second"], "changing language reruns saved audio");
    assert.equal(english.transcript.language, "en");
    assert.ok(english.audio!.clips.every((c) => c.language === "en"));
    calls = []; await store.transcribe(m.id, connection, "en");
    assert.deepEqual(calls, ["first", "second"], "Transcribe again actually reruns completed audio");
    failSecond = true; calls = [];
    const failedRerun = await store.transcribe(m.id, connection, "en");
    assert.match(failedRerun.transcriptionError!, /network interruption/);
    assert.equal(failedRerun.audio!.clips[1].text, undefined, "failed rerun cannot retain an old successful checkpoint");
    failSecond = false; calls = []; await store.transcribe(m.id, connection, "en");
    assert.deepEqual(calls, ["second"], "retry resumes the new rerun and reprocesses its failed segment");
    let silentCalls = 0;
    const silentStore = new MeetingStore({ ...deps, transcribe: async () => { silentCalls++; return ""; } });
    const silent = silentStore.create("No recognized speech", ""); silentStore.begin(silent.id);
    silentStore.append(silent.id, 0, 0, 1000, Buffer.from("silence").toString("base64"), "audio/webm"); silentStore.finish(silent.id);
    assert.match((await silentStore.transcribe(silent.id, connection, "en")).transcriptionError!, /No clear speech/);
    await silentStore.transcribe(silent.id, connection, "en");
    assert.equal(silentCalls, 2, "empty recognition is not reused forever on retry");
    const pasted = store.create("Transcript only", "");
    const imported = store.setTranscript(pasted.id, "Maya will send the report on Monday.");
    assert.equal(imported.audio, undefined, "pasted transcripts work independently of capture");
    assert.ok(parseMeetingSummary(JSON.stringify(raw), imported.transcript.segments));
    // Two tracks: You (microphone) and Others (computer audio), merged by time.
    const trackStore = new MeetingStore({ ...deps, transcribe: async (_c: ProviderConnection, audio: string) => {
      const data = Buffer.from(audio, "base64").toString();
      return data === "others" ? { text: "a b", parts: [{ startMs: 2000, endMs: 3000, text: "a" }, { startMs: 5000, endMs: 6000, text: "b" }] } : "mine";
    } });
    const duo = trackStore.create("Two tracks", ""); trackStore.begin(duo.id);
    assert.throws(() => trackStore.append(duo.id, 0, 0, 1000, Buffer.from("x").toString("base64"), "audio/webm", "both" as never), /track/i);
    trackStore.append(duo.id, 0, 60_000, 120_000, Buffer.from("you").toString("base64"), "audio/webm", "you");
    trackStore.append(duo.id, 1, 60_000, 120_000, Buffer.from("others").toString("base64"), "audio/webm", "others");
    trackStore.finish(duo.id);
    const duoDone = await trackStore.transcribe(duo.id, connection, "en");
    assert.deepEqual(duoDone.transcript.segments.map((x) => [x.speaker, x.startMs, x.text]), [["You", 60_000, "mine"], ["Others", 62_000, "a"], ["Others", 65_000, "b"]]);
    // Old clips without a track stay unlabelled.
    assert.equal(done.transcript.segments.every((x) => x.speaker === undefined), true);
    // The 125-clip ceiling counts per track.
    const long = trackStore.create("Two hours", ""); trackStore.begin(long.id);
    const tiny = Buffer.from("x").toString("base64");
    for (let k = 0; k < 125; k++) {
      trackStore.append(long.id, 2 * k, k * 57_000, k * 57_000 + 57_000, tiny, "audio/webm", "you");
      if (k < 124) trackStore.append(long.id, 2 * k + 1, k * 57_000, k * 57_000 + 57_000, tiny, "audio/webm", "others");
    }
    assert.equal(trackStore.get(long.id).audio!.clips.length, 249, "two tracks may exceed 125 clips in total");
    assert.throws(() => trackStore.append(long.id, 249, 124 * 57_000, 124 * 57_000 + 1000, tiny, "audio/webm", "you"), /two-hour limit/);
    trackStore.finish(long.id);
    // Turn edits keep structure; a stale view fails cleanly.
    const rev = duoDone.transcript.revision;
    assert.throws(() => trackStore.editTurn(duo.id, rev - 1, ["clip-1-0"], "x"), /transcript changed/);
    const edited = trackStore.editTurn(duo.id, rev, ["clip-1-0", "clip-1-1"], "a and b");
    assert.equal(edited.transcript.revision, rev + 1);
    assert.deepEqual(edited.transcript.segments.map((x) => [x.id, x.endMs, x.text]), [["clip-0", 120_000, "mine"], ["clip-1-0", 66_000, "a and b"]]);
    // Metadata never changes the transcript revision.
    const named = trackStore.update(duo.id, { speakers: { Others: " Priya " }, notes: "Bring rates", title: " Renamed " });
    assert.deepEqual([named.speakers, named.notes, named.title, named.transcript.revision], [{ Others: "Priya" }, "Bring rates", "Renamed", rev + 1]);
    assert.deepEqual(trackStore.update(duo.id, { speakers: { Others: "" } }).speakers, {}, "an empty name resets the label");
    assert.throws(() => trackStore.update(duo.id, { speakers: { Boss: "x" } }), /speaker/i);
    assert.throws(() => trackStore.update(duo.id, { notes: "x".repeat(20_001) }), /Notes/);
    assert.throws(() => trackStore.update(duo.id, { title: " " }), /title/);
    assert.throws(() => trackStore.askRun(duo.id, rev, "ask-thread"), /transcript changed/i);
    assert.deepEqual(trackStore.askRun(duo.id, rev + 1, "ask-thread").askRun, { threadId: "ask-thread", revision: rev + 1 });
    for (const row of trackStore.list()) if (row.id === duo.id || row.id === long.id) trackStore.remove(row.id);
    // Notes, title and names saved while a clip is being transcribed survive the transcription save.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slowStore = new MeetingStore({ ...deps, transcribe: async () => { await gate; return "late words"; } });
    const slow = slowStore.create("Slow", ""); slowStore.begin(slow.id);
    slowStore.append(slow.id, 0, 0, 60_000, Buffer.from("x").toString("base64"), "audio/webm", "others"); slowStore.finish(slow.id);
    const job = slowStore.transcribe(slow.id, connection, "en");
    await new Promise((r) => setTimeout(r, 10));
    slowStore.update(slow.id, { notes: "typed during transcription", title: "Renamed meanwhile", speakers: { Others: "Priya" } });
    release(); const slowDone = await job;
    assert.deepEqual([slowDone.notes, slowDone.title, slowDone.speakers, slowDone.transcript.segments[0]?.text], ["typed during transcription", "Renamed meanwhile", { Others: "Priya" }, "late words"], "transcription keeps metadata saved meanwhile");
    slowStore.remove(slow.id);
    const interrupted = store.create("Interrupted capture", ""); store.begin(interrupted.id);
    const restarted = new MeetingStore(deps);
    assert.equal(restarted.get(interrupted.id).audio!.phase, "interrupted");
    assert.throws(() => restarted.get("../outside"), /Invalid/);
    for (const row of restarted.list()) restarted.remove(row.id);
    assert.equal(restarted.list().length, 0);
    console.log("Meeting checks passed: three platforms, bounded/idempotent audio, independent stages, partial retry, interruption recovery, grounded actions, stale-summary rejection, deletion isolation.");
  } finally {
    // Only this test-created directory may be removed.
    const target = path.resolve(dir), temp = path.resolve(os.tmpdir());
    if (path.dirname(target) !== temp || !path.basename(target).startsWith("clowder-meetings-check-")) throw Error("Unsafe test cleanup target");
    fs.rmSync(target, { recursive: true, force: true });
  }
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
