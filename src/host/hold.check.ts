// Run: bash .superpowers/all.sh hold
// A held run (voice head start): reads that need no card go ahead; everything else waits for release or Stop.
import assert from "node:assert/strict";
import { createHold, gateStep, heldRefused, holdStep, type Hold } from "./hold";
import { ScreenLease } from "./screenLease";

const h = createHold(); const ac = new AbortController();
const w = h.wait(ac.signal); assert.equal(h.open, false); h.release(); assert.equal(await w, "open"); assert.equal(await h.wait(ac.signal), "open");
const h2 = createHold(); const ac2 = new AbortController(); const w2 = h2.wait(ac2.signal); ac2.abort(); assert.equal(await w2, "aborted");
const o = { open: false, verdict: "allow" as const, level: undefined, chief: true, leaseHolder: null, runId: "r1" };
assert.equal(holdStep({ ...o, key: "files.read" }), "go");
assert.equal(holdStep({ ...o, key: "computer.read", verdict: "ask" }), "go-brief"); // the Chief's voice thread: full by default
assert.equal(holdStep({ ...o, key: "computer.read", leaseHolder: "r2" }), "wait");
assert.equal(holdStep({ ...o, key: "computer.read", leaseHolder: "r1" }), "go-brief");
assert.equal(holdStep({ ...o, key: "computer.act" }), "wait");
assert.equal(holdStep({ ...o, key: "memory.write" }), "wait");
assert.equal(holdStep({ ...o, key: "something.new" }), "wait");
assert.equal(holdStep({ ...o, key: "files.read", verdict: "deny" }), "wait");
assert.equal(holdStep({ ...o, key: "files.read", verdict: "ask", level: "ask", chief: true }), "wait"); // would show a card
assert.equal(holdStep({ ...o, key: "files.read", verdict: "ask", level: "none" }), "wait");
assert.equal(holdStep({ ...o, open: true, key: "computer.act" }), "go");

// a held request for a CLI agent is refused (fail closed), a held one without an engine and any unheld one are not
assert.equal(heldRefused({ held: true, engine: { kind: "acp" } }), true);
assert.equal(heldRefused({ held: true }), false);
assert.equal(heldRefused({ engine: { kind: "acp" } }), false);

// an already-aborted signal: no wait at all; a release after abort still opens it for later steps
const h3 = createHold(); const ac3 = new AbortController(); ac3.abort();
assert.equal(await h3.wait(ac3.signal), "aborted");
h3.release(); assert.equal(h3.open, true);

// the gate at the top of guardStep, with a real screen lease (no idle timers)
const newLease = () => new ScreenLease({ setTimer: () => 0, clearTimer: () => undefined });
const tick = () => new Promise((r) => setTimeout(r, 10));
/** settled within a tick, or "pending" */
async function settle<T>(p: Promise<T>): Promise<T | "pending"> {
  return Promise.race([p, tick().then(() => "pending" as const)]);
}
const g = (hold: Hold | undefined, signal: AbortSignal, lease: ScreenLease, over: Partial<Parameters<typeof gateStep>[0]> = {}) =>
  gateStep({ hold, signal, key: "files.read", verdict: "allow", level: undefined, chief: true, voice: true, confirm: null, runId: "r1", lease, ...over });

{
  // no hold, or an open one: today's path
  const lease = newLease(); const sig = new AbortController().signal;
  assert.equal(await g(undefined, sig, lease, { key: "computer.act" }), "go");
  const open = createHold(); open.release();
  assert.equal(await g(open, sig, lease, { key: "computer.act" }), "go");
  assert.equal(lease.holder(), null);
}
{
  // an acting step waits (holding no screen) until release, then goes
  const lease = newLease(); const hold = createHold(); const sig = new AbortController().signal;
  const p = g(hold, sig, lease, { key: "computer.act" });
  assert.equal(await settle(p), "pending");
  assert.equal(lease.holder(), null);
  hold.release();
  assert.equal(await settle(p), "go");
}
{
  // an allowlisted read goes at once; an unknown key waits
  const lease = newLease(); const hold = createHold(); const sig = new AbortController().signal;
  assert.equal(await settle(g(hold, sig, lease, { key: "files.read" })), "go");
  assert.equal(await settle(g(hold, sig, lease, { key: "something.new" })), "pending");
  hold.release();
}
{
  // Stop while waiting: stopped
  const lease = newLease(); const hold = createHold(); const ac = new AbortController();
  const p = g(hold, ac.signal, lease, { key: "memory.write" });
  assert.equal(await settle(p), "pending");
  ac.abort();
  assert.equal(await settle(p), "stopped");
}
{
  // a held screen read: takes the free screen without waiting in line (go-brief); already ours: plain go
  const lease = newLease(); const hold = createHold(); const sig = new AbortController().signal;
  assert.equal(await settle(g(hold, sig, lease, { key: "computer.read" })), "go-brief");
  assert.equal(lease.holder(), "r1");
  assert.equal(await settle(g(hold, sig, lease, { key: "computer.read" })), "go");
  lease.release("r1");
  // another run has the screen: the read waits at the gate, not in the screen's line
  await lease.acquire("r2");
  const p = g(hold, sig, lease, { key: "computer.read" });
  assert.equal(await settle(p), "pending");
  assert.equal(lease.holder(), "r2");
  assert.deepEqual(lease.waiting(), []);
  hold.release();
  assert.equal(await settle(p), "go");
}
{
  // tryTake never waits in line: false while another run has the screen or someone is in line
  const lease = newLease();
  await lease.acquire("r2"); void lease.acquire("r3");
  assert.equal(lease.tryTake("r1"), false);
  assert.deepEqual(lease.waiting(), ["r3"]);
  lease.release("r2"); lease.release("r3");
  assert.equal(lease.tryTake("r1"), true);
  // giving a brief take back: refused while a screen step of the run is in progress, or for a run that hasn't the screen
  lease.begin("r1");
  assert.equal(lease.releaseIfIdle("r1"), false);
  assert.equal(lease.holder(), "r1");
  lease.end("r1");
  assert.equal(lease.releaseIfIdle("r2"), false);
  assert.equal(lease.holder(), "r1");
  assert.equal(lease.releaseIfIdle("r1"), true);
  assert.equal(lease.holder(), null);
}
{
  // a read whose words always ask (an always-confirm category) waits during the hold
  const lease = newLease(); const hold = createHold(); const sig = new AbortController().signal;
  const p = g(hold, sig, lease, { key: "data.query", confirm: "delete" });
  assert.equal(await settle(p), "pending");
  hold.release();
  assert.equal(await settle(p), "go");
  // a typed (non-voice) run's category doesn't count
  assert.equal(await settle(g(createHold(), sig, lease, { key: "data.query", confirm: "delete", voice: false })), "go");
}
console.log("hold: ok");
