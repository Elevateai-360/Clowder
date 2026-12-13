// Pure logic for the `credits` Edge Function. No Deno or npm imports, so Node can bundle it
// for the checks and Deno can run it as is. index.ts supplies the real database and OpenRouter.

export const MSG_PLAN = "Clowder credits are only for crews on the Crew plan.";
export const MSG_BUSY = "Try again in a moment.";
export const MSG_NOT_SET_UP = "Clowder credits aren't set up yet.";
export const MSG_BUY = "Buy Clowder credits to use them.";
const MSG_FAILED = "Something went wrong. Try again in a moment.";

const LEASE_SECONDS = 20;
const LEASE_TRIES = 10;
const LEASE_WAIT_MS = 300;
const ORPHANS_PER_CALL = 20;
// After the response (EdgeRuntime.waitUntil) the sweep may take longer; inline it must stay short.
const ORPHAN_BUDGET_MS = 5000;
const ORPHAN_INLINE_BUDGET_MS = 1500;
/**
 * The smallest limit we ever send. Whether OpenRouter reads `limit: 0` as "blocked" or as "no
 * limit" is unverified, so a key that should have no room gets this instead (a hundredth of a cent).
 */
export const LIMIT_FLOOR_USD = 0.0001;
// Every PATCH that can raise a limit must start before this, well inside the 20 s lease.
const SYNC_DEADLINE_MS = 15000;

/** Thrown by the OpenRouter client when there is no provisioning key to call it with. */
export class NotConfiguredError extends Error {
  constructor() {
    super("OPENROUTER_PROVISIONING_KEY is not set");
    this.name = "NotConfiguredError";
  }
}

/** The lease may have run out, so a newer sync could be re-splitting the pool. */
class LeaseExpiredError extends Error {
  constructor() {
    super("lease deadline passed");
    this.name = "LeaseExpiredError";
  }
}

export type KeyRow = {
  user_id: string;
  key_hash: string;
  disabled: boolean;
  month: string | null;
  month_start_usage: number;
};

export type CreditsState = {
  crew_id: string | null;
  paid?: boolean;
  role?: string;
  members?: { user_id: string; name: string | null; email: string | null }[];
  granted_cents?: number;
  keys?: KeyRow[];
  my_key_secret?: string | null;
};

export type UserCreditsState = {
  granted_cents: number;
  key: { key_hash: string; disabled: boolean; month: string | null; month_start_usage: number } | null;
  my_key_secret: string | null;
};

export type Deps = {
  /** The caller's own credits: one key, one lease, no crew. */
  user: {
    state(uid: string): Promise<UserCreditsState>;
    saveKey(a: { uid: string; hash: string; secret: string; month: string; monthStartUsage: number }): Promise<void>;
    setDisabled(uid: string, disabled: boolean): Promise<void>;
    setMonth(uid: string, month: string, startUsage: number): Promise<void>;
    /** A token when the lease is ours, null when someone else holds it. */
    takeLease(uid: string, seconds: number): Promise<string | null>;
    releaseLease(uid: string, token: string): Promise<void>;
  };
  db: {
    state(uid: string): Promise<CreditsState>;
    saveKey(a: { crew: string; uid: string; hash: string; secret: string; month: string; monthStartUsage: number }): Promise<void>;
    setDisabled(crew: string, uid: string, disabled: boolean): Promise<void>;
    setMonth(crew: string, uid: string, month: string, startUsage: number): Promise<void>;
    /** A token when the lease is ours, null when someone else holds it. */
    takeLease(crew: string, seconds: number): Promise<string | null>;
    releaseLease(crew: string, token: string): Promise<void>;
    orphanKeys(max: number): Promise<{ crew_id: string; user_id: string; key_hash: string }[]>;
  };
  openrouter: {
    create(name: string, limitUsd: number): Promise<{ hash: string; key: string }>;
    /** null when the key no longer exists at OpenRouter. */
    get(hash: string): Promise<{ usageUsd: number; limitUsd: number | null; disabled: boolean } | null>;
    update(hash: string, patch: { limitUsd?: number; disabled?: boolean }): Promise<void>;
  };
  markup: number;
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** Runs work after the response is sent (EdgeRuntime.waitUntil). Absent: the work runs inline. */
  background?: (work: Promise<void>) => void;
};

