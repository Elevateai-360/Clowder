/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import * as learning from "./learning";
import * as library from "./library";
import { initMemory } from "./memory";

const CREW = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const NEW = "11111111-1111-1111-1111-111111111111";
const OLD = "22222222-2222-2222-2222-222222222222";

type Err = { message: string; code?: string } | null;
interface Script {
  /** replies to library_begin_publish, in order */
  begins?: { data?: unknown; error?: Err }[];
  finish?: Err;
  upload?: Err;
  rows?: unknown[];
  files?: string[];
  download?: Buffer;
}

function fake(s: Script = {}) {
  const calls: { name: string; args: unknown }[] = [];
  const uploads: { path: string; opts: unknown }[] = [];
  const removed: string[][] = [];
  const queries: unknown[][] = [];
  const begins = [...(s.begins ?? [])];
  const query = () => {
    const q = {
      select: () => q,
      gt: (...a: unknown[]) => (queries.push(["gt", ...a]), q),
      eq: () => q,
      order: (...a: unknown[]) => (queries.push(["order", ...a]), q),
      limit: async () => ({ data: s.rows ?? [], error: null }),
      maybeSingle: async () => ({ data: { id: NEW, crew_id: CREW, version: 1 }, error: null }),
    };
    return q;
  };
  const client = {
    rpc: async (name: string, args: unknown) => {
      calls.push({ name, args });
      if (name === "library_begin_publish") {
        const r = begins.shift() ?? { data: { id: NEW, version: 1 } };
        return { data: r.data ?? null, error: r.error ?? null };
      }
      if (name === "library_finish_publish") return { data: null, error: s.finish ?? null };
      return { data: null, error: null };
    },
    from: () => query(),
    storage: {
      from: () => ({
        upload: async (p: string, _body: unknown, opts: unknown) => {
          uploads.push({ path: p, opts });
          return { data: s.upload ? null : { path: p }, error: s.upload ?? null };
        },
        list: async () => ({ data: (s.files ?? []).map((name) => ({ name })), error: null }),
        remove: async (paths: string[]) => {
          removed.push(paths);
          return { data: [], error: null };
        },
        download: async () => {
          const b = s.download ?? Buffer.alloc(0);
          return { data: new Blob([new Uint8Array(b)]), error: null };
        },
      }),
    },
  };
  const deps = {
    client: () => client as never,
    me: () => ({ id: "u1", email: "me@x.com", name: "Me" }),
    memoryDir: () => "",
    loadLearned: () => ({ lessons: [], playbooks: [] }),
    readFile: () => "",
    writeFile: () => {},
    rootFor: () => null,
    appVersion: "0",
  };
  return { calls, uploads, removed, queries, deps };
}

const payload = { agent: { id: "b1", name: "Bot" }, skills: [], teammates: {} } as never;

