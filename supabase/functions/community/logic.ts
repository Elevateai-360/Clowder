// The website's /community/ board: list, post and vote. Pure: every effect goes through
// CommunityDeps so the checks run under Node with fakes (logic.check.ts).
//
// One POST endpoint, `action` picks the operation:
//   { action: "list", kind?, status?, sort?, q?, page?, voter? }
//   { action: "create", kind, title, body, platform?, version?, author?, email?, voter?, company }
//   { action: "vote", id, up, voter }
// `voter` is a random token the browser keeps; only its hash is stored.

export type Kind = "bug" | "idea";
export type Status = "open" | "planned" | "in_progress" | "shipped" | "closed";
export type Platform = "windows" | "macos" | "linux";

export const KINDS: Kind[] = ["bug", "idea"];
export const STATUSES: Status[] = ["open", "planned", "in_progress", "shipped", "closed"];
export const PLATFORMS: Platform[] = ["windows", "macos", "linux"];
export const PAGE_SIZE = 20;
export const POSTS_PER_HOUR = 5;
export const VOTES_PER_HOUR = 60;

/** What the board shows. Never carries email or ip_hash. */
export type PublicPost = {
  id: string;
  created_at: string;
  kind: Kind;
  title: string;
  body: string;
  platform: Platform | null;
  app_version: string | null;
  author: string | null;
  status: Status;
  reply: string | null;
  votes: number;
  voted: boolean;
};

export type ListQuery = { kind: Kind | null; status: Status | null; sort: "top" | "new"; q: string | null; limit: number; offset: number; voter: string | null };
export type NewPost = { kind: Kind; title: string; body: string; platform: Platform | null; app_version: string | null; author: string | null; email: string | null };
export type Counts = Record<Kind, Record<Status, number>>;

export type CommunityDeps = {
  hash(text: string): Promise<string>;
  list(q: ListQuery): Promise<{ posts: PublicPost[]; total: number }>;
  counts(): Promise<Array<{ kind: string; status: string; n: number }>>;
  recentPosts(ipHash: string, sinceIso: string): Promise<number>;
  recentVotes(ipHash: string, sinceIso: string): Promise<number>;
  save(p: NewPost & { ipHash: string | null }): Promise<PublicPost>;
  vote(postId: string, voter: string, ipHash: string | null, up: boolean): Promise<{ votes: number; voted: boolean } | null>;
  markEmailed(id: string): Promise<void>;
  email: ((p: NewPost & { id: string }) => Promise<boolean>) | null;
  now(): Date;
};

type Field = "kind" | "title" | "body" | "platform" | "version" | "author" | "email";
export type Outcome =
  | { status: 200; body: Record<string, unknown> }
  | { status: 400; body: { error: string; field?: Field } }
  | { status: 404; body: { error: string } }
  | { status: 429; body: { error: string } };

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9-]{16,64}$/;
const VERSION_RE = /^[0-9A-Za-z.+-]{1,20}$/;

