/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { handleCommunity, POSTS_PER_HOUR, VOTES_PER_HOUR, type CommunityDeps, type ListQuery, type PublicPost } from "./logic.ts";

const ID = "3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f";
const TOKEN = "a1b2c3d4-e5f6-4789-abcd-0123456789ab";

function fakes(opts: { recentPosts?: number; recentVotes?: number; emailOk?: boolean | "throw"; voteMissing?: boolean } = {}) {
  const saved: unknown[] = [];
  const votes: Array<[string, string, string | null, boolean]> = [];
  const emailed: string[] = [];
  const queries: ListQuery[] = [];
  const deps: CommunityDeps = {
    hash: async (t) => `h(${t})`,
    list: async (q) => { queries.push(q); return { posts: [], total: 0 }; },
    counts: async () => [{ kind: "bug", status: "open", n: 3 }, { kind: "idea", status: "shipped", n: 2 }, { kind: "x", status: "open", n: 9 }],
    recentPosts: async () => opts.recentPosts ?? 0,
    recentVotes: async () => opts.recentVotes ?? 0,
    save: async (p) => {
      saved.push(p);
      const post: PublicPost = { id: ID, created_at: "2026-12-15T09:00:00Z", kind: p.kind, title: p.title, body: p.body, platform: p.platform, app_version: p.app_version, author: p.author, status: "open", reply: null, votes: 0, voted: false };
      return post;
    },
    vote: async (id, voter, ip, up) => { votes.push([id, voter, ip, up]); return opts.voteMissing ? null : { votes: up ? 1 : 0, voted: up }; },
    markEmailed: async (id) => { emailed.push(id); },
    email: async () => { if (opts.emailOk === "throw") throw new Error("down"); return opts.emailOk ?? true; },
    now: () => new Date("2026-12-15T09:00:00Z"),
  };
  return { deps, saved, votes, emailed, queries };
}

const bug = { action: "create", kind: "bug", title: "  Crash   on start  ", body: "It closes right after the splash screen.", platform: "windows", version: "v0.27.0", voter: TOKEN, company: "" };

(async () => {
  // list: defaults, clamping, counts shaping, voter hashing
  let f = fakes();
  let out = await handleCommunity({ action: "list", kind: "nope", status: "planned", sort: "new", q: " a ", page: 999, voter: TOKEN }, null, f.deps);
  assert.equal(out.status, 200);
  assert.deepEqual(f.queries[0], { kind: null, status: "planned", sort: "new", q: null, limit: 20, offset: 50 * 20, voter: `h(voter:${TOKEN})` });
  const counts = (out.body as { counts: Record<string, Record<string, number>> }).counts;
  assert.equal(counts.bug.open, 3);
  assert.equal(counts.idea.shipped, 2);
  assert.equal(counts.idea.open, 0);

  f = fakes();
  await handleCommunity({ action: "list", q: "crash", voter: "short" }, null, f.deps);
  assert.equal(f.queries[0].q, "crash");
  assert.equal(f.queries[0].sort, "top");
  assert.equal(f.queries[0].voter, null, "bad token is ignored, not an error");

  // create: trims, normalises version, self-vote, email
  f = fakes();
  out = await handleCommunity(bug, "ip", f.deps);
  assert.equal(out.status, 200);
  assert.deepEqual(f.saved[0], { kind: "bug", title: "Crash on start", body: "It closes right after the splash screen.", platform: "windows", app_version: "0.27.0", author: null, email: null, ipHash: "ip" });
  assert.deepEqual(f.votes[0], [ID, `h(voter:${TOKEN})`, "ip", true]);
  assert.equal((out.body as { post: PublicPost }).post.votes, 1);
  assert.equal((out.body as { post: PublicPost }).post.voted, true);
  assert.deepEqual(f.emailed, [ID]);

  // ideas drop bug-only fields
  f = fakes();
  await handleCommunity({ ...bug, kind: "idea" }, "ip", f.deps);
  assert.equal((f.saved[0] as { platform: unknown }).platform, null);
  assert.equal((f.saved[0] as { app_version: unknown }).app_version, null);

  // trap field: looks fine, stores nothing
  f = fakes();
  out = await handleCommunity({ ...bug, company: "spam inc" }, "ip", f.deps);
  assert.equal(out.status, 200);
  assert.equal(f.saved.length, 0);

  // validation
  for (const [patch, field] of [
    [{ kind: "rant" }, "kind"],
    [{ title: "   " }, "title"],
    [{ title: "x".repeat(121) }, "title"],
    [{ body: "short" }, "body"],
    [{ platform: "amiga" }, "platform"],
    [{ version: "0.27 beta!" }, "version"],
    [{ author: "y".repeat(41) }, "author"],
    [{ email: "not-an-email" }, "email"],
  ] as const) {
    f = fakes();
    out = await handleCommunity({ ...bug, ...patch }, "ip", f.deps);
    assert.equal(out.status, 400, JSON.stringify(patch));
    assert.equal((out.body as { field?: string }).field, field);
    assert.equal(f.saved.length, 0);
  }

  // flood limits
  f = fakes({ recentPosts: POSTS_PER_HOUR });
  out = await handleCommunity(bug, "ip", f.deps);
  assert.equal(out.status, 429);
  assert.equal(f.saved.length, 0);

  // email failure keeps the post
  f = fakes({ emailOk: "throw" });
  out = await handleCommunity(bug, "ip", f.deps);
  assert.equal(out.status, 200);
  assert.deepEqual(f.emailed, []);

  // vote
  f = fakes();
  out = await handleCommunity({ action: "vote", id: ID, up: true, voter: TOKEN }, "ip", f.deps);
  assert.deepEqual(out, { status: 200, body: { votes: 1, voted: true } });
  out = await handleCommunity({ action: "vote", id: ID, up: false, voter: TOKEN }, "ip", f.deps);
  assert.deepEqual(out, { status: 200, body: { votes: 0, voted: false } });
  out = await handleCommunity({ action: "vote", id: "not-a-uuid", voter: TOKEN }, "ip", f.deps);
  assert.equal(out.status, 404);
  out = await handleCommunity({ action: "vote", id: ID }, "ip", f.deps);
  assert.equal(out.status, 400, "no voter token");

  f = fakes({ recentVotes: VOTES_PER_HOUR });
  out = await handleCommunity({ action: "vote", id: ID, up: true, voter: TOKEN }, "ip", f.deps);
  assert.equal(out.status, 429);
  out = await handleCommunity({ action: "vote", id: ID, up: false, voter: TOKEN }, "ip", f.deps);
  assert.equal(out.status, 200, "taking a vote back is never limited");

  f = fakes({ voteMissing: true });
  out = await handleCommunity({ action: "vote", id: ID, up: true, voter: TOKEN }, "ip", f.deps);
  assert.equal(out.status, 404);

  out = await handleCommunity({ action: "delete" }, "ip", fakes().deps);
  assert.equal(out.status, 400);

  console.log("community logic checks passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
