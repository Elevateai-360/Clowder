# Admin rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A crew's captain sets four crew rules (who shares agents with the crew, who changes crew agents, who publishes to the library, whether crewmates share outside the crew), enforced in the database and shown in the app.

**Architecture:** A new migration adds `crews.rules jsonb`, a captain-only `set_crew_rules` RPC, returns `crew.rules` from `my_plan`, and adds rule checks to `crew_agent_create`, `crew_agent_edit`, `library_begin_publish` and the `agent_shares` insert trigger through one helper. The host/page pass rules through the existing crew plan plumbing; screens read `useCrewPlan().crew.rules`.

**Tech Stack:** Supabase Postgres (pgTAP), supabase-js 2 in the Electron main process, React 19 page.

**Spec:** `docs/superpowers/specs/2026-12-12-admin-rules-design.md`

## Global Constraints

- Rules (key → values, default): `share_agents` → `"anyone" | "captain"` (`"anyone"`); `edit_agents` → `"anyone" | "owner"` (`"anyone"`); `publish_library` → `"anyone" | "captain"` (`"anyone"`); `share_outside` → `true | false` (`true`). Missing keys mean the default.
- The captain is never limited. Rules apply only while the crew has `seats >= 2`; on a lapsed crew they are stored but not applied. Only the captain sets rules, only while paid.
- Lessons and playbooks (`crew_learned_*`) are never limited by rules.
- Exact messages (all errcode 42501): "Only the captain can share agents with this crew." / "Only whoever shared this agent, or the captain, can change it." / "Only the captain can publish to the crew library." / "Your crew only allows sharing agents with crewmates." / "Only the captain can change crew rules."
- `set_crew_rules` with an unknown key or a bad value → 22023.
- SQL: new migration file (never edit applied migrations — crew_plan, crew_library, crew_agents are live); `create or replace` the changed functions keeping their signatures, grants and existing behaviour; `security definer set search_path = ''`, revoked from `public, anon`; identity from `auth.uid()`.
- UI words: crew, captain, crewmate; never "team" for people. Reuse existing components (`Row`, `Switch`, selects in SettingsPanel). No new UI libraries or animation.
- Typecheck with `npm run typecheck` (never an emitting tsc). LF files. Page code never imports `src/host`.
- Applying the migration to the live project needs the user.

## Review Focus

1. A crewmate edits a crew agent while `edit_agents = owner`: the server refuses, the page drops the dirty paths and resyncs so the local copy shows the crew's version (no endless retry, one toast). Test in Task 2.
2. Captain changes a rule while a crewmate's app is open with the old plan: the server still enforces the new rule; the app catches up on the next plan refresh. Test in Task 1 (server side).
3. Crew lapses (seats 1): rules not applied, set_crew_rules refused, everything else as before. Test in Task 1.
4. A crewmate shares with an email that belongs to a crewmate whose address differs only in case: allowed (uses the existing `private.crewmates` normalisation). Test in Task 1.
5. Rules jsonb from an older app (missing keys) reads as defaults on both sides. Tests in Task 1 and Task 2.

---

### Task 1: Rules column, RPC and enforcement

**Files:** Create `supabase/migrations/20261212180000_crew_rules.sql`; Test `supabase/tests/crew_rules_test.sql`

**Interfaces:**
- Produces: `public.crews.rules jsonb not null default '{}'`; `private.crew_rule(crew uuid, key text) → text` (returns the effective value as text, the default when missing, and the default when the crew has `seats < 2`); `public.set_crew_rules(rules jsonb) → jsonb` (captain only, paid only; merges into stored rules; returns the full effective rules); `my_plan()` gains `crew.rules` (effective values, all four keys).
- Enforcement: `crew_agent_create` (share_agents), `crew_agent_edit` (edit_agents: caller must be creator or captain when `owner`), `library_begin_publish` (publish_library), `private.agent_shares_before_insert` (share_outside: a non-captain crew member of a paid crew may only share to crewmates).

