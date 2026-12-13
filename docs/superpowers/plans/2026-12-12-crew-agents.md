# Crew agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents shared by a paid crew whose setup, lessons and playbooks stay in sync for every crewmate, while memory, chats and personal settings stay on each computer.

**Architecture:** A migration adds `crew_agents` (shared setup stored as keyed paths with per-path versions) and `crew_agent_learned` (one row per lesson/playbook), RPC-only writes and a `crew_changes(since)` feed. The main process (`src/host/crewAgents.ts`) wraps the RPCs and syncs lessons/playbooks inside `learned.json`; a pure module (`src/lib/crewSetup.ts`) turns a bot into shared paths and applies pulled paths; the page (`src/state/crewAgents.ts`) drives polling, pushes setup edits and backs the screens.

**Tech Stack:** Supabase Postgres (pgTAP), supabase-js 2 in the Electron main process, React 19 page.

**Spec:** `docs/superpowers/specs/2026-12-12-crew-agents-design.md` (including "Builder's calls")

## Global Constraints

- Paid only: every read and RPC requires `private.my_paid_crew_id()` (member of a crew with `seats >= 2`).
- **Shared paths:** `name`, `from`, `to`, `role`, `instructions`, `thinking`, `checkBeforeDone`, `learning`, `skills.<itemId>` (`{ name, emoji, description, instructions }`), `commands.<itemId>` (`{ name, description, prompt }`), `disabledTools.<toolId>` (`true`). A path set to `null` is removed. Nothing else is ever sent.
- **Never sent / never overwritten:** modelId, backupModels, engine, memory, memoryUpkeep, memory files, threads, files, workingFolder, automations, budget, workplace, computerLabel, cloud/remote computer, ownBrowser, browserProfile, voice, speakReplies, pinned, hidden, lesson `uses`.
- **Versions:** one counter per crew; every write stamps the row's `version` and, in `field_edits`, each written path's `{ v, at, by_name }`. An edit carries `base[path]` = the version this computer last saw; the server skips a path whose current `v` > base and returns the skipped paths.
- **Local link** on the bot: `crewAgent?: { id: string; seen: Record<string, number>; skillItems: Record<string, string>; commandItems: Record<string, string>; paused?: boolean; editedBy?: { name: string; at: string } }` (`id` = crew agent uuid; `skillItems`: itemId → local skill id; `commandItems`: itemId → command name). The sharer's agent keeps its own local id; a received copy gets local id `crew-<uuid>` (same on all of a user's computers, so the user's own sync merges them). "Already have it" = any local bot whose `crewAgent.id` equals the row id.
- Lessons/playbooks of a crew agent carry `crewId` once synced. Caps: **150 lessons, 60 playbooks** per crew agent (server and local); crew agents never trim locally; full → refuse with **"This crew agent's lessons are full; remove one first."** (playbooks: **"This crew agent's playbooks are full; remove one first."**).
- Limit **50 live crew agents per crew** (54000 "Your crew has 50 shared agents; stop sharing one first."); `setup` under 200 KB.
- Polling on window focus and every **60 s**; setup edits pushed after a **1 s** debounce.
- Crew present but seats < 2 = **pause** (link kept, "Crew paused"); no crew, agent stopped, or removed = **break** (link dropped, private agent kept). "Removed just for me" ids live in `prefs.removedCrewAgents` (synced prefs).
- UI words: "Share with crew", "Stop sharing", "Remove just for me", "Crew", "Crew paused", "Shared with your crew · edited by <name>, <ago> ago", "<name> shared <agent> with the crew", "<name> changed this meanwhile". Never "team" for people.
- SQL: `security definer set search_path = ''`, revoked from `public, anon`; identity only from `auth.uid()`. Typecheck with `npm run typecheck` (never an emitting tsc). LF files. No new UI libraries or animation.
- Applying the migration to the live project needs the user.

## Review Focus