export type Reply = { status: number; body: unknown };

// ------------------------------------------------------------------ money

/** Our price in whole cents for `usageUsd` of provider spend, rounded up so a balance is never overstated. */
export function spentCents(usageUsd: number, markup: number): number {
  // The epsilon keeps float noise (125.00000000000001) from costing a whole extra cent.
  return Math.max(0, Math.ceil(usageUsd * 100 * markup - 1e-9));
}

/** "YYYY-MM" in UTC. */
export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function validMonth(m: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
}

const floor4 = (x: number) => Math.floor(x * 10000) / 10000;

/** A limit we can send: never exactly 0 (see LIMIT_FLOOR_USD). */
export function sendableLimit(usd: number): number {
  return usd > 0 ? usd : LIMIT_FLOOR_USD;
}

/**
 * Splits what is left of the pool evenly over the active keys. Each limit is usage plus a share
 * of the headroom, rounded down, and never below usage. Nothing left means limit = usage. A limit
 * that would be exactly 0 (an unused key with no room) is LIMIT_FLOOR_USD instead.
 */
export function limits(input: {
  remainingCents: number;
  markup: number;
  keys: { hash: string; usageUsd: number }[];
}): { hash: string; limitUsd: number }[] {
  const n = input.keys.length;
  if (n === 0) return [];
  const headroomUsd = Math.max(0, input.remainingCents) / 100 / input.markup;
  const share = headroomUsd / n;
  return input.keys.map((k) => ({
    hash: k.hash,
    limitUsd: sendableLimit(headroomUsd > 0 ? Math.max(k.usageUsd, floor4(k.usageUsd + share)) : k.usageUsd),
  }));
}

// ------------------------------------------------------------------ handle

type Action = "key" | "status";

export async function handle(req: { uid: string; action: Action }, deps: Deps): Promise<Reply> {
  // After the response when the runtime allows it, so it adds no latency; else inline and short.
  if (deps.background) deps.background(sweepOrphans(deps, ORPHAN_BUDGET_MS));
  else await sweepOrphans(deps, ORPHAN_INLINE_BUDGET_MS);
  try {
    return await run(req, deps);
  } catch (e) {
    if (e instanceof NotConfiguredError) return { status: 503, body: { error: MSG_NOT_SET_UP } };
    if (e instanceof LeaseExpiredError) return { status: 503, body: { error: MSG_BUSY } };
    // Step and status only (messages never carry keys or secrets).
    console.error("credits:", e instanceof Error ? e.message : "unknown error");
    return { status: 502, body: { error: MSG_FAILED } };
  }
}

/**
 * Disables up to 20 live keys nobody can reach, in parallel, within `budgetMs`. OpenRouter first,
 * then our records. Whatever fails or doesn't finish is left for the next call. Never throws.
 */
async function sweepOrphans(deps: Deps, budgetMs: number): Promise<void> {
  let orphans: { crew_id: string; user_id: string; key_hash: string }[] = [];
  try {
    orphans = await deps.db.orphanKeys(ORPHANS_PER_CALL);
  } catch {
    console.error("credits: orphan list failed");
    return;
  }
  if (orphans.length === 0) return;
  const work = orphans.slice(0, ORPHANS_PER_CALL).map(async (o) => {
    try {
      await disableAtOpenRouter(deps, o.key_hash);
      await deps.db.setDisabled(o.crew_id, o.user_id, true);
    } catch {
      console.error("credits: orphan disable failed");
    }
  });
  await Promise.race([Promise.all(work), deps.sleep(budgetMs)]);
}

/**
 * Disables a key at OpenRouter and pins its limit to what it has used, in the one call, so it
 * keeps no headroom during OpenRouter's propagation delay. A key that is already gone needs nothing.
 */
async function disableAtOpenRouter(deps: Deps, hash: string): Promise<void> {
  const got = await deps.openrouter.get(hash);
  if (!got) return;
  await deps.openrouter.update(hash, { disabled: true, limitUsd: sendableLimit(got.usageUsd) });
}

