/** Run: npx esbuild src/lib/mobileSnapshot.check.ts --bundle --platform=node --format=cjs --outfile=.tmp/check.cjs && node .tmp/check.cjs. Not part of the app bundle. */
import assert from "node:assert/strict";
import { buildSnapshot, newEvents, clip, scrub, scrubArgs, scrubSummary, emptyCursor, type SnapshotInput } from "./mobileSnapshot";
import type { Automation, Bot, Message, Notice, Task, Thread } from "../types";

const bot = (id: string, extra: Partial<Bot> = {}): Bot =>
  ({ id, name: id.toUpperCase(), from: "#111", to: "#222", subtitle: "", modelId: "SECRET-MODEL", thinking: "auto", role: "Helper", instructions: "SECRET-INSTRUCTIONS", skills: [], workplace: "auto", computerLabel: "", workingFolder: "C:\\Users\\x\\work", ...extra }) as Bot;
const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({ id, key: `K-${id}`, title: `Task ${id}`, description: "DESC-SECRET", ownerId: "a", status: "todo", blockedBy: [], createdAt: 1, updatedAt: 5, createdBy: "user", activity: [], ...extra }) as Task;
const msg = (id: string, body: Message["body"], extra: Partial<Message> = {}): Message => ({ id, author: "bot", body, at: 10, ...extra });
const thread = (id: string, botId: string, messages: Message[], extra: Partial<Thread> = {}): Thread => ({ id, botId, title: `Thread ${id}`, messages, at: 10, status: "active", ...extra }) as Thread;

const BIG = "x".repeat(2000);
const threads: Record<string, Thread> = {
  tt: thread("tt", "a", [msg("u1", { kind: "text", text: "hi" }, { author: "user" }), msg("r1", { kind: "text", text: "Result at C:\\Users\\x\\secret.txt ready" })], { at: 1 }),
  t1: thread("t1", "a", [
    msg("q1", { kind: "question", title: "Pick", prompt: BIG, options: [{ key: "y", label: "Yes" }] }),
    msg("q2", { kind: "question", title: "Done", prompt: "p", options: [] }),
    msg("q3", { kind: "question", title: "Dismissed", prompt: "p", options: [] }),
    msg("ap1", { kind: "approval", botId: "a", action: "run", summary: BIG, preview: "C:\\Users\\x\\secret.txt", status: "pending" }),
    msg("ap2", { kind: "approval", botId: "a", action: "run", summary: "dead", status: "pending" }),
    msg("ap3", { kind: "approval", botId: "a", action: "access", summary: "level", status: "pending", access: true }),
    msg("tx", { kind: "text", text: "PRIVATE TRANSCRIPT" }),
  ]),
};
const automation: Automation = { id: "au1", name: "Daily", botId: "a", prompt: "SECRET-PROMPT", schedule: { kind: "daily", time: "09:00" } as never, enabled: true, nextRun: 99, lastOutcome: { ok: true, summary: "fine" } };

const base = (): SnapshotInput => ({
  bots: [bot("a", { chief: true, crewAgent: { id: "c" } as never }), bot("b", { paused: true }), bot("h", { hidden: true })],
  threads,
  tasks: [task("r1", { status: "in_review", reviewStage: "you", reviewRounds: 2, threadId: "tt" }), task("r2", { status: "in_review", reviewStage: "agent" }), task("bl", { status: "blocked", blocker: "waiting" }), task("ip", { status: "in_progress", title: "Work item" })],
  automations: [automation],
  answers: { q2: "y" },
  dismissed: ["q3"],
  desktop: { name: "PC", version: "1.0.0" },
  isApprovalLive: (id) => id !== "ap2",
  busyBotIds: new Set(["a", "b"]),
  errorBotIds: new Set(),
});

