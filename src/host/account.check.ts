// Run: bash .superpowers/all.sh account
// A failed or throwing code exchange must not lose the PKCE verifier (Supabase deletes it on failure), so the real
// sign-in reply after a junk one still works. A good exchange leaves storage as the exchange left it.
import assert from "node:assert/strict";
import { keepVerifier } from "./account";

async function main() {
  const key = "sb-x-auth-token-code-verifier";
  let saves = 0;
  const persist = () => saves++;

  // fails: verifier put back
  const a: Record<string, string> = { [key]: "v1/s", other: "o" };
  const r = await keepVerifier(a, persist, async () => (delete a[key], { error: "bad code" }), (x) => !x.error);
  assert.equal(r.error, "bad code");
  assert.equal(a[key], "v1/s");
  assert.equal(saves, 1);

  // throws: verifier put back, error passed on
  const b: Record<string, string> = { [key]: "v2/s" };
  await assert.rejects(keepVerifier(b, persist, async () => { delete b[key]; throw new Error("network"); }, () => true), /network/);
  assert.equal(b[key], "v2/s");
  assert.equal(saves, 2);

  // works: nothing put back
  const c: Record<string, string> = { [key]: "v3/s" };
  await keepVerifier(c, persist, async () => (delete c[key], { error: null }), (x) => !x.error);
  assert.equal(c[key], undefined);
  assert.equal(saves, 2);
  console.log("account: ok");
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