/** Disables a key at OpenRouter, then in our records. True when both worked. */
async function disableKey(deps: Deps, crew: string, row: KeyRow): Promise<boolean> {
  try {
    await disableAtOpenRouter(deps, row.key_hash);
    await deps.db.setDisabled(crew, row.user_id, true);
    row.disabled = true;
    return true;
  } catch {
    console.error("credits: key disable failed");
    return false;
  }
}

const planRefused = (): Reply => ({ status: 403, body: { error: MSG_PLAN } });

/** Disables a crew's live keys that nobody should use any more. */
async function lapse(deps: Deps, st: CreditsState): Promise<void> {
  if (st.crew_id) {
    for (const row of st.keys ?? []) if (!row.disabled) await disableKey(deps, st.crew_id, row);
  }
}

/** What one pool's sync hands back: the caller's key secret (for `key`) and the balance. */
/** `headroomCents`: what the caller's own crew key may still spend (limit minus usage, at our price). */
type CrewPart = { secret: string | null; granted: number; remainingCents: number; headroomCents: number; members?: unknown[] };
type OwnPart = { secret: string | null; granted: number; remainingCents: number; spentCents: number };

/** A part that is present, or the reason there is none ("lapsed": a crew that exists but isn't paid). */
type Part<T> = { part: T } | { absent: "none" | "lapsed" } | { reply: Reply };

async function withLease<T>(take: () => Promise<string | null>, release: (token: string) => Promise<void>, deps: Deps, work: () => Promise<T>): Promise<T | Reply> {
  let token: string | null = null;
  for (let i = 0; i < LEASE_TRIES && !token; i++) {
    token = await take();
    if (!token && i < LEASE_TRIES - 1) await deps.sleep(LEASE_WAIT_MS);
  }
  if (!token) return { status: 503, body: { error: MSG_BUSY } };
  try {
    return await work();
  } finally {
    try {
      await release(token);
    } catch {
      // the lease expires by itself
    }
  }
}

const isReply = (x: unknown): x is Reply => typeof x === "object" && x !== null && "status" in x && "body" in x;

async function crewPart(req: { uid: string; action: Action }, first: CreditsState, deps: Deps): Promise<Part<CrewPart>> {
  if (!first.crew_id || !first.paid) {
    await lapse(deps, first);
    return { absent: first.crew_id ? "lapsed" : "none" };
  }
  const crew = first.crew_id;
  const out = await withLease<Part<CrewPart>>(
    () => deps.db.takeLease(crew, LEASE_SECONDS),
    (token) => deps.db.releaseLease(crew, token),
    deps,
    async () => {
      const deadline = deps.now().getTime() + SYNC_DEADLINE_MS;
      // Re-read under the lease: what we read before waiting may be stale.
      const st = await deps.db.state(req.uid);
      if (st.crew_id !== crew || !st.paid) {
        await lapse(deps, st);
        return { absent: st.crew_id ? "lapsed" : "none" };
      }
      return { part: await sync(req, crew, st, deps, deadline) };
    },
  );
  return isReply(out) ? { reply: out } : out;
}

async function ownPart(req: { uid: string; action: Action }, deps: Deps): Promise<Part<OwnPart>> {
  const first = await deps.user.state(req.uid);
  // Nothing bought, and no live key to switch off: nothing to do.
  if (Number(first.granted_cents) <= 0 && !(first.key && !first.key.disabled)) return { absent: "none" };
  const out = await withLease<Part<OwnPart>>(
    () => deps.user.takeLease(req.uid, LEASE_SECONDS),
    (token) => deps.user.releaseLease(req.uid, token),
    deps,
    async () => {
      const deadline = deps.now().getTime() + SYNC_DEADLINE_MS;
      const st = await deps.user.state(req.uid);
      if (Number(st.granted_cents) <= 0) {
        // Everything refunded or never granted: a live key must not outlive the credits.
        if (st.key && !st.key.disabled) {
          try {
            await disableAtOpenRouter(deps, st.key.key_hash);
            await deps.user.setDisabled(req.uid, true);
          } catch {
            console.error("credits: own key disable failed");
          }
        }
        return { absent: "none" };
      }
      return { part: await syncOwn(req, st, deps, deadline) };
    },
  );
  return isReply(out) ? { reply: out } : out;
}

