/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { clientIp, ipAllowed, paddleIps } from "./ips.ts";

const list = ["34.232.58.13/32", "34.195.105.136/32", "10.0.0.0/8"];

assert.equal(clientIp("34.232.58.13, 10.1.1.1"), "34.232.58.13");
assert.equal(clientIp(" 1.2.3.4 "), "1.2.3.4");
assert.equal(clientIp(null), null);
assert.equal(clientIp(""), null);

assert.equal(ipAllowed("34.232.58.13", list), true);
assert.equal(ipAllowed("::ffff:34.195.105.136", list), true);
assert.equal(ipAllowed("34.232.58.14", list), false);
assert.equal(ipAllowed("10.200.3.4", list), true);
assert.equal(ipAllowed("11.0.0.1", list), false);
assert.equal(ipAllowed(null, list), false);
assert.equal(ipAllowed("not-an-ip", list), false);
assert.equal(ipAllowed("2001:db8::1", list), false);
assert.equal(ipAllowed("34.232.58.13", []), false);

(async () => {
let calls = 0;
const ok = (async () => {
  calls++;
  return new Response(JSON.stringify({ data: { ipv4_cidrs: ["1.1.1.1/32"] } }), { status: 200 });
}) as unknown as typeof fetch;
assert.deepEqual(await paddleIps("https://api.paddle.com", ok, 0), ["1.1.1.1/32"]);
await paddleIps("https://api.paddle.com", ok, 1000);
assert.equal(calls, 1, "cached within the hour");
await paddleIps("https://api.paddle.com", ok, 2 * 60 * 60 * 1000);
assert.equal(calls, 2, "refetched after the hour");

const bad = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
await assert.rejects(paddleIps("https://sandbox-api.paddle.com", bad, 0));

console.log("ips.check: ok");
})().catch((e) => { console.error(e); process.exit(1); });
