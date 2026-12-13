/**
 * Clowder credits, main-process half. The keys are OpenRouter keys the `credits` Edge Function makes
 * for this person: one for the crew's pool and one for credits they bought themselves. They live only
 * in this process's memory: they are never written to disk and never sent to the page. Requests carry the placeholder `vault:credits`,
 * which is swapped for the key only on a request to https://openrouter.ai/.
 */
import type { CreditsStatus } from "../lib/crew";
import { CREDITS_OUT_MESSAGE, CREDITS_VAULT_ID } from "../lib/providers";

/** The slice of the signed-in Supabase client used here. */
export interface CreditsClient {
  functions: {
    invoke(name: string, opts: { body: { action: string } }): Promise<{ data: unknown; error: unknown }>;
  };
}

export interface CreditsDeps {
  client: () => CreditsClient | null;
  /** the signed-in user's id; the cached key belongs to exactly one user */
  userId: () => string | null;
  /** told whenever the function reports a markup different from the one cached */
  onMarkup?: (markup: number) => void;
  /** the clock, for the checks; Date.now otherwise */
  now?: () => number;
}

const ORIGIN_PREFIX = "https://openrouter.ai/";
const PLACEHOLDER = `vault:${CREDITS_VAULT_ID}`;

// `using` is the key a request carries: the crew's while it has credits, else the personal one.
// `pickedAt` is when `using` was chosen: a pick of the personal key is only trusted for a while.
let cached: { uid: string; crew?: string; personal?: string; using: "crew" | "personal"; pickedAt: number } | null = null;
// concurrent first requests share one fetch of the key
let inflight: Promise<string> | null = null;
// bumped whenever the cache is dropped; a fetch that started under an older one is discarded
let generation = 0;
// The crew's price over list price, as the function last reported it. Not secret: kept across sign-outs.
let cachedMarkup: number | null = null;

const SIGN_IN = "Sign in to use Clowder credits.";
/** After this long on the personal key, the next request asks again, so crew credits come first. */
export const PERSONAL_PICK_MS = 5 * 60 * 1000;
const nowOf = (d: CreditsDeps) => (d.now ?? Date.now)();
/** The key was refused (401/403) again right after a resync. */
export const CREDITS_UNUSABLE_MESSAGE = "Clowder credits couldn't be used. Try again in a moment.";

/** Forget the key: on sign-out, or when another user signs in. A fetch still in flight is discarded. */
export function clear(): void {
  cached = null;
  inflight = null;
  generation++;
}

/** A missed payment was just applied: the next request picks its key again. */
export function recovered(applied: number): void {
  if (applied > 0) clear();
}

/** For the checks: forget everything. */
export function resetCredits(): void {
  clear();
  cachedMarkup = null;
}

/** The markup the function last reported, or null before the first answer. */
export function markup(): number | null {
  return cachedMarkup;
}

function noteMarkup(d: CreditsDeps, data: Record<string, unknown>): void {
  const m = data.markup;
  if (typeof m !== "number" || !Number.isFinite(m) || m < 1 || m === cachedMarkup) return;
  cachedMarkup = m;
  d.onMarkup?.(m);
}

/** What the function said went wrong, in its own words when it gave some. */
export async function failure(error: unknown, fallback = "Couldn't reach Clowder credits. Try again in a moment."): Promise<Error> {
  const ctx = (error as { context?: unknown } | null)?.context;
  if (ctx && typeof (ctx as Response).json === "function") {
    try {
      const body = (await (ctx as Response).json()) as { error?: unknown };
      if (typeof body?.error === "string" && body.error) return new Error(body.error);
    } catch {
      /* not JSON: fall through */
    }
  }
  return new Error(fallback);
}

async function invoke(d: CreditsDeps, action: "key" | "status"): Promise<Record<string, unknown>> {
  const client = d.client();
  if (!client) throw new Error(SIGN_IN);
  let out: { data: unknown; error: unknown };
  try {
    out = await client.functions.invoke("credits", { body: { action } });
  } catch {
    throw new Error(FETCH_FAILED);
  }
  if (out.error) throw await failure(out.error);
  if (!out.data || typeof out.data !== "object") throw new Error("Couldn't reach Clowder credits. Try again in a moment.");
  const data = out.data as Record<string, unknown>;
  noteMarkup(d, data);
  return data;
}

const FETCH_FAILED = "Couldn't reach Clowder credits. Try again in a moment.";

function keyOf(v: unknown): { key: string; remainingCents: number; headroomCents: number } | null {
  const o = v && typeof v === "object" ? (v as { key?: unknown; remainingCents?: unknown; headroomCents?: unknown }) : null;
  if (!o || typeof o.key !== "string" || !o.key) return null;
  const remainingCents = num(o.remainingCents);
  // what this person's own crew key may still spend; an older function sends only the pool's figure
  const headroomCents = typeof o.headroomCents === "number" ? num(o.headroomCents) : remainingCents;
  return { key: o.key, remainingCents, headroomCents };
}