async function run(req: { uid: string; action: Action }, deps: Deps): Promise<Reply> {
  const first = await deps.db.state(req.uid);
  const crew = await crewPart(req, first, deps);
  if ("reply" in crew) return crew.reply;
  const own = await ownPart(req, deps);
  if ("reply" in own) return own.reply;

  const c = "part" in crew ? crew.part : null;
  const o = "part" in own ? own.part : null;
  if (!c && !o) {
    // A crew that lapsed keeps today's message; everyone else is told to buy credits.
    return "absent" in crew && crew.absent === "lapsed" ? planRefused() : { status: 403, body: { error: MSG_BUY } };
  }

  if (req.action === "key") {
    const body: { crew?: unknown; personal?: unknown; markup: number } = { markup: deps.markup };
    if (c) {
      if (!c.secret) throw new Error("no key secret");
      body.crew = { key: c.secret, remainingCents: c.remainingCents, headroomCents: c.headroomCents };
    }
    if (o) {
      if (!o.secret) throw new Error("no key secret");
      body.personal = { key: o.secret, remainingCents: o.remainingCents };
    }
    return { status: 200, body };
  }

  const body: { balanceCents?: number; remainingCents?: number; markup: number; members?: unknown[]; own?: unknown } = { markup: deps.markup };
  if (c) {
    body.balanceCents = c.granted;
    body.remainingCents = c.remainingCents;
    if (c.members) body.members = c.members;
  }
  if (o) body.own = { balanceCents: o.granted, remainingCents: o.remainingCents, spentCents: o.spentCents };
  return { status: 200, body };
}

/** Makes the caller's key already at its share, so it never waits on an increase to propagate. */
async function createKey(
  deps: Deps,
  crew: string,
  uid: string,
  month: string,
  limitUsd: number,
): Promise<{ row: KeyRow; secret: string }> {
  const made = await deps.openrouter.create(`Clowder ${crew.slice(0, 8)} ${uid.slice(0, 8)}`, sendableLimit(limitUsd));
  try {
    await deps.db.saveKey({ crew, uid, hash: made.hash, secret: made.key, month, monthStartUsage: 0 });
  } catch (e) {
    // Don't leave a live key we have no record of.
    try {
      await deps.openrouter.update(made.hash, { disabled: true });
    } catch {
      // nothing more we can do
    }
    throw e;
  }
  return { row: { user_id: uid, key_hash: made.hash, disabled: false, month, month_start_usage: 0 }, secret: made.key };
}