1. A crewmate edits instructions offline, another edits them online, the first comes back: the online edit stays; the first sees "changed this meanwhile". Tests in Task 1 (server skip) and Task 4 (toast).
2. A adds a skill while B removes a different one in the same minute: both survive. Tests in Task 1 and Task 3.
3. The same lesson learned on two computers at once: one crew row, each copy ends with one lesson. Tests in Task 1 and Task 2.
4. Crew drops to 1 seat then back to 2: no duplicate agents, sync resumes. Test in Task 4.
5. A crew agent disables an MCP tool this computer doesn't have: `disabledTools.<id>` stays on the server and this computer never pushes it as removed. Test in Task 3.

## Prerequisites

- Docker Desktop running (`supabase test db`).

---

### Task 1: Tables, RPCs and change feed

**Files:** Create `supabase/migrations/20261212150000_crew_agents.sql`; Test `supabase/tests/crew_agents_test.sql`

**Interfaces:**
- Consumes: `crews`, `crew_members`, `private.my_paid_crew_id()`.
- Produces:
  - `public.crew_agents(id uuid pk, crew_id → crews on delete cascade, created_by uuid, setup jsonb, field_edits jsonb, version bigint, deleted_at timestamptz, created_at, updated_at)`.
  - `public.crew_agent_learned(id uuid pk, crew_agent_id → crew_agents on delete cascade, kind text check in ('lesson','playbook'), body jsonb, norm text, added_by_name text, version bigint, deleted_at, updated_at)`, unique `(crew_agent_id, kind, norm) where deleted_at is null`. `norm`: lesson = lower(text) with whitespace collapsed and trimmed; playbook = lower(trim(name)).
  - RLS select only where the crew is `private.my_paid_crew_id()` (learned via its agent). No insert/update/delete grants.
  - `crew_agent_create(setup jsonb) → jsonb {id, version}`.
  - `crew_agent_edit(id uuid, patch jsonb, base jsonb) → jsonb {version, skipped text[]}`; patch keys outside the shared paths → 22023.
  - `crew_agent_stop(id uuid)`: creator or captain only (else 42501); sets `deleted_at`, bumps version.
  - `crew_learned_add(crew_agent_id uuid, kind text, body jsonb) → jsonb {id, version}`: an existing live `norm` returns that row; caps → 54000 with the exact messages.
  - `crew_learned_edit(id uuid, body jsonb) → bigint`; `crew_learned_delete(id uuid) → bigint`.
  - `crew_changes(since bigint) → jsonb {version, agents, learned}`: the caller's paid crew rows with `version > since`, tombstones included; `version` = the crew's current counter.
  - Missing, stopped or other-crew id → P0002 "This crew agent isn't shared any more."

- [ ] **Step 1: Write the failing pgTAP tests** (identity switching as in `crew_library_test.sql`; captain C, crewmate M, outsider O; crew seats 2):
  - C creates `{"name":"R","instructions":"v1","skills.k1":{…}}` → M's `crew_changes(0)` returns it; O's returns no agents; with seats set to 0, M's returns none.
  - M edits `instructions` with the current base → applied; C then edits `instructions` with the old base → `skipped = {instructions}`, value stays M's, `field_edits->'instructions'->>'by_name'` is M's name.
  - Patch key `modelId` → 22023. C adds `skills.k2` while M sets `skills.k1` to null, each with its own base → both applied.
  - Lesson "Use metric units." by C and " use  METRIC units. " by M → same id. 151st live lesson → 54000 with the lessons message; 61st playbook → the playbooks message. 51st live crew agent → 54000.
  - After one learned delete, `crew_changes(v)` returns only that tombstone. Stop by M (not creator) → 42501; by C → tombstone; edit after stop → P0002.
  - M leaves the crew → `crew_changes(0)` returns no agents.
- [ ] **Step 2:** `supabase test db` → new file fails.
- [ ] **Step 3:** Write the migration.
- [ ] **Step 4:** `supabase db reset && supabase test db` → all files pass.
- [ ] **Step 5:** Commit "Crew agents: tables, RPCs and change feed".

### Task 2: Main-process API and lesson sync

