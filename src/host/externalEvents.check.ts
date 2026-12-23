/** Isolated fixtures only: no real accounts, user profile, or model calls. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ExternalEvents } from "./externalEvents";
import { readExternal, testWatchRead, type WatchRead } from "./externalReaders";
import { externalSignature, parseExternalWatch } from "../lib/externalEvents";
import type { Automation } from "../types";
import { planImport } from "../lib/agentImport";
import type { Prefs } from "../types";
import { unwrapWatchResponse } from "./composio";

async function main() {
  const realNow = Date.now; let now = 1_800_000_000_000; Date.now = () => now;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-events-check-"));
  const journal = path.join(dir, "external-events.json");
  let contents = "A", root = "fixture-folder";
  const a: Automation = { id: "watch", botId: "bot", name: "Fixture", prompt: "Summarize changes", schedule: { kind: "daily", time: "09:00" }, enabled: true, nextRun: Number.MAX_SAFE_INTEGER, trigger: "external", externalWatch: { kind: "file", path: "notes.txt", deviceId: "pc", armedAt: now } };
  const deps = { dir, deviceId: "pc", snapshot: () => ({ automations: [a] }), files: { root: () => root, read: () => contents }, read: (async () => { throw Error("File watch must not contact apps"); }) as WatchRead };
  try {
    let service = new ExternalEvents(deps), sig = externalSignature(a);
    assert.equal((await service.check(a.id, sig)).phase, "watching");
    now += 11_000; contents = "B";
    const queued = await service.check(a.id, sig); assert.equal(queued.phase, "queued");
    assert.equal(queued.batch!.records[0].data.path, "notes.txt");
    assert.ok(!JSON.stringify(queued).includes('"B"'), "file contents stay out of events");
    service = new ExternalEvents(deps);
    assert.equal((await service.check(a.id, sig)).batch!.id, queued.batch!.id, "queued batches survive restart");
    const batch = service.begin(a.id, sig, queued.batch!.id, queued.batch!.records.map((r) => r.id)); assert.ok(batch);
    assert.equal(service.begin(a.id, sig, batch.id, []), null, "cannot begin twice");
    service.link(a.id, sig, batch.id, "test-thread");
    service = new ExternalEvents(deps);
    const interrupted = await service.check(a.id, sig); assert.equal(interrupted.phase, "attention"); assert.equal(interrupted.flight?.threadId, "test-thread");
    service.resume(a.id, sig); assert.equal((await service.check(a.id, sig)).phase, "watching");
    now += 11_000; contents = "A";
    const again = await service.check(a.id, sig); assert.equal(again.phase, "queued", "A → B → A fires again");
    const second = service.begin(a.id, sig, again.batch!.id, again.batch!.records.map((r) => r.id))!;
    service.complete(a.id, sig, second.id);
    now += 11_000; root = "different-folder";
    assert.match((await service.check(a.id, sig)).error!, /working folder changed/);
    a.enabled = false; assert.equal((await service.check(a.id, sig)).phase, "saving");
    a.enabled = true; a.externalWatch = { ...a.externalWatch!, armedAt: now }; sig = externalSignature(a);
    assert.equal((await service.check(a.id, sig)).phase, "watching", "saving again baselines the new folder");
    assert.equal((await new ExternalEvents({ ...deps, deviceId: "other-pc" }).check(a.id, sig)).phase, "off");
    for (const bad of ["../secret", "C:\\secret", "/etc/passwd", "a/../b", "a//b"]) assert.throws(() => parseExternalWatch({ kind: "file", path: bad }));
    assert.throws(() => parseExternalWatch({ kind: "gmail", query: "x" }, true));
    const imported = planImport({ bots: [], skills: [], connections: [], mcpServers: [], prefs: {} as Prefs }, { format: "clowder-agent", version: 1, agent: { id: "bot", name: "Fixture agent" }, automations: [a, { ...a, externalWatch: { kind: "file", path: "../secret" } }] }, (p) => `${p}-${Math.random()}`);
    assert.equal(imported.automations[0].enabled, false);
    assert.equal(imported.automations[0].nextRun, Number.MAX_SAFE_INTEGER);
    assert.equal(imported.automations[0].externalWatch?.armedAt, undefined);
    assert.equal(imported.automations[0].externalWatch?.kind === "file" && imported.automations[0].externalWatch.deviceId, undefined);
    assert.equal(imported.automations[1].trigger, "external"); assert.equal(imported.automations[1].externalWatch, undefined);
    assert.deepEqual(unwrapWatchResponse({ successful: true, data: { status: 200, data: { messages: [] } }, error: null }), { messages: [] });
    assert.throws(() => unwrapWatchResponse({ successful: true, data: { status: 403, data: { error: {} } } }), /denied read access/);
    assert.throws(() => unwrapWatchResponse({ successful: true, data: { status: 401, data: {} } }), /sign-in/);

    let metadataReads = 0;
    const read: WatchRead = async (app, account, endpoint, q) => {
      assert.equal(account, "fixture-account");
      if (app === "gmail") {
        if (endpoint.endsWith("/messages")) { assert.match(q.q, /from:fixture/); return { messages: [{ id: "old" }, { id: "new" }] }; }
        metadataReads++; assert.equal(q.format, "metadata");
        return { id: "new", internalDate: String(now), payload: { headers: [{ name: "Subject", value: "Fixture message" }] } };
      }
      if (app === "calendar") return { items: [{ id: "event", etag: "v2", updated: new Date(now).toISOString(), summary: "Fixture meeting" }] };
      return [{ id: "pr", type: "PullRequestEvent", created_at: new Date(now).toISOString(), payload: { action: "opened", pull_request: { title: "Fixture PR" } } }, { id: "closed", type: "PullRequestEvent", created_at: new Date(now).toISOString(), payload: { action: "closed" } }];
    };
    const signal = new AbortController().signal;
    for (const watch of [{ kind: "gmail", query: "in:inbox" }, { kind: "calendar", calendarId: "primary", query: "" }, { kind: "github", owner: "fixture", repo: "repo", event: "all" }] as const) {
      let called = false;
      await testWatchRead({ ...watch, accountId: "fixture-account" }, async (_app, account, endpoint, query) => {
        called = true; assert.equal(account, "fixture-account"); assert.ok(endpoint.startsWith("https://"));
        assert.equal(query.maxResults ?? query.per_page, "1");
        if (watch.kind !== "github") assert.ok(query.fields?.endsWith("/id"), "checks don't fetch message or calendar content");
        return {};
      }, signal);
      assert.equal(called, true);
    }
    await assert.rejects(() => testWatchRead({ kind: "gmail", query: "", accountId: "fixture-account" }, async () => { throw Error("read access denied"); }, signal), /read access denied/);
    const gmail = await readExternal({ kind: "gmail", query: "from:fixture", accountId: "fixture-account" }, now - 1, read, signal, ["gmail:old"]);
    assert.equal(gmail.length, 1); assert.equal(metadataReads, 1); assert.equal(gmail[0].data.subject, "Fixture message");
    const calendar = await readExternal({ kind: "calendar", calendarId: "primary", query: "", accountId: "fixture-account" }, now - 1, read, signal);
    assert.equal(calendar[0].id, "calendar:event:v2");
    const github = await readExternal({ kind: "github", owner: "fixture", repo: "repo", event: "pull-request-opened", accountId: "fixture-account" }, now - 1, read, signal);
    assert.deepEqual(github.map((r) => r.id), ["pr"]);
    await assert.rejects(() => readExternal({ kind: "calendar", calendarId: "primary", query: "", accountId: "fixture-account" }, now - 1, async () => ({ items: Array.from({ length: 51 }, (_, i) => ({ id: String(i), updated: new Date(now).toISOString() })) }), signal), /More than 50/);

    // A failed API read must not consume the interval or advance its watermark.
    a.externalWatch = { kind: "gmail", query: "from:fixture", accountId: "fixture-account", armedAt: now };
    const remoteSig = externalSignature(a);
    const remote = new ExternalEvents({ ...deps, read: async () => { throw Error("fixture network failure"); } });
    const failedRead = await remote.check(a.id, remoteSig);
    assert.equal(failedRead.phase, "error");
    // read before sending (spec 2026-12-22-outbound-check-design, goal 5): a failed read queues nothing, so nothing can start
    assert.equal(failedRead.batch, undefined); assert.equal(failedRead.pending, 0);
    assert.equal(remote.begin(a.id, remoteSig, "any-batch", ["gmail:new"]), null, "no run begins after a failed read");
    const saved = JSON.parse(fs.readFileSync(journal, "utf8"))[a.id]; assert.equal(saved.since, now); assert.equal(saved.seen.length, 0);
    now += 121_000;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = new ExternalEvents({ ...deps, read: async () => { await gate; return { messages: [] }; } });
    const checking = slow.check(a.id, remoteSig);
    assert.equal((await slow.check(a.id, remoteSig)).phase, "checking", "one read per watch at a time");
    a.enabled = false; release();
    assert.equal((await checking).phase, "off", "disabling during a read discards the result");
    assert.equal(JSON.parse(fs.readFileSync(journal, "utf8"))[a.id].since, saved.since);
    console.log("External event checks passed: four readers, filters, bounds, dedup, durable queue, interrupted-run review, device and folder binding, safe paths.");
  } finally {
    Date.now = realNow;
    if (fs.existsSync(journal)) fs.unlinkSync(journal);
    fs.rmdirSync(dir);
  }
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