const snap = buildSnapshot(base());
const agent = (id: string) => snap.agents.find((a) => a.id === id)!;
assert.equal(snap.agents.some((a) => a.id === "h"), false, "hidden excluded");
assert.equal(agent("b").state, "paused", "paused beats busy");
assert.equal(agent("a").state, "working");
assert.equal(agent("a").chief, true);
assert.equal(agent("a").crew, true);
assert.equal(agent("b").crew, false);
assert.equal(agent("a").activity, "Thread t1", "busy thread title");

const reviews = snap.needs.filter((n) => n.kind === "review");
assert.equal(reviews.length, 1, "only stage you");
assert.deepEqual(reviews[0].kind === "review" && reviews[0].expected, { status: "in_review", reviewStage: "you", reviewRounds: 2, updatedAt: 5 });
assert.equal(reviews[0].kind === "review" && reviews[0].result, "Result at [path] ready", "result from task thread last bot message");
assert.equal(JSON.stringify(snap).includes("DESC-SECRET"), false, "description never sent");
const approvals = snap.needs.filter((n) => n.kind === "approval");
assert.deepEqual(approvals.map((n) => n.kind === "approval" && n.messageId), ["ap1"], "dead and access approvals omitted");
assert.deepEqual(snap.needs.filter((n) => n.kind === "question").map((n) => n.kind === "question" && n.messageId), ["q1"], "answered/dismissed omitted");
assert.equal(snap.needs.filter((n) => n.kind === "blocked").length, 1);

const ap = approvals[0];
assert.ok(ap.kind === "approval" && ap.summary.length <= 300 && ap.summary.endsWith("…"));
const q = snap.needs.find((n) => n.kind === "question")!;
assert.ok(q.kind === "question" && q.prompt.length <= 300 && q.prompt.endsWith("…"));
assert.equal(clip("short", 10), "short");
assert.equal(clip(BIG, 120).length, 120);

const json = JSON.stringify(snap);
for (const leak of ["secret.txt", "C:\\\\Users", "SECRET-INSTRUCTIONS", "SECRET-MODEL", "SECRET-PROMPT", "PRIVATE TRANSCRIPT"]) assert.equal(json.includes(leak), false, leak);
const keys = new Set<string>();
const walk = (v: unknown): void => {
  if (Array.isArray(v)) return v.forEach(walk);
  if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      keys.add(k);
      walk(x);
    }
};
walk(snap);
for (const banned of ["instructions", "modelId", "workingFolder", "args", "preview"]) assert.equal(keys.has(banned), false, banned);
assert.equal(snap.automations[0].nextAt, 99);
assert.equal(snap.automations[0].lastOutcome, "ok");
assert.equal(snap.tasks.counts.in_review, 2);

// events
const notice: Notice = { id: "n1", at: 7, title: "Hi", body: "y".repeat(500), threadId: "t1", kind: "reply" };
const inA = { ...base(), notices: [notice], tasks: [task("T", { status: "in_progress" })] };

// R10: first call with an empty cursor seeds and emits nothing
const seedIn = {
  ...base(),
  notices: [1, 2, 3].map((i) => ({ ...notice, id: `old${i}` })),
  tasks: [task("S", { status: "in_review", reviewStage: "you" })],
};
const seeded = newEvents(emptyCursor(), seedIn);
assert.deepEqual(seeded.events, [], "seed emits nothing");
assert.equal(newEvents(seeded.next, seedIn).events.length, 0);
const added = newEvents(seeded.next, { ...seedIn, notices: [...seedIn.notices, notice] });
assert.equal(added.events.length, 1, "new notice after seed yields one event");

const first = newEvents(newEvents(emptyCursor(), { ...inA, notices: [] }).next, inA);
assert.equal(first.events.length, 1);
assert.equal(first.events[0].agent, "A");
assert.equal(first.events[0].ref, "thread:t1");
assert.ok(first.events[0].body.length <= 200);
const second = newEvents(first.next, inA);
assert.equal(second.events.length, 0, "notice once");