**Files:** Create `src/host/crewAgents.ts`, `src/host/crewAgents.check.ts`; Modify `src/host/learning.ts`, `src/host/index.ts`, `electron/preload.cjs`, `src/desktop.d.ts`

**Interfaces:**
- Consumes: Task 1 RPCs.
- Produces:
  - `export interface CrewAgentRow { id: string; setup: Record<string, unknown>; field_edits: Record<string, { v: number; at: string; by_name: string }>; version: number; deleted_at: string | null; created_by: string }`.
  - `crewAgents.ts` (deps `{ client, me, userData }`): `create(deps, setup) → Promise<{ id: string; version: number }>`; `edit(deps, id, patch, base) → Promise<{ version: number; skipped: string[] }>`; `stop(deps, id) → Promise<void>`; `poll(deps, links: Record<string, string>) → Promise<{ version: number; agents: CrewAgentRow[] } | null>` (`links`: local bot id → crew agent id; null when signed out or not paid). `poll` saves `links` to `userData/crew-sync.json`, pushes lessons/playbooks without `crewId` on linked bots (stamping `crewId`), sends pending deletes/edits, pulls `crew_changes(since)`, applies learned rows (add missing by `crewId`, update edited, remove tombstoned), and stores `since` per user in the same file.
  - `learning.ts`: `Lesson`/`Playbook` get `crewId?: string`; `isCrewBot(botId)` reads the saved links; for crew bots `store` never trims and `addLesson`/`savePlaybook` refuse at the caps with the exact messages; `remove`/`editPlaybook` on an item with `crewId` queue it in `userData/crew-pending.json` (`{ deletes: string[]; edits: Record<string, unknown> }`).
  - IPC `crewAgents:create|edit|stop|poll`; preload `window.desktop.crewAgents.{create, edit, stop, poll}`.

- [ ] **Step 1: Write `crewAgents.check.ts`** (fake client, temp userData): poll pushes 2 unsynced lessons once (second poll pushes none) and stamps `crewId`; a pulled lesson lands on the right linked bot without touching its other lessons; a pulled tombstone removes the matching lesson; a pulled edited playbook updates in place; a local delete of a synced lesson is sent next poll and cleared from pending; `since` is saved per user and reused; an rpc error leaves the lesson unsynced for the next poll; `addLesson` on a crew bot holding 150 lessons returns the lessons message and stores nothing; a non-crew bot still trims as before.
- [ ] **Step 2:** Run it → fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** This check, `library.check`, `crew.check` and `npm run typecheck` pass.
- [ ] **Step 5:** Commit "Crew agents: main-process API and lesson sync".

### Task 3: Setup paths and merge (pure)

**Files:** Create `src/lib/crewSetup.ts`, `src/lib/crewSetup.check.ts`; Modify `src/types.ts` (`Bot.crewAgent`, `Prefs.removedCrewAgents?: string[]`), `duplicateBot` in `src/state/actions.ts` (drop `crewAgent`)

**Interfaces:**
- Consumes: sanitising helpers from `src/lib/agentImport.ts` (`readSetup`) for incoming values; `CrewAgentRow` (Task 2).
- Produces:
  - `toPaths(bot: Bot, skills: Skill[], link: Bot["crewAgent"], newItemId: () => string): { paths: Record<string, unknown>; link: NonNullable<Bot["crewAgent"]> }` (gives item ids to skills/commands not yet linked).
  - `diffPaths(before: Record<string, unknown>, after: Record<string, unknown>, keep: Set<string>): Record<string, unknown>` (changed paths; removed → `null`; never emits paths in `keep`).
  - `applyRow(state: Pick<AppState, "bots" | "skills" | "mcpServers" | "connections">, bot: Bot | null, row: CrewAgentRow, pending: Set<string>, newId: (prefix: string) => string): { bot: Bot; skills: Skill[] }`: builds `crew-<row.id>` or updates `bot`; skips `pending` paths; keeps every never-sent field; a `disabledTools.<id>` this computer can't offer is recorded in `link.seen` but not applied; changed skill text updates the linked local skill in place; updates `link.seen` and `link.editedBy` (newest `field_edits` entry).
  - `unknownTools(link, bot): Set<string>`: paths for the `keep` argument of `diffPaths`.