async function main() {
  // signed out: an empty shelf
  assert.deepEqual(await library.list({ ...fake().deps, client: () => null }), []);
  assert.deepEqual(await library.list({ ...fake().deps, me: () => null }), []);
  const shelf = [{ id: NEW, version: 2 }];
  const l = fake({ rows: shelf });
  assert.deepEqual(await library.list(l.deps), shelf);
  assert.deepEqual(l.queries, [
    ["gt", "version", 0],
    ["order", "updated_at", { ascending: false }],
  ]);

  // a new entry: begin (entry null) -> upload v1 (no upsert) -> finish -> tidy the folder
  const a = fake({ files: ["v1.json.gz", "v0-stray.json.gz"] });
  assert.deepEqual(await library.publish(a.deps, payload, [], null), { id: NEW, version: 1 });
  assert.equal(a.calls[0].name, "library_begin_publish");
  assert.equal((a.calls[0].args as { entry: unknown }).entry, null);
  assert.equal((a.calls[0].args as { agent_name: unknown }).agent_name, "Bot");
  assert.equal(a.uploads.length, 1);
  assert.equal(a.uploads[0].path, `${CREW}/${NEW}/v1.json.gz`);
  assert.deepEqual(a.uploads[0].opts, { contentType: "application/gzip", upsert: false });
  assert.deepEqual(a.calls[1], { name: "library_finish_publish", args: { entry: NEW, version: 1 } });
  assert.deepEqual(a.removed, [[`${CREW}/${NEW}/v0-stray.json.gz`]]);

  // updating an entry the captain removed meanwhile: publish it as a new entry
  const b = fake({ begins: [{ error: { message: "This agent isn't in the crew library any more.", code: "P0002" } }, { data: { id: NEW, version: 1 } }] });
  assert.deepEqual(await library.publish(b.deps, payload, [], OLD), { id: NEW, version: 1 });
  assert.deepEqual(
    b.calls.filter((c) => c.name === "library_begin_publish").map((c) => (c.args as { entry: unknown }).entry),
    [OLD, null],
  );

  // other begin errors pass through
  const b2 = fake({ begins: [{ error: { message: "The crew library is full (100 agents).", code: "54000" } }] });
  await assert.rejects(library.publish(b2.deps, payload, [], null), { message: "The crew library is full (100 agents)." });
  assert.equal(b2.uploads.length, 0);

  // the upload fails on a new entry: never finished, the hidden entry is taken back, the error surfaces
  const c = fake({ upload: { message: "boom" }, files: ["v1.json.gz"] });
  await assert.rejects(library.publish(c.deps, payload, [], null), /Couldn't upload the agent: boom/);
  assert.equal(c.calls.some((x) => x.name === "library_finish_publish"), false);
  assert.deepEqual(c.calls.at(-1), { name: "library_remove", args: { entry: NEW } });
  assert.deepEqual(c.removed, [[`${CREW}/${NEW}/v1.json.gz`]]);

  // finish fails on a new entry made after the old one was removed (P0002 -> new): also taken back
  const c2 = fake({ finish: { message: "nope" }, begins: [{ error: { message: "gone", code: "P0002" } }, { data: { id: NEW, version: 1 } }] });
  await assert.rejects(library.publish(c2.deps, payload, [], OLD), { message: "nope" });
  assert.deepEqual(c2.calls.at(-1), { name: "library_remove", args: { entry: NEW } });

  // the upload fails on an existing entry: the entry stays
  const c3 = fake({ upload: { message: "boom" }, begins: [{ data: { id: OLD, version: 3 } }] });
  await assert.rejects(library.publish(c3.deps, payload, [], OLD), /Couldn't upload the agent: boom/);
  assert.equal(c3.calls.some((x) => x.name === "library_remove"), false);
  assert.deepEqual(c3.removed, []);

  // open keeps the package; Add writes it and forgets it
  const snap = { format: "clowder-agent", version: 1, createdAt: 1, appVersion: "0", from: { name: "A", email: "a@x.com" }, parts: [], agent: { id: "b1", name: "Bot" }, skills: [], teammates: {}, redactions: 0 };
  const o = fake({ download: gzipSync(Buffer.from(JSON.stringify(snap))) });
  const opened = await library.open(o.deps, NEW);
  assert.equal(opened.snapshot.agent.name, "Bot");
  assert.deepEqual(library.writeLocal(o.deps, NEW, "b2"), { memoryFiles: 0, lessons: 0, playbooks: 0, files: 0, keptYours: 0, noFolder: false });
  assert.throws(() => library.writeLocal(o.deps, NEW, "b2"), /Open the agent again/);

  // remove: the RPC, then the folder's files
  const r = fake({ files: ["v1.json.gz", "v2.json.gz"] });
  await library.remove(r.deps, NEW);
  assert.deepEqual(r.calls, [{ name: "library_remove", args: { entry: NEW } }]);
  assert.deepEqual(r.removed, [[`${CREW}/${NEW}/v1.json.gz`, `${CREW}/${NEW}/v2.json.gz`]]);

  // Update adds only new lessons (by text) and new playbooks (by name)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "library-check-"));
  initMemory(dir);
  learning.addLesson("b9", "Use metric units.");
  learning.savePlaybook("b9", { name: "Weekly report", when: "Fridays", steps: "Gather the numbers, then write it up." });
  const added = learning.mergeShared(
    "b9",
    [{ text: "use metric units. " }, { text: "Cite sources." }],
    [{ name: "Weekly report", when: "x", steps: "Something else entirely here." }],
  );
  assert.deepEqual(added, { lessons: 1, playbooks: 0 });
  const after = learning.load("b9");
  assert.equal(after.lessons.length, 2);
  assert.equal(after.lessons[1].source, "crew library");
  assert.ok(Math.abs(after.lessons[1].at - Date.now()) < 60_000); // not the package's time
  assert.equal(after.playbooks.length, 1);
  assert.equal(after.playbooks[0].steps, "Gather the numbers, then write it up.");

  // the package's times are ignored and long text is clipped like addLesson
  assert.deepEqual(learning.mergeShared("b8", [{ text: "Long   " + "x".repeat(400), at: 1e15 }], []), { lessons: 1, playbooks: 0 });
  const long = learning.load("b8").lessons[0];
  assert.equal(long.text, "Long " + "x".repeat(293)); // clipped to 300, then spaces collapsed, as addLesson does
  assert.ok(long.text.startsWith("Long x"));
  assert.ok(long.at < 1e15);

  // an agent at the cap: nothing of its own is pushed out, nothing is added
  const full = { lessons: [] as unknown[], playbooks: [] as unknown[] };
  for (let i = 0; i < 150; i++) full.lessons.push({ id: `l-${i}`, text: `Own lesson number ${i}.`, tags: [], at: 1, source: "mine", uses: 0 });
  for (let i = 0; i < 60; i++) full.playbooks.push({ id: `p-${i}`, name: `Own playbook ${i}`, when: "", steps: "Do the thing step by step.", at: 1, source: "mine", uses: 0 });
  fs.mkdirSync(path.join(dir, "memory", "b7"), { recursive: true });
  fs.writeFileSync(path.join(dir, "memory", "b7", "learned.json"), JSON.stringify(full));
  assert.deepEqual(
    learning.mergeShared("b7", [{ text: "A brand new lesson.", at: 1e15 }], [{ name: "Brand new", steps: "New steps for a new job.", at: 1e15 }]),
    { lessons: 0, playbooks: 0 },
  );
  const kept = learning.load("b7");
  assert.equal(kept.lessons.length, 150);
  assert.equal(kept.playbooks.length, 60);
  assert.ok(kept.lessons.every((x) => x.source === "mine") && kept.playbooks.every((x) => x.source === "mine"));

  // one slot left: exactly one added, nothing of its own removed
  fs.writeFileSync(path.join(dir, "memory", "b7", "learned.json"), JSON.stringify({ lessons: full.lessons.slice(1), playbooks: full.playbooks }));
  assert.deepEqual(learning.mergeShared("b7", [{ text: "First new lesson." }, { text: "Second new lesson." }], []), { lessons: 1, playbooks: 0 });
  const one = learning.load("b7");
  assert.equal(one.lessons.length, 150);
  assert.equal(one.lessons.filter((x) => x.source === "mine").length, 149);

  // lessons over the cap (older data) + one new playbook: the playbook is added, no lesson is dropped
  const over = { lessons: [] as unknown[], playbooks: [] as unknown[] };
  for (let i = 0; i < 170; i++) over.lessons.push({ id: `l-${i}`, text: `Own lesson number ${i}.`, tags: [], at: 1, source: "mine", uses: 0 });
  fs.mkdirSync(path.join(dir, "memory", "b6"), { recursive: true });
  fs.writeFileSync(path.join(dir, "memory", "b6", "learned.json"), JSON.stringify(over));
  assert.deepEqual(learning.mergeShared("b6", [{ text: "Not room for this one." }], [{ name: "Brand new", steps: "New steps for a new job." }]), { lessons: 0, playbooks: 1 });
  const overAfter = learning.load("b6");
  assert.equal(overAfter.lessons.length, 170);
  assert.equal(overAfter.playbooks.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });

  console.log("library checks: ok");
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
