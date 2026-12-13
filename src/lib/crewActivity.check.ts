/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import type { CrewEvent } from "./crew";
import { describeEvent } from "./crewActivity";

const ev = (kind: string, subject: string | null, detail: Record<string, unknown> = {}, actorName = "Maya"): CrewEvent => ({
  id: 1,
  at: "2026-12-12T10:00:00Z",
  actorId: "u1",
  actorName,
  kind,
  subject,
  detail,
});
const say = (...a: Parameters<typeof ev>) => describeEvent(ev(...a));

assert.equal(say("crew_created", "Night Owls"), "Maya created the crew Night Owls");
assert.equal(say("crew_renamed", null, { from: "A", to: "B" }), "Maya renamed the crew from A to B");
assert.equal(say("seats_changed", null, { from: 2, to: 3 }), "The crew went from 2 to 3 seats");
assert.equal(
  say("rules_changed", null, { from: { edit_agents: "anyone" }, to: { edit_agents: "owner" } }, "Anil"),
  "Anil changed the rules: who can change a crew agent → Whoever shared it and the captain",
);
assert.equal(
  say("rules_changed", null, { from: { share_outside: true, share_agents: "anyone" }, to: { share_outside: false, share_agents: "captain" } }),
  "Maya changed the rules: who can share agents with the crew → Captain only; crewmates can share agents outside the crew → Off",
);
assert.equal(say("rules_changed", null, {}), "Maya changed the rules");
assert.equal(say("invite_sent", "sam@x.com"), "Maya invited sam@x.com");
assert.equal(say("invite_revoked", "sam@x.com"), "Maya withdrew the invite to sam@x.com");
assert.equal(say("invite_accepted", "sam@x.com", {}, "Sam"), "Sam accepted the invite to join the crew");
assert.equal(say("invite_declined", "sam@x.com", {}, "Sam"), "Sam declined the invite to join the crew");
assert.equal(say("member_left", "sam@x.com", {}, "Sam"), "Sam left the crew");
assert.equal(say("member_removed", "sam@x.com", {}, "Anil"), "Anil removed sam@x.com from the crew");
assert.equal(say("agent_shared_with_crew", "Brody"), "Maya shared Brody with the crew");
assert.equal(say("crew_agent_changed", "Brody", { agent_id: "a", fields: ["instructions", "skills"] }), "Maya changed Brody: instructions, skills");
assert.equal(say("crew_agent_changed", "Brody", { agent_id: "a" }), "Maya changed Brody");
assert.equal(say("crew_agent_changed", "Brody", { agent_id: "a", fields: [] }), "Maya changed Brody");
assert.equal(say("crew_agent_stopped", "Brody"), "Maya stopped sharing Brody with the crew");
assert.equal(say("credits_added", null, { cents: 2000 }, "Anil"), "Clowder added $20.00 of credits");
assert.equal(say("credits_added", null, { cents: 1250 }), "Clowder added $12.50 of credits");
assert.equal(say("credits_added", null, {}), "Clowder added credits");
assert.equal(say("credits_added", null, { cents: 1000, source: "paddle" }), "$10.00 of credits were bought");
assert.equal(say("credits_added", null, { source: "paddle" }), "Credits were bought");
assert.equal(say("credits_refunded", null, { cents: 300 }), "A refund removed $3.00 of credits");
assert.equal(say("credits_refunded", null, {}), "A refund removed credits");
assert.equal(say("plan_started", null, {}), "The Crew plan started");
assert.equal(say("plan_ended", null, {}), "The Crew plan ended");
assert.equal(say("library_published", "Brody"), "Maya published Brody to the crew library");
assert.equal(say("library_updated", "Brody"), "Maya updated Brody in the crew library");
assert.equal(say("library_removed", "Brody"), "Maya removed Brody from the crew library");
assert.equal(say("agent_shared", "Brody", { to: "sam@x.com", crewmate: false }), "Maya shared Brody with sam@x.com (outside the crew)");
assert.equal(say("agent_shared", "Brody", { to: "ann@x.com", crewmate: true }), "Maya shared Brody with ann@x.com");
assert.equal(say("agent_shared", "Brody", {}), "Maya shared Brody");
assert.equal(say("brand_new_kind", null), "Maya did something");
// missing subjects never print "null"
assert.equal(say("agent_shared_with_crew", null), "Maya shared an agent with the crew");
assert.equal(say("member_removed", null, {}, "Anil"), "Anil removed someone from the crew");

console.log("crewActivity checks: ok");