- [ ] **Step 1: Write `crewSetup.check.ts`:** `toPaths` → `applyRow` round-trips a bot (shared fields equal; modelId, workingFolder, voice untouched); pulled `instructions` in `pending` is skipped; a remote added skill and a remote removed skill both apply; changed skill text keeps the same local skill id and adds no skill; `disabledTools.mcp-x` (unknown here) is kept in `seen`, not applied, and `diffPaths` of the local before/after never emits `disabledTools.mcp-x: null`; `diffPaths` emits only changed paths; `duplicateBot` of a crew agent has no `crewAgent`.
- [ ] **Step 2:** Run it → fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Check and `npm run typecheck` pass.
- [ ] **Step 5:** Commit "Crew agents: setup paths and merge".

### Task 4: Page sync

**Files:** Create `src/state/crewAgents.ts`; Modify `src/state/sharing.ts` (poll on focus and every 60 s alongside the share watch; account change resets), `src/state/actions.ts` (`updateBot` calls `noteBotEdit`; `removeBot` of a linked bot adds to `prefs.removedCrewAgents`); Test: extend `src/lib/crewSetup.check.ts`

**Interfaces:**
- Consumes: Tasks 2–3; `useCrewPlan` / `my_plan`.
- Produces: `shareWithCrew(botId): Promise<boolean>` (creates the row, links the existing bot in place); `stopSharing(botId): Promise<boolean>`; `removeJustForMe(botId): void`; `pollCrewAgents(): Promise<void>` (pause vs break from `my_plan`; new rows not in `removedCrewAgents` and not already linked → create with toast "<name> shared <agent> with the crew"; tombstones → drop link; others → `applyRow`); `noteBotEdit(botId, before: Bot, after: Bot): void` (1 s debounce, `edit` with `base` = `link.seen`; skipped paths → toast "<name> changed this meanwhile" once, then the next poll brings the newer value).

- [ ] **Step 1: Add tests** with a fake `window.desktop`: seats 2 → agent created once (second poll, no duplicate); seats 1 → link kept, `paused: true`, nothing pushed; seats 2 again → `paused` cleared, no duplicate; no crew → link dropped, agent kept; an id in `removedCrewAgents` → not recreated; a stale edit's skipped path → one toast.
- [ ] **Step 2:** Run → fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks and `npm run typecheck` pass.
- [ ] **Step 5:** Commit "Crew agents: page sync".

### Task 5: Screens

**Files:** Modify `src/components/AgentEditor.tsx` (switch, status line, Stop sharing), `src/components/Sidebar.tsx` (Crew / Crew paused badge), the agent delete confirm (where `removeBot` is confirmed)

- [ ] **Step 1:** Build: "Share with crew" switch (paid crew only, hidden otherwise); on a crew agent "Shared with your crew · edited by <name>, <ago> ago"; "Stop sharing" for creator or captain with confirm "Everyone keeps a private copy as it is now."; deleting a crew agent offers "Remove just for me" (plus "Stop sharing" for creator/captain).
- [ ] **Step 2:** `npm run typecheck` passes.
- [ ] **Step 3:** Browser check with stubs: paid vs unpaid, creator vs crewmate, paused badge, long agent and crewmate names, narrow sidebar.
- [ ] **Step 4:** Commit "Crew agents: screens".

### Task 6: Go live (needs the user)

- [ ] Give the user the migration SQL to run in the dashboard; probe the RPCs (anon → 42501).
- [ ] Local two-user end-to-end script (as for the library): share, edit both ways, stale edit skipped, lessons both ways with dedupe, pause/resume, stop, leave.
- [ ] Docs: `docs/features.md`, `docs/code-map.md`, `docs/todo.md` item 1.3. Merge and push on the user's word.