- [ ] **Step 1: Write the failing pgTAP tests** (identity switching as in `crew_agents_test.sql`; captain C, crewmates M1 and M2, outsider O; seats 3):
  - `my_plan()` for M1 returns `crew.rules` = `{"share_agents":"anyone","edit_agents":"anyone","publish_library":"anyone","share_outside":true}`.
  - M1 `set_crew_rules` → 42501 "Only the captain can change crew rules."; C with `{"share_agents":"nobody"}` → 22023; with `{"color":"red"}` → 22023.
  - C sets `share_agents = captain` → M1 `crew_agent_create` → 42501 exact message; C create succeeds.
  - C sets `edit_agents = owner`: M1 creates (before the share rule, or C relaxes it) then M2 `crew_agent_edit` → 42501 exact message; M1 (creator) and C edits succeed; M2 `crew_learned_add` on it still succeeds.
  - C sets `publish_library = captain` → M1 `library_begin_publish` → 42501 exact message; C succeeds.
  - C sets `share_outside = false` → M1 insert into `agent_shares` for O's email → 42501 exact message; for M2's email in different case → succeeds; C to O → succeeds.
  - Seats set to 1 → M1 create/publish/outside share no longer refused by rules (they fail or pass only for their own existing reasons); C `set_crew_rules` → 42501 (existing paid-crew message or the rules message — assert the code).
- [ ] **Step 2:** `supabase test db` → the new file fails.
- [ ] **Step 3:** Write the migration (`create or replace` each changed function from its latest definition, adding only the rule check).
- [ ] **Step 4:** `supabase db reset && supabase test db` → all files pass.
- [ ] **Step 5:** Commit "Admin rules: rules column, RPC and enforcement".

### Task 2: Rules in the app plumbing and sync

**Files:** Modify `src/host/crew.ts`, `src/host/index.ts`, `electron/preload.cjs`, `src/desktop.d.ts`, `src/lib/crew.ts` (types + `CREW_RULE_DEFAULTS` + `effectiveRules(raw)`), `src/state/crew.ts` (`setCrewRules`), `src/state/crewAgentsCore.ts`; Test `src/host/crew.check.ts`, `src/state/crewAgents.check.ts`

**Interfaces:**
- Consumes: Task 1 `set_crew_rules`, `my_plan().crew.rules`.
- Produces: `export interface CrewRules { share_agents: "anyone" | "captain"; edit_agents: "anyone" | "owner"; publish_library: "anyone" | "captain"; share_outside: boolean }` and `effectiveRules(raw: unknown): CrewRules` in `src/lib/crew.ts`; `CrewPlan.crew.rules: CrewRules`; IPC `crew:set-rules`, preload `window.desktop.crew.setRules(rules: Partial<CrewRules>)`; `setCrewRules(patch): Promise<boolean>` in `src/state/crew.ts` (via the existing `change` helper, so failures toast and the plan refreshes); `canShareWithCrew(plan, me)`, `canEditCrewAgent(plan, me, link)`, `canPublishLibrary(plan, me)`, `canShareOutside(plan, me)` pure helpers in `src/lib/crew.ts`.
- Sync: a crew agent `edit` refused with the edit message drops that agent's dirty/pending paths, sets resync, and toasts the message once.

- [ ] **Step 1: Tests:** `effectiveRules({})` = defaults; `effectiveRules({share_outside:false, junk:1})` keeps `share_outside:false`, ignores junk; the four `can*` helpers (captain always true; lapsed crew → true; each rule's restricted value → false for a crewmate, true for the creator where relevant); host `setRules` sends the patch and returns the plan; core: an edit refused with "Only whoever shared this agent, or the captain, can change it." clears dirty, triggers one resync poll, one toast, and the next poll applies the server value.
- [ ] **Step 2:** run → fails. **Step 3:** implement. **Step 4:** checks + `npm run typecheck` pass. **Step 5:** Commit "Admin rules: rules in the app and sync".

### Task 3: Screens

**Files:** Modify `src/components/SettingsPanel.tsx` (`CrewSection`: "Crew rules" group), `src/components/AgentEditor.tsx` + `src/components/CrewAgentBits.tsx` (read-only shared fields, hidden share switch), `src/components/ShareAgent.tsx` (publish disabled, outside-share pre-check)

- [ ] **Step 1:** Build per the spec's Screens section, using the Task 2 helpers. Rule labels: "Who can share agents with the crew" (Anyone in the crew / Captain only), "Who can change a crew agent" (Anyone in the crew / Whoever shared it and the captain), "Who can publish to the crew library" (Anyone in the crew / Captain only), "Crewmates can share agents outside the crew" (switch). Crewmates see the group read-only with "Set by the captain".
- [ ] **Step 2:** `npm run typecheck`. **Step 3:** Browser check with a stubbed `window.desktop` (captain vs crewmate, each rule on/off, lapsed crew). **Step 4:** Commit "Admin rules: screens".

### Task 4: Go live (needs the user)

- [ ] Give the user the migration to run; probe `set_crew_rules` as anon (42501); local end-to-end of each rule with two users; docs (`features.md`, `code-map.md`, `todo.md` item 4); merge and push on the user's word.