async function sync(
  req: { uid: string; action: Action },
  crew: string,
  st: CreditsState,
  deps: Deps,
  deadline: number,
): Promise<CrewPart> {
  const { uid } = req;
  // Every PATCH here goes through this: past the deadline the lease may be gone, and a newer
  // sync may be splitting the pool, so stop rather than write limits from a stale picture.
  const patch = async (hash: string, p: { limitUsd?: number; disabled?: boolean }) => {
    if (deps.now().getTime() > deadline) throw new LeaseExpiredError();
    await deps.openrouter.update(hash, p);
  };
  const month = monthKey(deps.now());
  if (!validMonth(month)) throw new Error("bad month");
  const members = st.members ?? [];
  const memberIds = new Set(members.map((m) => m.user_id));
  const rows: KeyRow[] = (st.keys ?? []).map((k) => ({ ...k }));
  let mySecret = st.my_key_secret ?? null;

  // Keys of people who left. If one can't be disabled it stays in the split, so the pool holds.
  for (const row of rows) {
    if (!memberIds.has(row.user_id) && !row.disabled) await disableKey(deps, crew, row);
  }

  // The caller's own key, for `key`.
  let mine = rows.find((r) => r.user_id === uid);
  if (req.action === "key" && mine?.disabled) {
    // Never live with a stale limit: enable and clamp the limit to usage in one call.
    const got = await deps.openrouter.get(mine.key_hash);
    if (got) {
      await patch(mine.key_hash, { disabled: false, limitUsd: sendableLimit(got.usageUsd) });
      await deps.db.setDisabled(crew, uid, false);
      mine.disabled = false;
    }
    // If it is gone at OpenRouter, the replacement below handles it.
  }

  // Usage of every key we know of: spend by people who left still came out of the pool.
  const usage = new Map<string, { usageUsd: number; limitUsd: number | null }>();
  await Promise.all(
    rows.map(async (row) => {
      const got = await deps.openrouter.get(row.key_hash);
      if (got) usage.set(row.user_id, { usageUsd: got.usageUsd, limitUsd: got.limitUsd });
    }),
  );

  // The caller needs a new key: they have none, or theirs was deleted at OpenRouter. It is made
  // below, once the others' limits are down, already at its share.
  let needKey = req.action === "key" && !mine;
  if (req.action === "key" && mine && !usage.has(uid)) {
    // Gone or unreadable at OpenRouter, so there is no usage to clamp to; just make sure it is off.
    await deps.openrouter.update(mine.key_hash, { disabled: true });
    needKey = true;
  }

  // A new month starts this month's spend at the current usage.
  for (const row of rows) {
    const u = usage.get(row.user_id);
    if (!u || row.disabled || !memberIds.has(row.user_id)) continue;
    if (row.month !== month) {
      await deps.db.setMonth(crew, row.user_id, month, u.usageUsd);
      row.month = month;
      row.month_start_usage = u.usageUsd;
    }
  }

  // Sum the USD first and convert once, rounding up, so the pool is never overstated.
  let usedUsd = 0;
  for (const u of usage.values()) usedUsd += u.usageUsd;
  const spent = spentCents(usedUsd, deps.markup);
  const granted = Number(st.granted_cents ?? 0);
  const remaining = granted - spent;

  // The split counts the key about to be made, which has used nothing yet; it goes last.
  const active = rows.filter((r) => !r.disabled && usage.has(r.user_id) && !(needKey && r.user_id === uid));
  const target = limits({
    remainingCents: remaining,
    markup: deps.markup,
    keys: [
      ...active.map((r) => ({ hash: r.key_hash, usageUsd: usage.get(r.user_id)!.usageUsd })),
      ...(needKey ? [{ hash: "", usageUsd: 0 }] : []),
    ],
  });
  const newShare = needKey ? target.pop()!.limitUsd : 0;
  const todo = target
    .map((t, i) => ({ ...t, current: usage.get(active[i].user_id)!.limitUsd }))
    .filter((t) => t.current == null || Math.abs(t.current - t.limitUsd) > 1e-9);
  // `current` is the limit read by this sync's own GETs. The lease means no other sync changes
  // limits meanwhile, so it is accurate. Decreases go first (smallest change first), then the new
  // key is made at its share, then the increases, so the promised headroom never exceeds the pool
  // part-way. An unknown current limit counts as an increase and goes last.
  const delta = (t: { current: number | null; limitUsd: number }) => (t.current == null ? Infinity : t.limitUsd - t.current);
  todo.sort((a, b) => {
    const da = delta(a), db = delta(b);
    return da === db ? 0 : da < db ? -1 : 1;
  });
  const decreases = todo.filter((t) => delta(t) < 0);
  const increases = todo.filter((t) => delta(t) >= 0);
  for (const t of decreases) await patch(t.hash, { limitUsd: t.limitUsd });

  if (needKey) {
    // Making a key hands out headroom, so it obeys the same deadline as a raising PATCH.
    if (deps.now().getTime() > deadline) throw new LeaseExpiredError();
    const made = await createKey(deps, crew, uid, month, newShare);
    if (mine) rows[rows.indexOf(mine)] = made.row;
    else rows.push(made.row);
    mine = made.row;
    mySecret = made.secret;
    usage.set(uid, { usageUsd: 0, limitUsd: sendableLimit(newShare) });
  }

  for (const t of increases) await patch(t.hash, { limitUsd: t.limitUsd });

  const remainingCents = Math.max(0, remaining);
  // The caller's own key: its new limit (a new key's is in `usage` already), else what it has now.
  const myLimit = target.find((t) => t.hash === mine?.key_hash)?.limitUsd ?? (mine && !mine.disabled ? usage.get(uid)?.limitUsd : null) ?? 0;
  const myUsage = usage.get(uid)?.usageUsd ?? 0;
  const headroomCents = remainingCents > 0 ? Math.max(0, Math.floor((myLimit - myUsage) * 100 * deps.markup + 1e-9)) : 0;
  let memberList: unknown[] | undefined;
  if (st.role === "owner" && req.action === "status") {
    memberList = members.map((m) => {
      const row = rows.find((r) => r.user_id === m.user_id);
      const u = usage.get(m.user_id);
      const since = row && u ? Math.max(0, u.usageUsd - row.month_start_usage) : 0;
      return { userId: m.user_id, name: m.name || m.email || "", spentCents: spentCents(since, deps.markup) };
    });
  }
  return { secret: mySecret, granted, remainingCents, headroomCents, members: memberList };
}

