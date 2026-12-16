// Run: npx esbuild src/host/escStop.check.ts --bundle --platform=node --outfile=node_modules/.cache/escStop.cjs && node node_modules/.cache/escStop.cjs
import assert from "node:assert/strict";
import { escStop } from "./escStop";

const log: string[] = [];
const deps = (ids: string[]) => ({
  stopWaiting: () => log.push("stopWaiting"),
  runIds: () => ids,
  cancel: (id: string) => log.push(`cancel ${id}`),
  notify: (n: number) => log.push(`notify ${n}`),
});
assert.equal(escStop(deps([])), 0);
assert.deepEqual(log, ["stopWaiting"]); // nobody on This PC: no toast
log.length = 0;
assert.equal(escStop(deps(["r1", "r2"])), 2);
assert.deepEqual(log, ["stopWaiting", "cancel r1", "cancel r2", "notify 2"]);
console.log("escStop checks passed");
