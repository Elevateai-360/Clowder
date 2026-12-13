/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as crewAgents from "./crewAgents";
import * as learning from "./learning";
import { initMemory } from "./memory";

const CREW = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const AG1 = "a1111111-1111-1111-1111-111111111111";
const AG2 = "a2222222-2222-2222-2222-222222222222";
const ROW = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

type Err = { message: string; code?: string } | null;
interface Server {
  plan?: unknown;
  /** crew_learned_add replies in order; default mints ROW(n) */
  adds?: { data?: unknown; error?: Err }[];
  deleteError?: Err;
  editError?: Err;
  changes?: { version: number; agents: unknown[]; learned: unknown[] };
  changesError?: Err;
  /** runs inside the crew_learned_delete call, like a change made while it is in flight */
  onDelete?: () => void;
}

function fake(s: Server = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let minted = 0;
  const adds = [...(s.adds ?? [])];
  const client = {
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      const ok = (data: unknown) => ({ data, error: null });
      switch (name) {
        case "my_plan":
          return ok(s.plan ?? { plan: "crew", crew: { id: CREW } });
        case "crew_learned_add": {
          const r = adds.shift();
          if (r) return { data: r.data ?? null, error: r.error ?? null };
          return ok({ id: ROW(++minted), version: minted });
        }
        case "crew_learned_delete":
          s.onDelete?.();
          return { data: null, error: s.deleteError ?? null };
        case "crew_learned_edit":
          return { data: null, error: s.editError ?? null };
        case "crew_changes":
          return s.changesError ? { data: null, error: s.changesError } : ok(s.changes ?? { version: 5, agents: [], learned: [] });
        case "crew_agent_create":
          return ok({ id: AG1, version: 1 });
        case "crew_agent_edit":
          return ok({ version: 7, skipped: ["name"] });
        case "crew_agent_stop":
          return ok({ version: 8 });
      }
      return ok(null);
    },
  };
  return { calls, client };
}

function setup(user = "u1") {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "crew-agents-"));
  initMemory(userData);
  const f = fake();
  const mk = (s: ReturnType<typeof fake> = f, who: string | null = user) => ({
    client: () => (who ? (s.client as never) : null),
    me: () => (who ? { id: who, email: `${who}@x.com`, name: who } : null),
    userData,
  });
  return { userData, f, mk };
}

const names = <T extends { name: string }>(calls: T[], n: string) => calls.filter((c) => c.name === n);
const lessonsOf = (bot: string) => learning.load(bot).lessons;
const row = (n: number, agent: string, kind: string, body: unknown, extra: Record<string, unknown> = {}) => ({ id: ROW(n), crew_agent_id: agent, kind, body, deleted_at: null, added_by_name: "Sam", version: n, ...extra });