const obj = (raw: unknown) => (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
const oneOf = <T extends string>(list: readonly T[], v: string): T | null => (list.includes(v as T) ? (v as T) : null);
// Collapse runs of whitespace in single-line fields so "   " titles can't slip through.
const line = (s: string) => s.replace(/\s+/g, " ");

const bad = (field: Field, error: string): Outcome => ({ status: 400, body: { error, field } });

export function emptyCounts(): Counts {
  const row = () => Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  return { bug: row(), idea: row() };
}

function shapeCounts(rows: Array<{ kind: string; status: string; n: number }>): Counts {
  const out = emptyCounts();
  for (const r of rows) {
    const k = oneOf(KINDS, r.kind);
    const s = oneOf(STATUSES, r.status);
    if (k && s) out[k][s] = Number(r.n) || 0;
  }
  return out;
}

async function voterHash(o: Record<string, unknown>, deps: CommunityDeps): Promise<string | null> {
  const token = str(o, "voter");
  return TOKEN_RE.test(token) ? await deps.hash(`voter:${token}`) : null;
}

const hourAgo = (deps: CommunityDeps) => new Date(deps.now().getTime() - 60 * 60 * 1000).toISOString();

async function list(o: Record<string, unknown>, deps: CommunityDeps): Promise<Outcome> {
  const page = Number.isInteger(o.page) ? Math.min(Math.max(o.page as number, 0), 50) : 0;
  const q = line(str(o, "q")).slice(0, 80);
  const query: ListQuery = {
    kind: oneOf(KINDS, str(o, "kind")),
    status: oneOf(STATUSES, str(o, "status")),
    sort: str(o, "sort") === "new" ? "new" : "top",
    q: q.length >= 2 ? q : null,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
    voter: await voterHash(o, deps),
  };
  const [{ posts, total }, rows] = await Promise.all([deps.list(query), deps.counts()]);
  return { status: 200, body: { posts, total, page, pageSize: PAGE_SIZE, counts: shapeCounts(rows) } };
}

export function readPost(o: Record<string, unknown>): { ok: NewPost } | { err: Outcome } {
  const kind = oneOf(KINDS, str(o, "kind"));
  if (!kind) return { err: bad("kind", "Pick a bug or an idea.") };
  const title = line(str(o, "title"));
  if (title.length < 4) return { err: bad("title", "Give it a title of a few words.") };
  if (title.length > 120) return { err: bad("title", "Keep the title under 120 characters.") };
  const body = str(o, "body");
  if (body.length < 10) return { err: bad("body", kind === "bug" ? "Say what happened, in a sentence or two." : "Say what you'd like, in a sentence or two.") };
  if (body.length > 5000) return { err: bad("body", "Keep it under 5,000 characters.") };
  const rawPlatform = str(o, "platform");
  const platform = rawPlatform ? oneOf(PLATFORMS, rawPlatform) : null;
  if (rawPlatform && !platform) return { err: bad("platform", "Pick Windows, macOS or Linux.") };
  const version = str(o, "version").replace(/^v/i, "");
  if (version && !VERSION_RE.test(version)) return { err: bad("version", "Use the version from Settings, like 0.27.0.") };
  const author = line(str(o, "author"));
  if (author.length > 40) return { err: bad("author", "Keep your name under 40 characters.") };
  const email = str(o, "email");
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) return { err: bad("email", "Check your email address, or leave it empty.") };
  return {
    ok: {
      kind,
      title,
      body,
      platform: kind === "bug" ? platform : null,
      app_version: kind === "bug" && version ? version : null,
      author: author || null,
      email: email || null,
    },
  };
}

async function create(o: Record<string, unknown>, ipHash: string | null, deps: CommunityDeps): Promise<Outcome> {
  // `company` is a hidden trap field: people never fill it. Bots get a convincing "ok".
  if (str(o, "company")) return { status: 200, body: { post: null } };
  const read = readPost(o);
  if ("err" in read) return read.err;

  if (ipHash && (await deps.recentPosts(ipHash, hourAgo(deps))) >= POSTS_PER_HOUR) {
    return { status: 429, body: { error: "That's a lot of posts from here. Try again in an hour." } };
  }

  let post = await deps.save({ ...read.ok, ipHash });
  // The poster's own vote comes with the post, so it starts at one like everyone expects.
  const voter = await voterHash(o, deps);
  if (voter) {
    const v = await deps.vote(post.id, voter, ipHash, true);
    if (v) post = { ...post, votes: v.votes, voted: v.voted };
  }
  if (deps.email) {
    try {
      if (await deps.email({ ...read.ok, id: post.id })) await deps.markEmailed(post.id);
    } catch {
      // the post is on the board either way
    }
  }
  return { status: 200, body: { post } };
}

async function vote(o: Record<string, unknown>, ipHash: string | null, deps: CommunityDeps): Promise<Outcome> {
  const id = str(o, "id");
  if (!UUID_RE.test(id)) return { status: 404, body: { error: "That post isn't here any more." } };
  const voter = await voterHash(o, deps);
  if (!voter) return { status: 400, body: { error: "Reload the page and try again." } };
  const up = o.up !== false;
  if (up && ipHash && (await deps.recentVotes(ipHash, hourAgo(deps))) >= VOTES_PER_HOUR) {
    return { status: 429, body: { error: "Lots of votes from here. Try again in an hour." } };
  }
  const out = await deps.vote(id, voter, ipHash, up);
  if (!out) return { status: 404, body: { error: "That post isn't here any more." } };
  return { status: 200, body: out };
}

export async function handleCommunity(raw: unknown, ipHash: string | null, deps: CommunityDeps): Promise<Outcome> {
  const o = obj(raw);
  switch (str(o, "action")) {
    case "list":
      return list(o, deps);
    case "create":
      return create(o, ipHash, deps);
    case "vote":
      return vote(o, ipHash, deps);
    default:
      return { status: 400, body: { error: "Unknown action." } };
  }
}
