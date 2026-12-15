/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { handleContact, LIMIT_PER_HOUR, type ContactDeps } from "./logic.ts";

function fakes(recent = 0, emailOk: boolean | "throw" = true) {
  const saved: unknown[] = [];
  const emailed: string[] = [];
  const deps: ContactDeps = {
    recentFrom: async () => recent,
    save: async (m) => { saved.push(m); return "id-1"; },
    markEmailed: async (id) => { emailed.push(id); },
    email: async () => { if (emailOk === "throw") throw new Error("down"); return emailOk; },
    now: () => new Date("2026-12-15T09:00:00Z"),
  };
  return { deps, saved, emailed };
}

const good = { name: " Ada ", email: "ada@example.com", message: "Hello there" };

(async () => {
  let f = fakes();
  let out = await handleContact(good, "h", f.deps);
  assert.equal(out.status, 200);
  assert.deepEqual(f.saved[0], { name: "Ada", email: "ada@example.com", message: "Hello there", ipHash: "h" });
  assert.deepEqual(f.emailed, ["id-1"]);

  f = fakes();
  out = await handleContact({ ...good, company: "spam inc" }, "h", f.deps);
  assert.equal(out.status, 200);
  assert.equal(f.saved.length, 0, "trap field stores nothing");

  for (const [bad, field] of [[{ ...good, name: "" }, "name"], [{ ...good, email: "nope" }, "email"], [{ ...good, message: "  " }, "message"], [{ ...good, message: "x".repeat(5001) }, "message"]] as const) {
    f = fakes();
    out = await handleContact(bad, "h", f.deps);
    assert.equal(out.status, 400);
    assert.equal((out.body as { field?: string }).field, field);
    assert.equal(f.saved.length, 0);
  }

  f = fakes(LIMIT_PER_HOUR);
  out = await handleContact(good, "h", f.deps);
  assert.equal(out.status, 429);
  assert.equal(f.saved.length, 0);

  f = fakes(LIMIT_PER_HOUR);
  out = await handleContact(good, null, f.deps);
  assert.equal(out.status, 200, "no IP, no limit");

  f = fakes(0, "throw");
  out = await handleContact(good, "h", f.deps);
  assert.equal(out.status, 200, "a failed email still saves");
  assert.equal(f.saved.length, 1);
  assert.deepEqual(f.emailed, []);

  f = fakes(0, false);
  out = await handleContact(good, "h", f.deps);
  assert.deepEqual(f.emailed, []);

  f = fakes();
  f.deps.email = null;
  out = await handleContact(good, "h", f.deps);
  assert.equal(out.status, 200);

  console.log("contact logic: all checks pass");
})();
