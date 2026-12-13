/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { changeSeats, checkout, cleanCheckout, cleanSeats, portal, recover, type BillingDeps } from "./billing";

type Reply = { data?: unknown; error?: unknown };

function fake(reply: Reply) {
  const calls: { name: string; body: unknown }[] = [];
  const opened: string[] = [];
  const d: BillingDeps = {
    client: () => ({
      functions: {
        invoke: async (name: string, opts: { body: unknown }) => {
          calls.push({ name, body: opts.body });
          return reply as never;
        },
      },
    }),
    openExternal: (url) => opened.push(url),
  };
  return { d, calls, opened };
}

async function main() {
  // checkout sends the item, never a price, and opens an https url
  {
    const f = fake({ data: { url: "https://pay.example.com/c/1" } });
    await checkout(f.d, { item: "crew_plan", seats: 3 });
    assert.deepEqual(f.calls, [{ name: "billing", body: { action: "checkout", item: "crew_plan", seats: 3 } }]);
    assert.deepEqual(f.opened, ["https://pay.example.com/c/1"]);
    const g = fake({ data: { url: "https://pay.example.com/c/2" } });
    await checkout(g.d, { item: "my_credits", pack: 25 });
    assert.deepEqual(g.calls[0]!.body, { action: "checkout", item: "my_credits", pack: 25 });
    await checkout(g.d, { item: "crew_credits", pack: 10 });
    assert.deepEqual(g.calls[1]!.body, { action: "checkout", item: "crew_credits", pack: 10 });
  }
  // a url that is not https is never opened
  for (const url of ["http://pay.example.com/x", "file:///c:/windows/system32/calc.exe", "javascript:alert(1)", "", undefined, 5]) {
    const f = fake({ data: { url } });
    await assert.rejects(checkout(f.d, { item: "crew_plan", seats: 2 }), { message: "Couldn't reach Clowder billing. Try again in a moment." });
    assert.deepEqual(f.opened, [], `not opened: ${String(url)}`);
  }
  // seats and the portal
  {
    const f = fake({ data: { ok: true } });
    await changeSeats(f.d, 4);
    assert.deepEqual(f.calls, [{ name: "billing", body: { action: "seats", seats: 4 } }]);
    const g = fake({ data: { url: "https://portal.example.com/p" } });
    await portal(g.d);
    assert.deepEqual(g.calls, [{ name: "billing", body: { action: "portal" } }]);
    assert.deepEqual(g.opened, ["https://portal.example.com/p"]);
    const h = fake({ data: { url: "http://portal.example.com/p" } });
    await assert.rejects(portal(h.d));
    assert.deepEqual(h.opened, []);
  }
  // the recover count passes through
  {
    const f = fake({ data: { applied: 2 } });
    assert.equal(await recover(f.d), 2);
    assert.deepEqual(f.calls, [{ name: "billing", body: { action: "status" } }]);
    assert.equal(await recover(fake({ data: { applied: 0 } }).d), 0);
    assert.equal(await recover(fake({ data: {} }).d), 0, "a missing count is none");
  }
  // the function's own message comes through, signed out and a network failure are readable
  {
    const err = { name: "FunctionsHttpError", message: "non-2xx", context: new Response(JSON.stringify({ error: "Only the captain can do that." }), { status: 403 }) };
    await assert.rejects(changeSeats(fake({ error: err }).d, 3), { message: "Only the captain can do that." });
    await assert.rejects(portal({ client: () => null, openExternal: () => undefined }), { message: "Sign in to manage billing." });
    await assert.rejects(recover(fake({ error: new Error("fetch failed") }).d), { message: "Couldn't reach Clowder billing. Try again in a moment." });
    const thrower: BillingDeps = { client: () => ({ functions: { invoke: async () => { throw new Error("offline"); } } }), openExternal: () => undefined };
    await assert.rejects(recover(thrower), { message: "Couldn't reach Clowder billing. Try again in a moment." });
  }
  // the page's request is cut down to a known item
  assert.deepEqual(cleanCheckout({ item: "crew_plan", seats: 3, price: 1 }), { item: "crew_plan", seats: 3 });
  assert.deepEqual(cleanCheckout({ item: "my_credits", pack: 25, price: 1 }), { item: "my_credits", pack: 25 });
  for (const bad of [null, {}, { item: "crew_plan" }, { item: "crew_plan", seats: 1 }, { item: "crew_plan", seats: 2.5 }, { item: "my_credits", pack: 50 }, { item: "x", pack: 10 }]) {
    assert.throws(() => cleanCheckout(bad));
  }
  assert.equal(cleanSeats(2), 2);
  assert.throws(() => cleanSeats("3"));
  console.log("billing.check ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