/** The key in use now: the crew's while this person's crew key has credits left, else the personal one, else the crew's. */
function using(c: { crew?: string; personal?: string }, crewHeadroom: number): "crew" | "personal" {
  return crewHeadroom > 0 || !c.personal ? "crew" : "personal";
}

const keyFor = (c: NonNullable<typeof cached>): string => (c.using === "personal" ? c.personal : c.crew) as string;

/** The key in use, from memory when we have it. */
export function key(d: CreditsDeps): Promise<string> {
  const uid = d.userId();
  if (!d.client() || !uid) {
    clear();
    return Promise.reject(new Error(SIGN_IN));
  }
  // a key cached for someone else is never handed out
  if (cached && cached.uid !== uid) clear();
  // on the personal key for a while: ask again, the crew may have credits by now
  if (cached && cached.using === "personal" && nowOf(d) - cached.pickedAt >= PERSONAL_PICK_MS) clear();
  if (cached) return Promise.resolve(keyFor(cached));
  if (!inflight) {
    const gen = generation;
    const mine = (inflight = invoke(d, "key")
      .then((data) => {
        const crew = keyOf(data.crew);
        const personal = keyOf(data.personal);
        if (!crew && !personal) throw new Error(FETCH_FAILED);
        // signed out, switched user, or resynced while this was on its way: this answer is stale
        if (gen !== generation) return key(d);
        const next = { uid, crew: crew?.key, personal: personal?.key };
        cached = { ...next, using: using(next, crew?.headroomCents ?? 0), pickedAt: nowOf(d) };
        return keyFor(cached);
      })
      .finally(() => {
        if (inflight === mine) inflight = null;
      }));
  }
  return inflight;
}

/** Drop the key and ask for it again: the function re-splits the pool on every call. */
export function resync(d: CreditsDeps): Promise<string> {
  clear();
  return key(d);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export async function status(d: CreditsDeps): Promise<CreditsStatus> {
  const data = await invoke(d, "status");
  const out: CreditsStatus = {};
  if (typeof data.balanceCents === "number") out.balanceCents = num(data.balanceCents);
  if (typeof data.remainingCents === "number") out.remainingCents = num(data.remainingCents);
  const own = data.own as Record<string, unknown> | null | undefined;
  if (own && typeof own === "object") out.own = { balanceCents: num(own.balanceCents), remainingCents: num(own.remainingCents), spentCents: num(own.spentCents) };
  // the crew has credits again while requests go to the personal key: re-pick on the next one
  if ((out.remainingCents ?? 0) > 0 && cached?.using === "personal") clear();
  if (Array.isArray(data.members)) {
    out.members = data.members
      .filter((m): m is Record<string, unknown> => !!m && typeof m === "object" && typeof (m as { userId?: unknown }).userId === "string")
      .map((m) => ({ userId: m.userId as string, name: typeof m.name === "string" ? m.name : "", spentCents: num(m.spentCents) }));
  }
  return out;
}

/** What `vault:credits` becomes for a request to `url`: the key on openrouter.ai, else it stays as is. */
export function secretFor(url: string): string {
  if (cached && url.startsWith(ORIGIN_PREFIX)) return keyFor(cached);
  return PLACEHOLDER;
}

const refused = (status: number) => status === 401 || status === 403;

/**
 * Wraps one outgoing request. Only a request that carries `vault:credits` to openrouter.ai is touched:
 * the key is fetched first. A 402 (the pool ran dry or the split changed), or a 401/403 (the key was
 * disabled or replaced), gets one resync and one retry. If the resync itself is refused, the function's
 * message comes through. A second 402 while the crew's key is in use, with a personal key on hand, gets
 * one third and last send on the personal key. Otherwise a second 402 means out of credits; a second
 * 401/403 is final too.
 * A personal OpenRouter request passes straight through.
 */
export async function guarded(
  d: CreditsDeps,
  url: string,
  carriesCredits: boolean,
  send: () => Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response> {
  if (!carriesCredits || !url.startsWith(ORIGIN_PREFIX)) return send();
  const check = () => {
    if (signal?.aborted) throw signal.reason ?? new DOMException("This operation was aborted", "AbortError");
  };
  check();
  await key(d);
  check();
  const first = await send();
  if (first.status !== 402 && !refused(first.status)) return first;
  await first.body?.cancel().catch(() => undefined);
  check();
  await resync(d);
  check();
  let last = await send();
  if (last.status === 402 && cached?.using === "crew" && cached.personal) {
    await last.body?.cancel().catch(() => undefined);
    check();
    cached.using = "personal";
    cached.pickedAt = nowOf(d);
    last = await send();
  }
  // A final 403 is passed through: OpenRouter also uses 403 for content it won't run, and its body says why.
  if (last.status !== 402 && last.status !== 401) return last;
  await last.body?.cancel().catch(() => undefined);
  throw new Error(last.status === 402 ? CREDITS_OUT_MESSAGE : CREDITS_UNUSABLE_MESSAGE);
}
