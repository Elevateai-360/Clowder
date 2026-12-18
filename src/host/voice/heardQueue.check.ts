// Run: bash .superpowers/all.sh heardQueue
import assert from "node:assert/strict";
import { InOrder, ByRequest } from "./heardQueue";

function later<T>() {
  let resolve!: (v: T) => void;
  const p = new Promise<T>((r) => (resolve = r));
  return { p, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

(async () => {
  // nothing waiting: a plain value is delivered at once, in the same call
  {
    const q = new InOrder();
    const got: string[] = [];
    q.add("open Notepad", (t) => got.push(t));
    assert.deepEqual(got, ["open Notepad"], "delivered synchronously when nothing is pending");
  }

  // the second request's cloud answer comes back first: still delivered second
  {
    const q = new InOrder();
    const got: string[] = [];
    const first = later<string>();
    const second = later<string>();
    q.add(first.p, (t) => got.push(t));
    q.add(second.p, (t) => got.push(t));
    second.resolve("second");
    await tick();
    assert.equal(got.length, 0, "the second waits for the first");
    first.resolve("first");
    await tick();
    assert.deepEqual(got, ["first", "second"], "heard order kept");
  }

  // a plain value behind a pending cloud answer waits its turn too
  {
    const q = new InOrder();
    const got: string[] = [];
    const first = later<string>();
    q.add(first.p, (t) => got.push(t));
    q.add("yes", (t) => got.push(t));
    assert.equal(got.length, 0, "not ahead of the pending one");
    first.resolve("open Notepad");
    await tick();
    assert.deepEqual(got, ["open Notepad", "yes"]);
    q.add("after", (t) => got.push(t));
    assert.deepEqual(got, ["open Notepad", "yes", "after"], "queue drained: synchronous again");
  }

  // a failed answer doesn't hold up the ones after it
  {
    const q = new InOrder();
    const got: string[] = [];
    const first = later<string>();
    q.add(first.p.then((): string => { throw new Error("boom"); }), (t) => got.push(t));
    q.add("next", (t) => got.push(t));
    first.resolve("x");
    await tick();
    await tick();
    assert.deepEqual(got, ["next"], "skipped the failure, kept going");
  }

  // cloud times belong to their own request, whatever order the timings are recorded in
  {
    const times = new ByRequest<{ ms: number }>();
    times.put(1000, { ms: 500 });
    times.put(2000, { ms: 700 });
    assert.deepEqual(times.take(2000), { ms: 700 }, "the second request's time");
    assert.equal(times.take(3000), undefined, "a request that used no cloud has no time");
    assert.deepEqual(times.take(1000), { ms: 500 }, "the first request's time, recorded later");
    assert.equal(times.take(1000), undefined, "taken once");
  }

  // old entries that were never recorded don't pile up
  {
    const times = new ByRequest<number>(3);
    for (let i = 1; i <= 5; i++) times.put(i, i);
    assert.equal(times.take(1), undefined, "oldest dropped");
    assert.equal(times.take(2), undefined);
    assert.equal(times.take(5), 5);
  }

  console.log("heardQueue checks passed");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