/**
 * The caller's own pool, one key. Same steps as `sync` for a single key: re-enable on `key`,
 * make the key already at its limit, roll the month, then set limit = usage + headroom. Every
 * PATCH that can raise a limit obeys the deadline.
 */
async function syncOwn(
  req: { uid: string; action: Action },
  st: UserCreditsState,
  deps: Deps,
  deadline: number,
): Promise<OwnPart> {
  const { uid } = req;
  const patch = async (hash: string, p: { limitUsd?: number; disabled?: boolean }) => {
    if (deps.now().getTime() > deadline) throw new LeaseExpiredError();
    await deps.openrouter.update(hash, p);
  };
  const month = monthKey(deps.now());
  if (!validMonth(month)) throw new Error("bad month");
  const granted = Number(st.granted_cents);
  let mine = st.key ? { ...st.key } : null;
  let secret = st.my_key_secret ?? null;

  if (req.action === "key" && mine?.disabled) {
    // Never live with a stale limit: enable and clamp the limit to usage in one call.
    const got = await deps.openrouter.get(mine.key_hash);
    if (got) {
      await patch(mine.key_hash, { disabled: false, limitUsd: sendableLimit(got.usageUsd) });
      await deps.user.setDisabled(uid, false);
      mine.disabled = false;
    }
    // Gone at OpenRouter: the replacement below handles it.
  }

  let got = mine ? await deps.openrouter.get(mine.key_hash) : null;
  let needKey = req.action === "key" && !mine;
  if (req.action === "key" && mine && !got) {
    // Gone or unreadable, so there is no usage to clamp to; just make sure it is off.
    await deps.openrouter.update(mine.key_hash, { disabled: true });
    needKey = true;
  }

  // A new month starts this month's spend at the current usage.
  let monthStart = mine?.month_start_usage ?? 0;
  if (mine && got && mine.month !== month) {
    await deps.user.setMonth(uid, month, got.usageUsd);
    mine.month = month;
    monthStart = got.usageUsd;
  }

  const usageUsd = got?.usageUsd ?? 0;
  const spent = spentCents(usageUsd, deps.markup);
  const remaining = granted - spent;
  const remainingCents = Math.max(0, remaining);
  const [target] = limits({ remainingCents: remaining, markup: deps.markup, keys: [{ hash: mine?.key_hash ?? "", usageUsd: needKey ? 0 : usageUsd }] });

  if (needKey) {
    if (deps.now().getTime() > deadline) throw new LeaseExpiredError();
    const made = await deps.openrouter.create(`Clowder me ${uid.slice(0, 8)}`, sendableLimit(target.limitUsd));
    try {
      await deps.user.saveKey({ uid, hash: made.hash, secret: made.key, month, monthStartUsage: 0 });
    } catch (e) {
      // Don't leave a live key we have no record of.
      try {
        await deps.openrouter.update(made.hash, { disabled: true });
      } catch {
        // nothing more we can do
      }
      throw e;
    }
    mine = { key_hash: made.hash, disabled: false, month, month_start_usage: 0 };
    secret = made.key;
    got = { usageUsd: 0, limitUsd: sendableLimit(target.limitUsd), disabled: false };
    monthStart = 0;
  } else if (mine && got && !mine.disabled && (got.limitUsd == null || Math.abs(got.limitUsd - target.limitUsd) > 1e-9)) {
    await patch(mine.key_hash, { limitUsd: target.limitUsd });
  }

  return { secret, granted, remainingCents, spentCents: spentCents(Math.max(0, (got?.usageUsd ?? 0) - monthStart), deps.markup) };
}
