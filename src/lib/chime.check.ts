// Run: npx esbuild src/lib/chime.check.ts --bundle --platform=node --outfile=node_modules/.cache/chime.cjs && node node_modules/.cache/chime.cjs
import assert from "node:assert/strict";
import { CHIME_RATE, chime } from "./chime";

const peak = (a: Float32Array) => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const crossings = (a: Float32Array) => a.reduce((n, x, i) => n + (i && x >= 0 !== a[i - 1]! >= 0 ? 1 : 0), 0) / a.length;
for (const kind of ["wake", "turn"] as const) {
  const c = chime(kind);
  assert.ok(c.length / CHIME_RATE < 0.2 && c.length / CHIME_RATE > 0.08, kind);
  assert.ok(peak(c) <= 0.2 && peak(c) > 0.05, kind);
  assert.ok(Math.abs(c[0]!) < 1e-3 && Math.abs(c.at(-1)!) < 1e-3, `${kind} starts and ends silent`);
}
assert.ok(crossings(chime("turn")) < crossings(chime("wake")), "the reply window's chime is lower");
console.log("chime checks passed");
