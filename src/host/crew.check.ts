/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CREW_RULE_DEFAULTS, canEditCrewAgent, canPublishLibrary, canShareOutside, canShareWithCrew, creditsAvailable, crewPrice, effectiveRules, type CrewPlan } from "../lib/crew";
import * as crew from "./crew";
import * as share from "./share";

type Reply = { data?: unknown; error?: { message: string; code?: string } | null; deletedRows?: unknown[] };
function fake(reply: Reply = { data: null, error: null }) {
  const calls: { name: string; args: unknown }[] = [];
  const deleted: string[] = [];
  const client = {
    rpc: async (name: string, args: unknown) => {
      calls.push({ name, args });
      return { data: reply.data ?? null, error: reply.error ?? null };
    },
    from: () => ({
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: "11111111-1111-1111-1111-111111111111" }, error: null }) }) }),
      delete: () => {
        deleted.push("delete");
        return { eq: () => ({ select: async () => ({ data: reply.deletedRows ?? [], error: null }) }) };
      },
    }),
    storage: { from: () => ({ upload: async () => ({ error: { message: "boom" } }) }) },
  };
  return { calls, deleted, d: { client: () => client as never } };
}

async function main() {
  assert.equal(await crew.plan({ client: () => null }), null);

  const p = { plan: "free", sharesLeft: 3, sharesPerMonth: 3, crew: null, invitesToMe: [] };
  const a = fake({ data: p });
  assert.deepEqual(await crew.plan(a.d), { ...p, ownCredits: false });
  assert.equal(a.calls[0].name, "my_plan");

  const b = fake();
  await crew.invite(b.d, " A@B.com ");
  assert.deepEqual(b.calls, [{ name: "invite_crewmate", args: { email: "a@b.com" } }]);
  const c = fake();
  await assert.rejects(crew.invite(c.d, "nope"), /That doesn't look like an email address\./);
  assert.equal(c.calls.length, 0);

  const e = fake({ error: { message: "fetch failed" } });
  await assert.rejects(crew.leave(e.d), /Couldn't reach Clowder's server\. Check your connection and try again\./);

  // rules: older servers send none or some; junk is ignored
  assert.deepEqual(effectiveRules({}), CREW_RULE_DEFAULTS);
  assert.deepEqual(effectiveRules(null), CREW_RULE_DEFAULTS);
  assert.deepEqual(effectiveRules({ share_outside: false, junk: 1, share_agents: "nobody" }), { ...CREW_RULE_DEFAULTS, share_outside: false });
  const pr = fake({ data: { plan: "crew", crew: { id: "c", seats: 3, role: "member", rules: { edit_agents: "owner" } } } });
  assert.deepEqual((await crew.plan(pr.d))!.crew!.rules, { ...CREW_RULE_DEFAULTS, edit_agents: "owner" });
  // the server's snake_case billing keys become the app's camelCase ones, and absent ones default safely
  assert.equal((await crew.plan(pr.d))!.ownCredits, false);
  assert.equal((await crew.plan(pr.d))!.crew!.billing, null);
  assert.equal((await crew.plan(pr.d))!.crew!.comped, false);
  const bp = fake({
    data: {
      plan: "crew",
      own_credits: true,
      crew: { id: "c", seats: 3, role: "owner", comped: true, billing: { status: "active", seats: 3, current_period_end: "2027-01-01T00:00:00Z", cancel_at_period_end: true } },
    },
  });
  const mapped = (await crew.plan(bp.d))!;
  assert.equal(mapped.ownCredits, true);
  assert.equal(mapped.crew!.comped, true);
  assert.deepEqual(mapped.crew!.billing, { status: "active", seats: 3, currentPeriodEnd: "2027-01-01T00:00:00Z", cancelAtPeriodEnd: true });
  const rs = fake({ data: { share_agents: "captain" } });
  assert.deepEqual(await crew.setRules(rs.d, { share_agents: "captain", junk: 1 }), { ...CREW_RULE_DEFAULTS, share_agents: "captain" });
  assert.deepEqual(rs.calls, [{ name: "set_crew_rules", args: { rules: { share_agents: "captain" } } }]);
  await assert.rejects(crew.setRules(fake().d, {}), /Pick a rule/);
  const re = fake({ error: { message: "Only the captain can change crew rules.", code: "42501" } });
  await assert.rejects(crew.setRules(re.d, { share_outside: false }));

  // activity: paging options go to the RPC, rows come back camelCased
  const row = { id: 7, at: "2026-12-12T10:00:00Z", actor_id: "u1", actor_name: "Maya", kind: "crew_renamed", subject: null, detail: { from: "A", to: "B" } };
  const ac = fake({ data: [row] });
  assert.deepEqual(await crew.activity(ac.d, { before: 9, member: "11111111-1111-1111-1111-111111111111", page: 20 }), [
    { id: 7, at: "2026-12-12T10:00:00Z", actorId: "u1", actorName: "Maya", kind: "crew_renamed", subject: null, detail: { from: "A", to: "B" } },
  ]);
  assert.deepEqual(ac.calls, [{ name: "crew_activity", args: { before: 9, member: "11111111-1111-1111-1111-111111111111", page: 20 } }]);
  const ad = fake({ data: [{ ...row, actor_id: null, detail: null }] });
  assert.deepEqual(await crew.activity(ad.d, {}), [{ id: 7, at: row.at, actorId: null, actorName: "Maya", kind: "crew_renamed", subject: null, detail: {} }]);
  assert.deepEqual(ad.calls, [{ name: "crew_activity", args: { before: null, member: null, page: 50 } }]);
  assert.deepEqual(await crew.activity(fake({ data: null }).d, undefined), []);
  await assert.rejects(crew.activity(fake().d, { member: "nope" }), /Unknown crewmate/);
  const ae = fake({ error: { message: "Only the captain can see crew activity.", code: "42501" } });
  await assert.rejects(crew.activity(ae.d, {}), /Only the captain can see crew activity\./);

  const strict = { share_agents: "captain", edit_agents: "owner", publish_library: "captain", share_outside: false } as const;
  const mk = (role: "owner" | "member", seats: number, rules: object = strict): CrewPlan =>
    ({ plan: "crew", sharesLeft: 3, sharesPerMonth: 3, crew: { id: "c", name: "C", role, seats, members: [], invites: [], rules }, invitesToMe: [] }) as never;
  const link = { createdBy: "u1" };
  for (const [name, p, want] of [
    ["captain", mk("owner", 3), true],
    ["lapsed", mk("member", 1), true],
    ["crewmate", mk("member", 3), false],
    ["defaults", mk("member", 3, {}), true],
  ] as const) {
    assert.equal(canShareWithCrew(p, "u2"), want, name);
    assert.equal(canPublishLibrary(p, "u2"), want, name);
    assert.equal(canShareOutside(p, "u2"), want, name);
    assert.equal(canEditCrewAgent(p, "u2", link), want, name);
  }
  assert.equal(canEditCrewAgent(mk("member", 3), "u1", link), true); // whoever shared it
  assert.equal(canEditCrewAgent(mk("member", 3), "u2", {}), false);
  for (const fn of [canShareWithCrew, canPublishLibrary, canShareOutside]) assert.equal(fn(null, "u1"), true);
  assert.equal(canEditCrewAgent(null, "u1", link), true);

  assert.equal(crewPrice(1), 0);
  assert.equal(creditsAvailable({ plan: "free", sharesLeft: 3, sharesPerMonth: 3, crew: null, invitesToMe: [], ownCredits: true }), true, "own credits alone are enough");
  assert.equal(creditsAvailable({ plan: "free", sharesLeft: 3, sharesPerMonth: 3, crew: null, invitesToMe: [], ownCredits: false }), false);
  assert.equal(creditsAvailable(null), false);
  assert.equal(crewPrice(2), 29);
  assert.equal(crewPrice(4), 43);

  assert.equal(share.isShareLimit({ code: "CL429" }), true);
  assert.equal(share.isShareLimit(new Error("x")), false);

  const f = fake();
  const sd = (client: () => never) => ({
    client,
    me: () => ({ id: "u1", email: "me@x.com", name: "Me" }),
    memoryDir: () => "",
    loadLearned: () => ({ lessons: [], playbooks: [] }),
    readFile: () => "",
    writeFile: () => {},
    rootFor: () => null,
    appVersion: "0",
  });
  const payload = {
    agent: { id: "b1", name: "Bot" },
    profile: {},
    skills: [],
    threads: [],
    automations: [],
    files: [],
  } as never;
  const sid = "11111111-1111-1111-1111-111111111111";
  await assert.rejects(share.send(sd(f.d.client) as never, payload, [], "x@y.com"), /Couldn't upload the agent/);
  assert.deepEqual(f.calls, [{ name: "discard_failed_share", args: { id: sid } }]);
  assert.deepEqual(f.deleted, []);

  // the server refuses the discard: the package may have landed
  const g = fake({ error: { message: "This share can't be discarded.", code: "42501" } });
  await assert.rejects(share.send(sd(g.d.client) as never, payload, [], "x@y.com"), {
    message: "The upload may have gone through. Check your sent shares before trying again.",
  });
  assert.deepEqual(g.deleted, []);

  // server without discard_failed_share yet: fall back to a plain delete
  const h = fake({ error: { message: "Could not find the function", code: "PGRST202" }, deletedRows: [{ id: sid }] });
  await assert.rejects(share.send(sd(h.d.client) as never, payload, [], "x@y.com"), /Couldn't upload the agent: boom/);
  assert.deepEqual(h.calls, [{ name: "discard_failed_share", args: { id: sid } }]);
  assert.deepEqual(h.deleted, ["delete"]);

  // ...and that delete removes nothing: refused
  const k = fake({ error: { message: "Could not find the function", code: "PGRST202" }, deletedRows: [] });
  await assert.rejects(share.send(sd(k.d.client) as never, payload, [], "x@y.com"), /The upload may have gone through/);
  assert.deepEqual(k.deleted, ["delete"]);

  // the discard fails some other way: plain message
  const m = fake({ error: { message: "fetch failed" } });
  await assert.rejects(share.send(sd(m.d.client) as never, payload, [], "x@y.com"), /Couldn't upload the agent: boom/);
  assert.deepEqual(m.deleted, []);

  // ...so it's retried later: still failing keeps it, going through clears it
  const r1 = fake({ error: { message: "fetch failed" } });
  await share.retryLeftovers(sd(r1.d.client) as never);
  assert.deepEqual(r1.calls, [{ name: "discard_failed_share", args: { id: sid } }]);
  const r2 = fake();
  await share.retryLeftovers(sd(r2.d.client) as never);
  assert.deepEqual(r2.calls, [{ name: "discard_failed_share", args: { id: sid } }]);
  const r3 = fake();
  await share.retryLeftovers(sd(r3.d.client) as never);
  assert.deepEqual(r3.calls, []);

  // kept on disk across restarts, only for the account that sent it, and retried before the next send
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crew-check-"));
  const onDisk = (client: () => never, id = "u1") => ({ ...sd(client), me: () => ({ id, email: "me@x.com", name: "Me" }), leftoversFile: path.join(dir, "left.json") });
  const s1 = fake({ error: { message: "fetch failed" } });
  await assert.rejects(share.send(onDisk(s1.d.client) as never, payload, [], "x@y.com"), /Couldn't upload the agent: boom/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "left.json"), "utf8"))[0].id, sid);
  const other = fake();
  await share.retryLeftovers(onDisk(other.d.client, "u2") as never);
  assert.deepEqual(other.calls, []);
  const s2 = fake();
  await assert.rejects(share.send(onDisk(s2.d.client) as never, payload, [], "x@y.com"), /Couldn't upload the agent: boom/);
  assert.deepEqual(s2.calls.map((c) => c.name), ["discard_failed_share", "discard_failed_share"]); // the old one, then this one
  assert.equal(fs.existsSync(path.join(dir, "left.json")), false);
  fs.rmSync(dir, { recursive: true, force: true });

  console.log("crew checks: ok");
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