// I1: stage moves agent -> you with the status unchanged
const reviewAgent = { ...inA, tasks: [task("T", { status: "in_review", reviewStage: "agent" })] };
const s1 = newEvents(second.next, reviewAgent);
assert.equal(s1.events.length, 0, "in_review by agent does not notify");
const s2 = newEvents(s1.next, { ...inA, tasks: [task("T", { status: "in_review", reviewStage: "you" })] });
assert.equal(s2.events.length, 1);
assert.equal(s2.events[0].kind, "needs-you");
assert.equal(s2.events[0].ref, "task:T");
assert.equal(newEvents(s2.next, { ...inA, tasks: [task("T", { status: "in_review", reviewStage: "you" })] }).events.length, 0, "no repeat");
const s3 = newEvents(s2.next, { ...inA, tasks: [task("T", { status: "done" })] });
assert.equal(s3.events[0].kind, "task");
const s4 = newEvents(s3.next, { ...inA, tasks: [task("T", { status: "blocked", blocker: "stuck" })] });
assert.equal(s4.events[0].body, "Task T: stuck");

// I2: scrubbing
assert.equal(scrub("see C:\\Users\\x\\a.txt and C:/a/b, \\\\srv\\share\\f, /home/x/.ssh/id_rsa, ~/notes.md, /var/log/x"), "see [path] and [path], [path], [path], [path], [path]");
assert.equal(scrub("https://a.com/x/y and and/or 1/2"), "https://a.com/x/y and and/or 1/2");
const leakIn = {
  ...inA,
  notices: [
    { id: "e1", at: 1, title: "Failed", body: "ENOENT C:\\Users\\x\\secret.txt", threadId: "t1", kind: "error" as const },
    { id: "e2", at: 2, title: "Done", body: "wrote /home/x/.ssh/id_rsa ok", threadId: "t1", kind: "reply" as const },
  ],
};
const leak = newEvents(newEvents(emptyCursor(), { ...leakIn, notices: [] }).next, leakIn);
const ej = JSON.stringify(leak.events);
assert.equal(leak.events.length, 2);
assert.equal(ej.includes("secret.txt"), false);
assert.equal(ej.includes("id_rsa"), false);
assert.equal(leak.events[0].body, "", "error body empty");
assert.equal(leak.events[1].body, "wrote [path] ok");

const noThread = newEvents(newEvents(emptyCursor(), { ...inA, notices: [] }).next, { ...inA, notices: [{ ...notice, id: "n2", threadId: undefined }] });
assert.equal(noThread.events[0].ref, "agent:a");
assert.equal(noThread.events[0].agent, "A");

// final review: tool arguments never reach the phone
const A = (t: string) => scrubArgs(t);
assert.equal(A('browser_type "hunter2pass" into [3]'), "browser_type [text] into [3]");
assert.equal(A("computer_type 'hunter2pass' now"), "computer_type [text] now");
assert.equal(A("browser_navigate x.com/a/b?token=abc"), "browser_navigate x.com/a/b");
assert.equal(A("fetch_url https://x.com/a?token=abc#frag"), "fetch_url https://x.com/a");
assert.equal(A("write_file src/secret/keys.ts"), "write_file [path]");
assert.equal(A("read_file C:\\Users\\ANIL B\\Documents\\notes.txt"), "read_file [path]");
assert.equal(A("read_file /Users/ANIL B/Documents/notes.txt then"), "read_file [path] then");
assert.equal(A("Allow it? and/or 1/2 on https://a.com/x/y.html"), "Allow it? and/or 1/2 on https://a.com/x/y.html");
const sumIn: SnapshotInput = { ...base(), threads: { s: thread("s", "a", [msg("apx", { kind: "approval", botId: "a", action: "run", summary: 'browser_type "hunter2pass" into [3] at src/secret/keys.ts', status: "pending" })]) } };
const sumJson = JSON.stringify(buildSnapshot(sumIn).needs);
assert.equal(sumJson.includes("hunter2pass") || sumJson.includes("keys.ts"), false);
assert.ok(sumJson.includes("browser_type"), "tool name stays");
const nn = newEvents(newEvents(emptyCursor(), { ...inA, notices: [] }).next, { ...inA, notices: [{ id: "nx", at: 3, title: "Approve?", body: 'computer_type "hunter2pass" into [3]', kind: "needs-you" as const }] });
assert.equal(JSON.stringify(nn.events).includes("hunter2pass"), false, "needs-you notice body scrubbed");