async function main() {
  // signed out: nothing happens
  {
    const { f, mk } = setup();
    assert.deepEqual(await crewAgents.poll(mk(f, null), { b1: AG1 }), { state: "signedOut" });
    assert.equal(f.calls.length, 0);
  }

  // no crew: "none"; a crew under two seats: "paused" -- decided from my_plan, nothing read
  {
    const { f, mk, userData } = setup();
    const free = fake({ plan: { plan: "free", crew: null } });
    assert.deepEqual(await crewAgents.poll(mk(free), { b1: AG1 }), { state: "none" });
    assert.equal(names(free.calls, "crew_changes").length, 0);
    assert.ok(!JSON.parse(fs.readFileSync(path.join(userData, "crew-sync.json"), "utf8")).since.u1);
    const small = fake({ plan: { plan: "free", crew: { id: CREW, seats: 1 } } });
    assert.deepEqual(await crewAgents.poll(mk(small), { b1: AG1 }), { state: "paused" });
    assert.equal(names(small.calls, "crew_changes").length, 0);
    assert.equal(names(small.calls, "crew_learned_add").length, 0);
    void f;
  }

  // create / edit / stop pass the right arguments
  {
    const { f, mk, userData } = setup();
    assert.deepEqual(await crewAgents.create(mk(f), { name: "Ann" }), { id: AG1, version: 1 });
    assert.deepEqual(f.calls[0], { name: "crew_agent_create", args: { setup: { name: "Ann" } } });
    assert.deepEqual(await crewAgents.edit(mk(f), AG1, { name: "B" }, { name: 3 }), { version: 7, skipped: ["name"] });
    assert.deepEqual(f.calls[1].args, { id: AG1, patch: { name: "B" }, base: { name: 3 } });
    await assert.rejects(() => crewAgents.edit(mk(f), "nope", {}, {}), /Unknown crew agent/);
    await assert.rejects(() => crewAgents.create(mk(f, null), { name: "x" }), /Sign in/);
    fs.writeFileSync(path.join(userData, "crew-sync.json"), JSON.stringify({ links: { b1: AG1, b2: AG2 }, since: {} }));
    await crewAgents.stop(mk(f), AG1);
    assert.deepEqual(learning.crewLinks(), { b2: AG2 });
  }

  // push: two unsynced lessons are sent once and stamped; the second poll sends none
  {
    const { f, mk } = setup();
    learning.addLesson("b1", "Always cite the source of every number", ["facts"], "review");
    learning.addLesson("b1", "Keep summaries under five sentences long", [], "review");
    learning.addLesson("b2", "Never touch another agent's lessons file", [], "review");
    const res = await crewAgents.poll(mk(f), { b1: AG1 });
    assert.deepEqual(res, { state: "ok", version: 5, agents: [] });
    const adds = names(f.calls, "crew_learned_add");
    assert.equal(adds.length, 2);
    assert.equal(adds[0].args.crew_agent_id, AG1);
    assert.equal(adds[0].args.kind, "lesson");
    assert.ok(!("uses" in (adds[0].args.body as object)));
    // the local source (a thread title, say) never leaves this computer
    assert.ok(adds.every((c) => (c.args.body as { source?: unknown }).source === "crew"));
    assert.equal(lessonsOf("b1")[0].source, "review");
    assert.ok(lessonsOf("b1").every((l) => l.crewId));
    assert.deepEqual(lessonsOf("b1").map((l) => l.crewId), [ROW(1), ROW(2)]);
    assert.equal(lessonsOf("b2")[0].crewId, undefined);
    await crewAgents.poll(mk(f), { b1: AG1 });
    assert.equal(names(f.calls, "crew_learned_add").length, 2);
    assert.ok(learning.isCrewBot("b1") && !learning.isCrewBot("b2"));
  }

  // an rpc error leaves the lesson unsynced; the next poll sends it
  {
    const { mk } = setup();
    const f = fake({ adds: [{ error: { message: "nope", code: "54000" } }] });
    learning.addLesson("b1", "Check units before reporting any totals", [], "review");
    await crewAgents.poll(mk(f), { b1: AG1 });
    assert.equal(lessonsOf("b1")[0].crewId, undefined);
    await crewAgents.poll(mk(f), { b1: AG1 });
    assert.ok(lessonsOf("b1")[0].crewId);
    // offline: stop pushing, still unsynced
    const off = fake({ adds: [{ error: { message: "fetch failed" } }] });
    learning.addLesson("b1", "Ask before deleting anything at all", [], "review");
    await assert.rejects(() => crewAgents.poll(mk({ ...off, client: { rpc: async (n: string) => (n === "my_plan" ? { data: { plan: "crew", crew: { id: CREW } }, error: null } : { data: null, error: { message: "fetch failed" } }) } } as never), { b1: AG1 }), /Couldn't reach/);
    assert.equal(lessonsOf("b1").filter((l) => !l.crewId).length, 1);
  }

  // pull: a lesson lands on the right bot without touching its others; tombstones remove; playbooks update in place
  {
    const { f, mk } = setup();
    learning.addLesson("b1", "Local lesson that already existed here", [], "review");
    learning.addLesson("b2", "Other agent lesson stays exactly as is", [], "review");
    const own = lessonsOf("b1")[0];
    learning.savePlaybook("b1", { name: "Weekly recap", when: "on Fridays", steps: "1. Gather the numbers\n2. Write the recap" }, "review");
    await crewAgents.poll(mk(f), { b1: AG1, b2: AG2 });
    const pb = learning.load("b1").playbooks[0];
    assert.ok(pb.crewId);
    const server = fake({
      changes: {
        version: 20,
        agents: [{ id: AG1, setup: {}, field_edits: {}, version: 9, deleted_at: null, created_by: "u9", crew_id: CREW }],
        learned: [
          row(11, AG1, "lesson", { text: "Prefer the metric system in reports", tags: ["units"], at: 5, source: "chat · Secret plans" }),
          row(12, AG2, "lesson", { text: "Second agent gets this one only", tags: [] }),
          row(13, AG1, "playbook", { name: "Weekly recap", when: "every Friday", steps: "1. Gather\n2. Write\n3. Send it round" }, { id: pb.crewId }),
        ],
      },
    });
    const res = await crewAgents.poll(mk(server), { b1: AG1, b2: AG2 });
    assert.equal(res.state, "ok");
    if (res.state !== "ok") return;
    assert.equal(res.version, 20);
    assert.equal(res.agents[0].id, AG1);
    assert.equal(res.agents[0].deleted_at, null);
    assert.ok(!("crew_id" in (res.agents[0] as object)));
    const l1 = lessonsOf("b1");
    assert.deepEqual(l1.map((l) => l.text), ["Local lesson that already existed here", "Prefer the metric system in reports"]);
    assert.equal(l1[0].id, own.id);
    assert.equal(l1[1].crewId, ROW(11));
    assert.equal(l1[1].source, "crew · Sam", "a pulled lesson names the crewmate, never their source");
    assert.deepEqual(lessonsOf("b2").map((l) => l.text), ["Other agent lesson stays exactly as is", "Second agent gets this one only"]);
    const pbs = learning.load("b1").playbooks;
    assert.equal(pbs.length, 1);
    assert.equal(pbs[0].id, pb.id);
    assert.equal(pbs[0].steps, "1. Gather\n2. Write\n3. Send it round");
    assert.equal(pbs[0].when, "every Friday");

    // tombstone removes the matching lesson only; a stopped agent's rows are not applied
    const gone = fake({
      changes: {
        version: 30,
        agents: [{ id: AG2, setup: {}, field_edits: {}, version: 25, deleted_at: "2026-12-12", created_by: "u9" }],
        learned: [row(31, AG1, "lesson", { text: "x" }, { id: ROW(11), deleted_at: "2026-12-12" }), row(32, AG2, "lesson", { text: "Never lands because agent stopped" })],
      },
    });
    await crewAgents.poll(mk(gone), { b1: AG1, b2: AG2 });
    assert.deepEqual(lessonsOf("b1").map((l) => l.text), ["Local lesson that already existed here"]);
    assert.ok(!lessonsOf("b2").some((l) => /Never lands/.test(l.text)));
  }

  // a local delete of a synced lesson (and a playbook edit) is sent next poll and cleared
  {
    const { f, mk, userData } = setup();
    learning.addLesson("b1", "Delete me after it has been shared", [], "review");
    learning.savePlaybook("b1", { name: "Deploy steps", when: "when shipping", steps: "1. Build it\n2. Ship it out" }, "review");
    await crewAgents.poll(mk(f), { b1: AG1 });
    const [lesson] = lessonsOf("b1");
    const [book] = learning.load("b1").playbooks;
    learning.remove("b1", "lesson", lesson.id);
    learning.editPlaybook("b1", book.id, { steps: "1. Build it\n2. Test it\n3. Ship it" });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, "crew-pending.json"), "utf8")).deletes, [lesson.crewId]);
    // a feed that still shows the row must not bring it back
    const server = fake({ changes: { version: 6, agents: [], learned: [row(40, AG1, "lesson", { text: "Delete me after it has been shared" }, { id: lesson.crewId })] } });
    await crewAgents.poll(mk(server), { b1: AG1 });
    assert.deepEqual(names(server.calls, "crew_learned_delete").map((c) => c.args), [{ id: lesson.crewId }]);
    assert.deepEqual(names(server.calls, "crew_learned_edit").map((c) => c.args.id), [book.crewId]);
    assert.equal((names(server.calls, "crew_learned_edit")[0].args.body as { steps: string }).steps, "1. Build it\n2. Test it\n3. Ship it");
    assert.equal(lessonsOf("b1").length, 0);
    assert.ok(!fs.existsSync(path.join(userData, "crew-pending.json")));
    // a failing send stays queued
    learning.addLesson("b1", "Another lesson that will be removed", [], "review");
    await crewAgents.poll(mk(f), { b1: AG1 });
    learning.remove("b1", "lesson", lessonsOf("b1")[0].id);
    const bad = fake({ deleteError: { message: "offline-ish", code: "08006" } });
    await crewAgents.poll(mk(bad), { b1: AG1 });
    assert.equal(learning.crewPending().deletes.length, 1);
    // an agent that is gone for good clears it
    const goneAgent = fake({ deleteError: { message: "This crew agent isn't shared any more.", code: "P0002" } });
    await crewAgents.poll(mk(goneAgent), { b1: AG1 });
    assert.equal(learning.crewPending().deletes.length, 0);
  }

  // since is saved per user and reused; a new link reads from the start; no access never resets it
  {
    const { f, mk, userData } = setup();
    const a = fake({ changes: { version: 12, agents: [], learned: [] } });
    await crewAgents.poll(mk(a, "u1"), { b1: AG1 });
    assert.equal(names(a.calls, "crew_changes")[0].args.since, 0);
    const b = fake({ changes: { version: 15, agents: [], learned: [] } });
    await crewAgents.poll(mk(b, "u1"), { b1: AG1 });
    assert.equal(names(b.calls, "crew_changes")[0].args.since, 12);
    const other = fake();
    await crewAgents.poll(mk(other, "u2"), { b1: AG1 });
    assert.equal(names(other.calls, "crew_changes")[0].args.since, 0);
    const c = fake();
    await crewAgents.poll(mk(c, "u1"), { b1: AG1 });
    assert.equal(names(c.calls, "crew_changes")[0].args.since, 15);
    const d = fake();
    await crewAgents.poll(mk(d, "u1"), { b1: AG1, b2: AG2 });
    assert.equal(names(d.calls, "crew_changes")[0].args.since, 0);
    // a crew under two seats is paused: the cursor stays
    const lapsed = fake({ plan: { plan: "free", crew: { id: CREW, seats: 1 } } });
    assert.deepEqual(await crewAgents.poll(mk(lapsed, "u1"), { b1: AG1, b2: AG2 }), { state: "paused" });
    const st = JSON.parse(fs.readFileSync(path.join(userData, "crew-sync.json"), "utf8"));
    assert.equal(st.since.u1.v, 5);
    assert.equal(st.since.u2.v, 5);
    const e = fake();
    await crewAgents.poll(mk(e, "u1"), { b1: AG1, b2: AG2 });
    assert.equal(names(e.calls, "crew_changes")[0].args.since, 5);
    // no crew (left): the cursor is reset, so rejoining reads every agent again
    const left = fake({ plan: { plan: "free", crew: null } });
    assert.deepEqual(await crewAgents.poll(mk(left, "u1"), {}), { state: "none" });
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, "crew-sync.json"), "utf8")).since.u1, undefined);
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, "crew-sync.json"), "utf8")).since.u2.v, 5);
    const back = fake({ changes: { version: 40, agents: [], learned: [] } });
    await crewAgents.poll(mk(back, "u1"), {});
    assert.equal(names(back.calls, "crew_changes")[0].args.since, 0);
    // links going from some to none read from the start once
    await crewAgents.poll(mk(fake({ changes: { version: 41, agents: [], learned: [] } }), "u2"), { b1: AG1 });
    const g0 = fake({ changes: { version: 42, agents: [], learned: [] } });
    await crewAgents.poll(mk(g0, "u2"), { b1: AG1 });
    assert.equal(names(g0.calls, "crew_changes")[0].args.since, 41);
    const g = fake({ changes: { version: 43, agents: [], learned: [] } });
    await crewAgents.poll(mk(g, "u2"), {});
    assert.equal(names(g.calls, "crew_changes")[0].args.since, 0);
    const h = fake({ changes: { version: 44, agents: [], learned: [] } });
    await crewAgents.poll(mk(h, "u2"), {});
    assert.equal(names(h.calls, "crew_changes")[0].args.since, 43);
    // resync: reads from the start once, then the cursor carries on
    const r = fake({ changes: { version: 45, agents: [], learned: [] } });
    await crewAgents.poll(mk(r, "u2"), {}, { resync: true });
    assert.equal(names(r.calls, "crew_changes")[0].args.since, 0);
    const r2 = fake();
    await crewAgents.poll(mk(r2, "u2"), {});
    assert.equal(names(r2.calls, "crew_changes")[0].args.since, 45);
    void f;
  }

  // caps: a crew bot never trims and refuses at the caps; a plain bot still trims
  {
    const { f, mk, userData } = setup();
    await crewAgents.poll(mk(f), { crew1: AG1 });
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `l${i}`, text: `lesson number ${i} about nothing`, tags: [], at: i, source: "t", uses: 0 }));
    const dir = path.join(userData, "memory", "crew1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "learned.json"), JSON.stringify({ lessons: many(150), playbooks: [] }));
    assert.equal(learning.addLesson("crew1", "Brand new lesson that needs room", [], "x"), "This crew agent's lessons are full; remove one first.");
    assert.equal(lessonsOf("crew1").length, 150);
    // seen again still counts as confirmed
    assert.match(learning.addLesson("crew1", "lesson number 3 about nothing", [], "x"), /Already learned/);
    // over the cap from older data: nothing is trimmed
    fs.writeFileSync(path.join(dir, "learned.json"), JSON.stringify({ lessons: many(155), playbooks: [] }));
    learning.addLesson("crew1", "lesson number 4 about nothing", [], "x");
    assert.equal(lessonsOf("crew1").length, 155);
    const books = Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `Playbook ${i} of many`, when: "", steps: "1. step one\n2. step two", at: i, source: "t", uses: 0 }));
    fs.writeFileSync(path.join(dir, "learned.json"), JSON.stringify({ lessons: [], playbooks: books }));
    assert.equal(learning.savePlaybook("crew1", { name: "Totally different thing", when: "", steps: "1. step one\n2. step two" }), "This crew agent's playbooks are full; remove one first.");
    assert.equal(learning.load("crew1").playbooks.length, 60);
    assert.match(learning.savePlaybook("crew1", { name: "Playbook 3 of many", when: "x", steps: "1. new one\n2. new two" }), /Updated/);

    const plain = path.join(userData, "memory", "plain");
    fs.mkdirSync(plain, { recursive: true });
    fs.writeFileSync(path.join(plain, "learned.json"), JSON.stringify({ lessons: many(150), playbooks: [] }));
    assert.equal(learning.addLesson("plain", "Brand new lesson that needs room", [], "x"), "Lesson saved.");
    assert.equal(lessonsOf("plain").length, 150);
  }

  // a delete queued while a send is in flight is kept; overlapping polls join
  {
    const { f, mk } = setup();
    learning.addLesson("b1", "First lesson to be removed here", [], "review");
    learning.addLesson("b1", "Second lesson removed mid-send", [], "review");
    await crewAgents.poll(mk(f), { b1: AG1 });
    const [one, two] = lessonsOf("b1");
    learning.remove("b1", "lesson", one.id);
    const racing = fake({ onDelete: () => void learning.remove("b1", "lesson", two.id) });
    await crewAgents.poll(mk(racing), { b1: AG1 });
    assert.deepEqual(learning.crewPending().deletes, [two.crewId]);
    const next = fake();
    await crewAgents.poll(mk(next), { b1: AG1 });
    assert.deepEqual(names(next.calls, "crew_learned_delete").map((c) => c.args.id), [two.crewId]);
    assert.equal(learning.crewPending().deletes.length, 0);

    const g = fake();
    const [x, y] = await Promise.all([crewAgents.poll(mk(g), { b1: AG1 }), crewAgents.poll(mk(g), { b1: AG1 })]);
    assert.deepEqual(x, y);
    assert.equal(names(g.calls, "my_plan").length, 1);
    // a poll with other links while one is in flight runs again after it, so the new link isn't dropped
    const k = fake();
    await Promise.all([crewAgents.poll(mk(k), { b1: AG1 }), crewAgents.poll(mk(k), { b1: AG1, b2: AG2 }), crewAgents.poll(mk(k), { b1: AG1, b2: AG2 })]);
    assert.equal(names(k.calls, "my_plan").length, 2);
    assert.deepEqual(learning.crewLinks(), { b1: AG1, b2: AG2 });
  }

  // unsharing from the team never touches the crew's row; unlinked bots queue nothing
  {
    const { f, mk } = setup();
    learning.addLesson("b1", "Shared with the team and the crew", [], "review");
    await crewAgents.poll(mk(f), { b1: AG1 });
    const [l] = lessonsOf("b1");
    learning.share("b1", "lesson", l.id, true);
    assert.equal(learning.load(learning.TEAM).lessons[0].crewId, undefined);
    learning.remove(learning.TEAM, "lesson", l.id);
    assert.equal(learning.crewPending().deletes.length, 0);
    assert.equal(lessonsOf("b1").length, 1);
    await crewAgents.poll(mk(f), {}); // b1 no longer linked
    learning.remove("b1", "lesson", l.id);
    assert.equal(learning.crewPending().deletes.length, 0);
  }

  // the same lesson learned on two computers ends as one crew row and one lesson on each
  {
    const a = setup("u1");
    const b = setup("u2");
    const text = "Always cite sources for claims";
    const server = { learned: [] as unknown[] };
    // computer A pushes first and the server mints ROW(1)
    initMemory(a.userData);
    learning.addLesson("b1", text, [], "review");
    await crewAgents.poll(a.mk(a.f), { b1: AG1 });
    assert.equal(lessonsOf("b1")[0].crewId, ROW(1));
    server.learned.push(row(1, AG1, "lesson", { text }, { id: ROW(1) }));
    // computer B learned it too (other case and spacing); its add reply was lost, so it is unsynced
    initMemory(b.userData);
    learning.addLesson("b1", "  always   CITE sources for  claims ", [], "review");
    const lost = fake({ adds: [{ error: { message: "timeout", code: "57014" } }], changes: { version: 1, agents: [], learned: server.learned } });
    await crewAgents.poll(b.mk(lost), { b1: AG1 });
    assert.equal(lessonsOf("b1").length, 1);
    assert.equal(lessonsOf("b1")[0].crewId, ROW(1)); // the pull matched the twin by text
    // and when the add does reach the server, it answers with the existing id
    const c = setup("u3");
    initMemory(c.userData);
    learning.addLesson("b1", "ALWAYS cite sources for claims", [], "review");
    const dup = fake({ adds: [{ data: { id: ROW(1), version: 1 } }], changes: { version: 1, agents: [], learned: server.learned } });
    await crewAgents.poll(c.mk(dup), { b1: AG1 });
    assert.deepEqual(lessonsOf("b1").map((l) => l.crewId), [ROW(1)]);
    // computer A pulls the feed too: still one
    initMemory(a.userData);
    const again = fake({ changes: { version: 1, agents: [], learned: server.learned } });
    await crewAgents.poll(a.mk(again), { b1: AG1 });
    assert.deepEqual(lessonsOf("b1").map((l) => l.crewId), [ROW(1)]);
  }

  console.log("crewAgents.check: ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
