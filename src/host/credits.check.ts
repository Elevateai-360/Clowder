/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { CREDITS_OUT_MESSAGE } from "../lib/providers";
import { proxyFetch, setGuard, setSubstitute } from "./transport";
import { CREDITS_UNUSABLE_MESSAGE, PERSONAL_PICK_MS, clear, guarded, key, markup, recovered, resetCredits, resync, secretFor, status, type CreditsDeps } from "./credits";

type Reply = { data?: unknown; error?: unknown };

let who: string | null = "userA";

function fake(replies: Reply[]) {
  const calls: { name: string; action: string }[] = [];
  who = "userA";
  const deps: CreditsDeps = {
    userId: () => who,
    client: () => ({
      functions: {
        invoke: async (name: string, opts: { body: { action: string } }) => {
          calls.push({ name, action: opts.body.action });
          return (replies.shift() ?? { data: null, error: new Error("no reply")}) as never;
        },
      },
    }),
  };
  return { deps, calls };
}

const OR = "https://openrouter.ai/api/v1/chat/completions";
const res = (status: number) => new Response("{}", { status });

async function main() {
  // the key is fetched once, cached, and only resync refetches it
  {
    resetCredits();
    const { deps, calls } = fake([
      { data: { crew: { key: "sk-or-one", remainingCents: 100 } } },
      { data: { crew: { key: "sk-or-two", remainingCents: 100 } } },
    ]);
    assert.equal(await key(deps), "sk-or-one");
    assert.equal(await key(deps), "sk-or-one");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { name: "credits", action: "key" });
    assert.equal(await resync(deps), "sk-or-two");
    assert.equal(await key(deps), "sk-or-two");
    assert.equal(calls.length, 2);
  }

  // the placeholder becomes the key only for openrouter.ai, and is left alone elsewhere
  {
    resetCredits();
    const { deps } = fake([{ data: { crew: { key: "sk-or-one", remainingCents: 100 } } }]);
    assert.equal(secretFor("https://openrouter.ai/api/v1/models"), "vault:credits", "nothing cached yet");
    await key(deps);
    assert.equal(secretFor("https://openrouter.ai/api/v1/models"), "sk-or-one");
    assert.equal(secretFor("https://openrouter.ai.evil.com/api"), "vault:credits");
    assert.equal(secretFor("https://evil.com/https://openrouter.ai/"), "vault:credits");
    assert.equal(secretFor("http://openrouter.ai/api"), "vault:credits");
    assert.equal(secretFor("https://api.openai.com/v1"), "vault:credits");
    assert.equal(secretFor("not a url"), "vault:credits");
  }

  // a request that does not carry vault:credits (a personal OpenRouter key) never touches credits
  {
    resetCredits();
    const { deps, calls } = fake([]);
    let sent = 0;
    const out = await guarded(deps, OR, false, async () => (sent++, res(402)));
    assert.equal(out.status, 402, "a personal 402 passes through");
    assert.equal(sent, 1);
    assert.equal(calls.length, 0, "no credits call for a personal connection");
  }

  // a credits request off openrouter.ai is not guarded or keyed
  {
    resetCredits();
    const { deps, calls } = fake([]);
    await guarded(deps, "https://evil.com/x", true, async () => res(200));
    assert.equal(calls.length, 0);
  }

  // 402 then 200: one resync, success
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }]);
    const seen: string[] = [];
    const out = await guarded(deps, OR, true, async () => {
      seen.push(secretFor(OR));
      return res(seen.length === 1 ? 402 : 200);
    });
    assert.equal(out.status, 200);
    assert.deepEqual(seen, ["k1", "k2"], "the retry carries the refreshed key");
    assert.deepEqual(calls.map((c) => c.action), ["key", "key"], "one fetch and one resync");
  }

  // 402 then 402: the exact message, one resync, no loop
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }, { data: { crew: { key: "k3", remainingCents: 100 } } }]);
    let sent = 0;
    await assert.rejects(
      guarded(deps, OR, true, async () => (sent++, res(402))),
      (e: Error) => e.message === "You're out of Clowder credits. Buy more in Plan & billing." && e.message === CREDITS_OUT_MESSAGE,
    );
    assert.equal(sent, 2);
    assert.equal(calls.length, 2);
  }

  // a 200 first time: no resync
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }]);
    const out = await guarded(deps, OR, true, async () => res(200));
    assert.equal(out.status, 200);
    assert.equal(calls.length, 1);
  }

  // 401 or 403 (the key was disabled or replaced): one resync, one retry, and it recovers
  for (const code of [401, 403]) {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }]);
    const seen: string[] = [];
    const out = await guarded(deps, OR, true, async () => {
      seen.push(secretFor(OR));
      return res(seen.length === 1 ? code : 200);
    });
    assert.equal(out.status, 200, `${code} then 200 recovers`);
    assert.deepEqual(seen, ["k1", "k2"], "the retry carries the refreshed key");
    assert.deepEqual(calls.map((c) => c.action), ["key", "key"]);
  }

  // 401 twice: one resync, then a readable message, no loop
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }, { data: { crew: { key: "k3", remainingCents: 100 } } }]);
    let sent = 0;
    await assert.rejects(guarded(deps, OR, true, async () => (sent++, res(401))), { message: CREDITS_UNUSABLE_MESSAGE });
    assert.equal(CREDITS_UNUSABLE_MESSAGE, "Clowder credits couldn't be used. Try again in a moment.");
    assert.equal(sent, 2);
    assert.equal(calls.length, 2);
  }
  // 403 twice: one resync, then OpenRouter's own answer is returned (it may be a content refusal), no loop
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }, { data: { crew: { key: "k3", remainingCents: 100 } } }]);
    let sent = 0;
    const out = await guarded(deps, OR, true, async () => (sent++, res(403)));
    assert.equal(out.status, 403);
    assert.equal(sent, 2);
    assert.equal(calls.length, 2);
  }

  // a refused key whose resync is refused by the function: the function's own message comes through
  for (const msg of ["Clowder credits are only for crews on the Crew plan.", "Clowder credits aren't set up yet."]) {
    resetCredits();
    const err = { name: "FunctionsHttpError", message: "non-2xx", context: new Response(JSON.stringify({ error: msg }), { status: 403 }) };
    const { deps } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { error: err }]);
    let sent = 0;
    await assert.rejects(guarded(deps, OR, true, async () => (sent++, res(401))), { message: msg });
    assert.equal(sent, 1, "no retry without a key");
  }

  // 401 then 402: the second answer decides, so it is out of credits
  {
    resetCredits();
    const { deps } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }]);
    let sent = 0;
    await assert.rejects(guarded(deps, OR, true, async () => (++sent === 1 ? res(401) : res(402))), { message: CREDITS_OUT_MESSAGE });
    // and 402 then 403 returns OpenRouter's 403 as is
    resetCredits();
    const two = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }]);
    sent = 0;
    const out = await guarded(two.deps, OR, true, async () => (++sent === 1 ? res(402) : res(403)));
    assert.equal(out.status, 403);
  }

  // the markup the function reports is cached and announced once per change
  {
    resetCredits();
    const told: number[] = [];
    const { deps } = fake([
      { data: { crew: { key: "k1", remainingCents: 100 }, markup: 1.25 } },
      { data: { balanceCents: 1, remainingCents: 1, markup: 1.25 } },
      { data: { balanceCents: 1, remainingCents: 1, markup: 1.4 } },
      { data: { balanceCents: 1, remainingCents: 1, markup: "x" } },
    ]);
    deps.onMarkup = (m) => told.push(m);
    assert.equal(markup(), null, "unknown before the first answer");
    await key(deps);
    assert.equal(markup(), 1.25);
    await status(deps);
    await status(deps);
    await status(deps);
    assert.equal(markup(), 1.4, "a bad value is ignored");
    assert.deepEqual(told, [1.25, 1.4]);
    clear();
    assert.equal(markup(), 1.4, "not secret: kept across a sign-out");
  }

  // status maps the reply
  {
    resetCredits();
    const { deps, calls } = fake([
      { data: { balanceCents: 2000, remainingCents: 1240, members: [{ userId: "u1", name: "Maya", spentCents: 760 }, { bad: 1 }] } },
      { data: { balanceCents: 0, remainingCents: -5 } },
    ]);
    assert.deepEqual(await status(deps), { balanceCents: 2000, remainingCents: 1240, members: [{ userId: "u1", name: "Maya", spentCents: 760 }] });
    assert.deepEqual(await status(deps), { balanceCents: 0, remainingCents: -5 });
    assert.deepEqual(calls[0], { name: "credits", action: "status" });
  }

  // the plan message comes through from an http error, and signed out is readable
  {
    resetCredits();
    const mkErr = () => ({ name: "FunctionsHttpError", message: "Edge Function returned a non-2xx status code", context: new Response(JSON.stringify({ error: "Clowder credits are only for crews on the Crew plan." }), { status: 403 }) });
    const { deps } = fake([{ error: mkErr() }, { error: mkErr() }]);
    await assert.rejects(status(deps), { message: "Clowder credits are only for crews on the Crew plan." });
    await assert.rejects(key(deps), { message: "Clowder credits are only for crews on the Crew plan." });
    assert.equal(secretFor(OR), "vault:credits", "a failed key is not cached");
    await assert.rejects(status({ client: () => null, userId: () => null }), { message: "Sign in to use Clowder credits." });
    const net = fake([{ error: new Error("fetch failed") }]);
    await assert.rejects(status(net.deps), { message: "Couldn't reach Clowder credits. Try again in a moment." });
  }

  // a reply without a key is an error, not an empty secret
  {
    resetCredits();
    const { deps } = fake([{ data: { balanceCents: 1 } }]);
    await assert.rejects(key(deps));
  }
  // sign-out clears the cache; user B never gets A's key
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "keyA", remainingCents: 100 } } }, { data: { crew: { key: "keyB", remainingCents: 100 } } }]);
    assert.equal(await key(deps), "keyA");
    clear();
    assert.equal(secretFor(OR), "vault:credits", "cleared on sign-out");
    who = null;
    await assert.rejects(key(deps), { message: "Sign in to use Clowder credits." });
    who = "userB";
    assert.equal(await key(deps), "keyB");
    assert.equal(calls.length, 2);
    // even without a clear, a key cached for A is not handed to B
    resetCredits();
    const two = fake([{ data: { crew: { key: "keyA", remainingCents: 100 } } }, { data: { crew: { key: "keyB", remainingCents: 100 } } }]);
    assert.equal(await key(two.deps), "keyA");
    who = "userB";
    assert.equal(await key(two.deps), "keyB");
    // signed out with no client: the cache is not used
    resetCredits();
    const three = fake([{ data: { crew: { key: "keyA", remainingCents: 100 } } }]);
    await key(three.deps);
    await assert.rejects(key({ client: () => null, userId: () => "userA" }), { message: "Sign in to use Clowder credits." });
    assert.equal(secretFor(OR), "vault:credits");
  }

  // a fetch that was in flight at sign-out is discarded, not cached
  {
    resetCredits();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const deps: CreditsDeps = {
      userId: () => who,
      client: () => ({
        functions: {
          invoke: async () => {
            const mine = ++n;
            if (mine === 1) await gate;
            return { data: { crew: { key: mine === 1 ? "late-A" : "fresh-B", remainingCents: 100 } }, error: null };
          },
        },
      }),
    };
    who = "userA";
    const late = key(deps);
    clear(); // sign-out
    who = "userB";
    release();
    assert.equal(await late, "fresh-B", "the late answer for A is never returned");
    assert.equal(secretFor(OR), "fresh-B");
  }

  // a resync that races an older fetch keeps the newest key
  {
    resetCredits();
    who = "userA";
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const deps: CreditsDeps = {
      userId: () => who,
      client: () => ({ functions: { invoke: async () => { const m = ++n; if (m === 1) await gate; return { data: { crew: { key: `k${m}`, remainingCents: 100 } }, error: null }; } } }),
    };
    const old = key(deps);
    const fresh = resync(deps);
    release();
    await old;
    assert.equal(await fresh, "k2");
    assert.equal(secretFor(OR), "k2");
  }

  // abort: no key fetch, no send, no retry once the signal is aborted
  {
    resetCredits();
    const { deps, calls } = fake([{ data: { crew: { key: "k1", remainingCents: 100 } } }, { data: { crew: { key: "k2", remainingCents: 100 } } }]);
    const ac = new AbortController();
    ac.abort();
    let sent = 0;
    await assert.rejects(guarded(deps, OR, true, async () => (sent++, res(200)), ac.signal), { name: "AbortError" });
    assert.equal(calls.length + sent, 0);
    const ac2 = new AbortController();
    await assert.rejects(
      guarded(deps, OR, true, async () => (sent++, ac2.abort(), res(402)), ac2.signal),
      { name: "AbortError" },
    );
    assert.equal(sent, 1, "no retry after an abort");
    assert.equal(calls.length, 1, "and no resync");
  }

  // proxyFetch with a guard: per-send substitution and a string body resent intact
  {
    resetCredits();
    const { deps } = fake([{ data: { crew: { key: "p1", remainingCents: 100 } } }, { data: { crew: { key: "p2", remainingCents: 100 } } }]);
    setSubstitute((value, url) => value.replace(/vault:([A-Za-z0-9_-]+)/g, (_m, id: string) => (id === "credits" ? secretFor(url) : "personal-key")));
    setGuard((url, carries, send, signal) => guarded(deps, url, carries, send, signal));
    const seen: { auth: string | null; body: string }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_u: unknown, init: { headers: Record<string, string>; body?: string }) => {
      seen.push({ auth: init.headers.authorization ?? null, body: String(init.body) });
      return res(seen.length === 1 ? 402 : 200);
    }) as never;
    try {
      const out = await proxyFetch(OR, { method: "POST", headers: { authorization: "Bearer vault:credits" }, body: '{"model":"m"}' });
      assert.equal(out.status, 200);
      assert.deepEqual(seen, [
        { auth: "Bearer p1", body: '{"model":"m"}' },
        { auth: "Bearer p2", body: '{"model":"m"}' },
      ]);
      // a personal OpenRouter key: substituted from the vault, credits untouched
      seen.length = 0;
      await proxyFetch(OR, { method: "POST", headers: { authorization: "Bearer vault:abc123" }, body: "x" });
      assert.deepEqual(seen, [{ auth: "Bearer personal-key", body: "x" }]);
      // a longer id that merely starts with "credits" is not the crew's placeholder
      seen.length = 0;
      await proxyFetch(OR, { method: "GET", headers: { authorization: "Bearer vault:credits2" } });
      assert.equal(seen[0]!.auth, "Bearer personal-key");
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // personal credits: crew 402 twice with a personal key, the third send uses it and succeeds
  {
    resetCredits();
    const both = (c: number) => ({ data: { crew: { key: "crew-k", remainingCents: c }, personal: { key: "pers-k", remainingCents: 500 } } });
    const { deps, calls } = fake([both(100), both(100)]);
    const seen: string[] = [];
    const out = await guarded(deps, OR, true, async () => {
      seen.push(secretFor(OR));
      return res(seen.length < 3 ? 402 : 200);
    });
    assert.equal(out.status, 200);
    assert.deepEqual(seen, ["crew-k", "crew-k", "pers-k"]);
    assert.equal(calls.length, 2, "one fetch, one resync, no more");
  }
  // a third 402 after the switch is final
  {
    resetCredits();
    const both = { data: { crew: { key: "crew-k", remainingCents: 100 }, personal: { key: "pers-k", remainingCents: 500 } } };
    const { deps } = fake([both, both]);
    let sent = 0;
    await assert.rejects(guarded(deps, OR, true, async () => (sent++, res(402))), { message: CREDITS_OUT_MESSAGE });
    assert.equal(sent, 3, "never a fourth send");
  }
  // crew 402 twice, no personal key: the new message
  {
    resetCredits();
    const { deps } = fake([{ data: { crew: { key: "crew-k", remainingCents: 100 } } }, { data: { crew: { key: "crew-k", remainingCents: 100 } } }]);
    let sent = 0;
    await assert.rejects(guarded(deps, OR, true, async () => (sent++, res(402))), { message: "You're out of Clowder credits. Buy more in Plan & billing." });
    assert.equal(sent, 2);
  }
  // using: crew while it has credits left, personal once it has none, crew when there is no personal key
  {
    resetCredits();
    const a = fake([{ data: { crew: { key: "crew-k", remainingCents: 0 }, personal: { key: "pers-k", remainingCents: 500 } } }]);
    assert.equal(await key(a.deps), "pers-k");
    assert.equal(secretFor(OR), "pers-k");
    resetCredits();
    const b = fake([{ data: { crew: { key: "crew-k", remainingCents: 0 } } }]);
    assert.equal(await key(b.deps), "crew-k");
    resetCredits();
    const c = fake([{ data: { crew: { key: "crew-k", remainingCents: 5 }, personal: { key: "pers-k", remainingCents: 500 } } }]);
    assert.equal(await key(c.deps), "crew-k");
  }
  // a personal-only user gets the personal key
  {
    resetCredits();
    const { deps } = fake([{ data: { personal: { key: "pers-k", remainingCents: 900 } } }]);
    assert.equal(await key(deps), "pers-k");
    assert.equal(secretFor(OR), "pers-k");
    assert.equal(secretFor("https://evil.com/x"), "vault:credits", "still only on openrouter.ai");
  }
  // a different user signing in never gets the old keys
  {
    resetCredits();
    const one = fake([{ data: { crew: { key: "A-crew", remainingCents: 0 }, personal: { key: "A-pers", remainingCents: 5 } } }]);
    assert.equal(await key(one.deps), "A-pers");
    who = "userB";
    const two = fake([{ data: { personal: { key: "B-pers", remainingCents: 5 } } }]);
    who = "userB";
    assert.equal(await key(two.deps), "B-pers");
    assert.equal(secretFor(OR), "B-pers");
    // and a reply with neither key is an error
    resetCredits();
    await assert.rejects(key(fake([{ data: { markup: 1.25 } }]).deps));
  }
  // falls back to personal; after 5 minutes the next request asks again and re-picks the crew
  {
    resetCredits();
    let t = 1_000_000;
    const { deps, calls } = fake([
      { data: { crew: { key: "crew-k", remainingCents: 0, headroomCents: 0 }, personal: { key: "pers-k", remainingCents: 500 } } },
      { data: { crew: { key: "crew-k", remainingCents: 1000, headroomCents: 500 }, personal: { key: "pers-k", remainingCents: 500 } } },
    ]);
    deps.now = () => t;
    assert.equal(await key(deps), "pers-k");
    t += PERSONAL_PICK_MS - 1;
    assert.equal(await key(deps), "pers-k", "still trusted just under 5 minutes");
    assert.equal(calls.length, 1);
    t += 1;
    assert.equal(await key(deps), "crew-k", "re-picked: the crew has credits again");
    assert.equal(calls.length, 2);
    t += PERSONAL_PICK_MS * 10;
    assert.equal(await key(deps), "crew-k", "a crew pick is kept");
    assert.equal(calls.length, 2);
  }
  // the switch to personal inside guarded also starts the 5 minutes
  {
    resetCredits();
    let t = 0;
    const both = (h: number) => ({ data: { crew: { key: "crew-k", remainingCents: 100, headroomCents: h }, personal: { key: "pers-k", remainingCents: 500 } } });
    const { deps, calls } = fake([both(100), both(100), both(100)]);
    deps.now = () => t;
    let sent = 0;
    t = 10 * PERSONAL_PICK_MS; // the crew pick is old by now, the switch must be fresh
    await guarded(deps, OR, true, async () => (sent++, res(sent < 3 ? 402 : 200)));
    assert.equal(secretFor(OR), "pers-k");
    assert.equal(await key(deps), "pers-k", "no refetch right after the switch");
    assert.equal(calls.length, 2);
    t += PERSONAL_PICK_MS;
    assert.equal(await key(deps), "crew-k");
    assert.equal(calls.length, 3);
  }
  // headroom decides: the pool has credits but this person's own crew key has none
  {
    resetCredits();
    const { deps } = fake([{ data: { crew: { key: "crew-k", remainingCents: 300, headroomCents: 0 }, personal: { key: "pers-k", remainingCents: 500 } } }]);
    assert.equal(await key(deps), "pers-k");
  }
  // a recovery that applied a payment drops the personal pick; one that applied nothing keeps it
  {
    resetCredits();
    const pick = { data: { crew: { key: "crew-k", remainingCents: 0, headroomCents: 0 }, personal: { key: "pers-k", remainingCents: 500 } } };
    const { deps, calls } = fake([pick, { data: { crew: { key: "crew-k", remainingCents: 1000, headroomCents: 1000 }, personal: { key: "pers-k", remainingCents: 500 } } }]);
    assert.equal(await key(deps), "pers-k");
    recovered(0);
    assert.equal(await key(deps), "pers-k");
    assert.equal(calls.length, 1);
    recovered(1);
    assert.equal(await key(deps), "crew-k");
    assert.equal(calls.length, 2);
  }
  // a status showing crew credits while on personal drops the pick
  {
    resetCredits();
    const { deps, calls } = fake([
      { data: { crew: { key: "crew-k", remainingCents: 0, headroomCents: 0 }, personal: { key: "pers-k", remainingCents: 500 } } },
      { data: { balanceCents: 2000, remainingCents: 1000, own: { balanceCents: 500, remainingCents: 500, spentCents: 0 } } },
      { data: { crew: { key: "crew-k", remainingCents: 1000, headroomCents: 1000 }, personal: { key: "pers-k", remainingCents: 500 } } },
    ]);
    assert.equal(await key(deps), "pers-k");
    await status(deps);
    assert.equal(await key(deps), "crew-k");
    assert.equal(calls.length, 3);
  }
  // status carries personal credits, and no crew figures when there is no crew
  {
    resetCredits();
    const { deps } = fake([{ data: { own: { balanceCents: 1000, remainingCents: 400, spentCents: 600 }, markup: 1.25 } }]);
    assert.deepEqual(await status(deps), { own: { balanceCents: 1000, remainingCents: 400, spentCents: 600 } });
  }
  console.log("credits.check ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
