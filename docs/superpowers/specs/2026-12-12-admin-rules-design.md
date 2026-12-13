# Admin rules — design

Date: 2026-12-12. Paid feature 4 of the Crew plan (docs/todo.md). The user said "just dive in": every choice below is the builder's call unless marked otherwise.

## Intent

Let a crew's captain decide who in the crew may do the things that affect everyone: share agents with the crew, change shared agents, publish to the crew library, and send agents to people outside the crew. The crew agents design already deferred "who may edit a shared agent" to this step.

## Goals

- Four rules, set by the captain, enforced in the database so the app can't be used to get around them.
- Crewmates see which rules apply where it matters (a disabled control with a one-line reason), not only as an error after the fact.
- Defaults keep today's behaviour (everything allowed), so turning the feature on changes nothing until the captain changes a rule.

## Non-goals

- Rules about how someone uses their own app (allowed models, tools such as computer use or the browser, spending caps). Clowder runs on each crewmate's computer with their own keys, so only the app could enforce these and a determined crewmate could get around them. Possible later, labelled as app-side.
- Per-person or per-agent rules (roles beyond captain/crewmate).
- An audit log of rule changes (that's paid feature 5, the crew audit log).

## Anti-goals

- A rule that blocks learning: agents keep adding lessons and playbooks to crew agents whatever the rules say.
- A rule change that deletes or rewrites anyone's work: rules only refuse new actions.
- A crewmate's local edit to a crew agent silently diverging from the crew when they aren't allowed to change it.

## The rules

| Key | Rule | Options | Default |
|---|---|---|---|
| `share_agents` | Who can share agents with the crew (create a crew agent) | `anyone` / `captain` | `anyone` |
| `edit_agents` | Who can change a crew agent's setup (and stop sharing it) | `anyone` / `owner` (whoever shared it, and the captain) | `anyone` |
| `publish_library` | Who can publish to the crew library | `anyone` / `captain` | `anyone` |
| `share_outside` | Crewmates can share agents with people outside the crew | `true` / `false` | `true` |

- The captain is never limited by a rule.
- Rules apply only while the crew is on the Crew plan (`seats >= 2`). On a lapsed crew they are kept but not applied; only the captain can change them, and only while paid.
- `edit_agents = anyone` keeps today's stop rule (creator or captain stop). `owner` limits setup edits to the creator and the captain too.
- `share_outside = false` refuses a crewmate's (non-captain) share to anyone who isn't in their crew. Shares between crewmates are unaffected. The captain may still share outside.

## Approaches

1. **Rules column on `crews` + checks inside the existing RPCs/trigger (chosen).** A `rules jsonb` column (validated by a check function), a captain-only `set_crew_rules(rules jsonb)` RPC, `my_plan` returns `crew.rules`, and `crew_agent_create`, `crew_agent_edit`, `crew_agent_stop`, `library_begin_publish` and the `agent_shares` insert trigger each refuse with 42501 and a plain message. One place to read, enforced where the action happens.
2. A separate `crew_rules` table (one row per rule). More flexible for future rules, but more joins and RLS for four values; nothing needs per-rule history (the audit log is a later feature).
3. App-only checks. Rejected: a crewmate could get around them, and the whole point is the captain's control.

## Messages (exact)

- Share with crew refused: "Only the captain can share agents with this crew."
- Crew agent edit refused: "Only whoever shared this agent, or the captain, can change it."
- Library publish refused: "Only the captain can publish to the crew library."
- Outside share refused: "Your crew only allows sharing agents with crewmates."
- Rules changed by a non-captain: "Only the captain can change crew rules."

## Screens

- **Settings → Plan & billing → Crew section, captain view:** a "Crew rules" group with the four rules (two-option selects for the first three, a switch for the last), saved on change, using the existing Row/Switch components. Crewmates see the same group read-only ("Set by the captain").
- **Agent editor:** when `edit_agents = owner` and the user is neither creator nor captain, the shared fields of a crew agent are read-only with the line "Only whoever shared this agent, or the captain, can change it." Personal fields (model, folder, voice, budget…) stay editable. The "Share with crew" switch is hidden for crewmates when `share_agents = captain`.
- **Share window:** "Publish to crew library" disabled with the captain-only line when `publish_library = captain`; sending to a non-crewmate email shows "Your crew only allows sharing agents with crewmates." when `share_outside = false` (checked before upload; the database still refuses).

## Sync behaviour

- A crew agent edit refused by the rule (42501 with the edit message) drops the dirty paths and re-reads the agent from the server (resync), with one toast showing the message — the local copy goes back to the crew's version instead of diverging.

## Constraints

- Same SQL rules as before: `security definer set search_path = ''`, revoked from `public, anon`, identity from `auth.uid()`, pgTAP tests. A new migration; never edit applied ones.
- UI words: crew, captain, crewmate; never "team" for people. Reuse existing components; no new UI libraries or animation.
- Applying the migration to the live project needs the user.

## Left to the builder

- Exact layout of the rules group within the existing Crew section.
- Whether the share-window pre-check uses `my_plan` members or a small RPC.