// final review: questions and blocked tasks push as needs-you
const qIn = (msgs: Message[]): SnapshotInput & { notices: Notice[] } => ({ ...inA, threads: { q: thread("q", "a", msgs) }, notices: [] });
const q0 = newEvents(emptyCursor(), qIn([msg("qa", { kind: "question", title: "Pick one", prompt: "SECRET PROMPT", options: [] })]));
assert.equal(q0.events.length, 0, "fresh cursor seeds without emitting");
const q1 = newEvents(q0.next, qIn([msg("qa", { kind: "question", title: "Pick one", prompt: "SECRET PROMPT", options: [] }), msg("qb", { kind: "question", title: "Which db?", prompt: "SECRET PROMPT", options: [] })]));
assert.equal(q1.events.length, 1, "only the new question");
assert.equal(q1.events[0].kind, "needs-you");
assert.equal(q1.events[0].ref, "question:qb");
assert.equal(q1.events[0].agent, "A");
assert.equal(JSON.stringify(q1.events).includes("SECRET PROMPT"), false);
assert.equal(newEvents(q1.next, qIn([msg("qa", { kind: "question", title: "Pick one", prompt: "p", options: [] }), msg("qb", { kind: "question", title: "Which db?", prompt: "p", options: [] })])).events.length, 0, "no repeat");
const bl = newEvents(newEvents(emptyCursor(), { ...inA, tasks: [task("B", { status: "in_progress" })], notices: [] }).next, { ...inA, tasks: [task("B", { status: "blocked", blocker: "stuck" })], notices: [] });
assert.equal(bl.events[0].kind, "needs-you");
assert.equal(bl.events[0].ref, "task:B");

// residual review: raw-input tools show the tool name only
const S = scrubSummary;
assert.equal(S("cloud_bash mysql -phunter2 -e 'select 1'"), "cloud_bash");
assert.equal(S("cloud_bash export API_KEY=sk-live-abc123"), "cloud_bash");
assert.equal(S("memory_forget my pin is 4242"), "memory_forget");
assert.equal(S('browser_type "say \\"hi\\"\nline2 hunter2" into [3]'), "browser_type");
assert.equal(S("computer_type hunter2pass"), "computer_type");
assert.equal(S("query_workspace select * from t where pw='x'"), "query_workspace");
assert.equal(S("some_mcp_tool srv · do_it"), "some_mcp_tool");
assert.equal(S("fetch_url https://user:pass@host.com/a?token=1"), "fetch_url https://host.com/a");
assert.equal(S("read_file C:\\Users\\ANIL B\\Documents\\notes.txt"), "read_file [path]");
assert.equal(A("https://user:pass@host.com/x"), "https://host.com/x");
// residual review: plain scrub keeps prose around paths
assert.equal(scrub("Fix /usr/bin issue and update docs/readme"), "Fix [path] issue and update docs/readme");
assert.equal(scrub("Compare C:\\Users\\me\\a.txt with the new config/b.txt"), "Compare [path] with the new config/b.txt");
assert.equal(scrub("Open C:\\Users\\ANIL B\\Documents\\notes.txt now"), "Open [path] now");
assert.equal(scrub("Open /Users/ANIL B/Documents/notes.txt now"), "Open [path] now");

console.log("mobileSnapshot checks passed");
