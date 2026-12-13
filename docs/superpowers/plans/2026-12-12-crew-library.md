# Crew library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shelf of agents per paid crew: crewmates publish an agent once, anyone in the crew adds a copy any time, publishers put up new versions, and Update refreshes a copy's setup while keeping the crewmate's work.

**Architecture:** A new migration adds `crew_library` (read through RLS by members of a paid crew, changed only through `security definer` RPCs) and a private `crew-library` storage bucket with policy functions. `src/host/library.ts` publishes (begin → upload → finish), lists, opens and writes packages, reusing the share packer and writer from `src/host/share.ts`. A pure `planUpdate` in `src/lib/agentImport.ts` decides the merge. The page gets `src/state/library.ts`, a Crew library choice in the Share window, and a Crew library sheet in the sidebar's Tools.

**Tech Stack:** Supabase Postgres + Storage (pgTAP via `supabase test db`), supabase-js 2 in the Electron main process, React 19 page.

**Spec:** `docs/superpowers/specs/2026-12-12-crew-library-design.md`

## Global Constraints

- Paid only: every library read, RPC and storage rule requires the caller to be in a crew with `seats >= 2` (`private.is_paid_crew`). Listing and downloads stop the moment someone leaves or the crew stops paying; copies already added stay.
- Version 0 = never finished; visible only to its publisher; doesn't count toward the limit of **100 finished entries per crew**.
- New version number = `greatest(version, coalesce(pending_version, 0)) + 1`. Storage path `<crew_id>/<entry_id>/v<version>.json.gz`, bucket `crew-library`, private, 52428800 bytes per file, mime `application/gzip`, uploads never upsert.
- Library publishes never count toward the 3 free shares and never write `share_sends`.
- Update **replaces**: role, instructions, disabledTools, thinking, checkBeforeDone, learning, memory, memoryUpkeep, voice, speakReplies, from/to colours, subtitle, engine (known presets only; none = answers with the crewmate's own model). **Merges**: skills and commands (the library's previous set swapped for the new set; the crewmate's own kept). **Keeps**: name, modelId, backupModels, threads, memory files, files, workingFolder, automations, budget, workplace, computerLabel, cloud/remote computer, ownBrowser, browserProfile, pinned, hidden, mainThreadId. **Adds**: lessons (new text) and playbooks (new name) only.
- Packages go through the same `pack` + `scrub` and `MAX_PACKAGE` (45 MB) as shares.
- UI words: "Crew library", "Publish to crew library", "Publish update", "Add", "Added", "Update", "Update available", "Remove from library", "crewmate", "captain". Never "team" for people.
- Identity in SQL only from `auth.uid()`; every function `security definer set search_path = ''`, revoked from `public, anon`; helpers called inside RLS/storage policies need `grant execute ... to authenticated` (as `private.is_failed_upload` does).
- No new UI libraries or animation; follow the existing Sheet/Settings/Inbox styles.
- Typecheck with `npm run typecheck` (`--noEmit`); never run an emitting `tsc`. Files are LF.
- Applying the migration to the live project (`qutiabcfujyjfuewkqjh`) needs the user's go-ahead.

## Review Focus

1. A crewmate who left (or whose crew dropped to seats < 2) still has the entry id and calls storage download directly: refused. Test in Task 1.
2. Two publishes of a new version of the same entry at once: each gets a distinct version number and only a finished upload becomes current (row lock in begin). Test in Task 1.
3. Updating a copy whose crewmate added their own skill and their own `/command`: both survive; the library ones are swapped. Test in Task 3.
4. A package with a skill identical to one already in the workspace: reused, not duplicated, on Add and on Update. Test in Task 3.
5. Publish update for an entry the captain removed meanwhile: the app publishes a new entry and re-stamps the agent, no error shown. Test in Task 2.

## Prerequisites

- Docker Desktop running (`supabase start` for `supabase test db`).

---

### Task 1: Library table, RPCs and storage rules

**Files:**
- Create: `supabase/migrations/20261212120000_crew_library.sql`
- Test: `supabase/tests/crew_library_test.sql`

**Interfaces:**
- Consumes: `public.crews`, `public.crew_members`, `private.my_crew_id()`, `private.is_paid_crew(uuid)` from `20261212090000_crew_plan.sql`.
- Produces:
  - `public.crew_library(id uuid pk default gen_random_uuid(), crew_id uuid not null → crews on delete cascade, publisher_id uuid not null → auth.users on delete cascade, publisher_email text not null, publisher_name text, agent_name text (1..80 chars), summary jsonb (object, < 8192 bytes), size_bytes bigint (0..52428800), version int not null default 0 (>= 0), pending_version int, pending_agent_name text, pending_summary jsonb, pending_size_bytes bigint, created_at, updated_at)`, index on `(crew_id, updated_at desc)`. For a version-0 row, `agent_name`/`summary`/`size_bytes` hold the pending values.
  - RLS select only (grant `select` to `authenticated`): `crew_id = private.my_crew_id() and private.is_paid_crew(crew_id) and (version > 0 or publisher_id = auth.uid())`. No insert/update/delete grants.
  - `public.library_begin_publish(entry uuid, agent_name text, summary jsonb, size_bytes bigint) → jsonb {"id": uuid, "version": int}`. `entry` null = new row stamped with the caller's email/name from `auth.users`. Existing entry: `select ... for update`; caller must be its publisher, else 42501 "Only the crewmate who published this agent can update it."; missing entry (or another crew's): errcode `P0002` "This agent isn't in the crew library any more." Sets the pending columns.
  - `public.library_finish_publish(entry uuid, version int) → void`: caller is publisher, `version = pending_version`, object `<crew>/<entry>/v<version>.json.gz` exists in `storage.objects`; for a first finish, refuses with "The crew library is full (100 agents)." when the crew already has 100 finished entries; copies the pending columns into `version`, `agent_name`, `summary`, `size_bytes`, sets `updated_at = now()`, clears the pending columns.
  - `public.library_remove(entry uuid) → void`: publisher or captain of that crew; deletes the row.
  - Bucket `crew-library` and storage policies backed by `private.library_can_upload(crew text, entry text, file text)`, `private.library_can_read(crew text, entry text, file text)`, `private.library_can_delete(crew text, entry text, file text) → boolean`. Upload: publisher, `file = 'v' || pending_version || '.json.gz'`, crew paid and caller in it. Read: member of the paid crew, version > 0, `file = 'v' || version || '.json.gz'`. Delete: publisher or captain for a non-current file; any member of that crew when the row is gone.

- [ ] **Step 1: Write the failing pgTAP tests** in `supabase/tests/crew_library_test.sql`, same identity switching as `crew_plan_test.sql`. Users: captain C, crewmate M, outsider O; crew with seats 2. Assertions:
  - M `library_begin_publish(null, 'Researcher', '{}', 10)` → version 1; C selects `crew_library` → 0 rows (unfinished); M → 1 row.
  - M `library_finish_publish` before an upload → throws; M inserts the object `<crew>/<entry>/v1.json.gz` into `storage.objects` (policy check) → ok; finish → C sees 1 row with version 1.
  - O selects → 0 rows; O inserts `<crew>/<entry>/v2.json.gz` → refused; O reads v1 → refused.
  - C `library_begin_publish(<entry>, ...)` → throws 42501.
  - M begins twice without finishing → versions 2 then 3; uploading `v2.json.gz` → refused (pending is 3).
  - M reads `v1` ok; M deletes `v1` (current) → refused; after finishing v3, deleting `v1` → allowed.
  - As postgres `update crews set seats = 0` → M selects 0 rows and reading the current file is refused; set back to 2.
  - M `leave_crew()` → M's read refused, selects 0 rows; C still sees the entry.
  - C `library_remove(<entry>)` → row gone; C deletes the remaining file → allowed.
  - `library_begin_publish(<removed entry>, ...)` → SQLSTATE `P0002`.
  - Seed 100 finished entries as postgres; the first finish of entry 101 → throws "The crew library is full (100 agents)."
- [ ] **Step 2: Run** `supabase test db` → the new file fails (functions missing).
- [ ] **Step 3: Write the migration** to the interfaces above.
- [ ] **Step 4: Run** `supabase db reset && supabase test db` → all three test files pass.
- [ ] **Step 5: Commit** `git add supabase && git commit -m "Crew library: table, RPCs and storage rules"`.

### Task 2: Main-process library API

**Files:**
- Modify: `src/host/share.ts` (export reusable pieces; behaviour unchanged)
- Create: `src/host/library.ts`, `src/host/library.check.ts`
- Modify: `src/host/learning.ts` (add `mergeShared`), `src/host/index.ts`, `electron/preload.cjs`, `src/desktop.d.ts`

**Interfaces:**
- Consumes: Task 1 RPCs and bucket.
- Produces:
  - From `share.ts` (pulled out of `open`/`writeLocal`, which now call them): `export function unpack(gz: Buffer): AgentSnapshot` (gunzip cap + format/version checks, same errors), `export function previewOf(snapshot: AgentSnapshot): OpenedShare["snapshot"]`, `export function writeSnapshot(deps: ShareDeps, snapshot: AgentSnapshot, newBotId: string): LocalWriteResult`. `pack` is already exported.
  - `learning.ts`: `export function mergeShared(botId: string, lessons: unknown[], playbooks: unknown[]): { lessons: number; playbooks: number }`: adds lessons whose trimmed, lowercased text isn't present and playbooks whose name isn't present (same field sanitising as `writeSnapshot`, `source: "crew library"`), saved through the module's `store`; returns how many were added.
  - `library.ts` (deps = `ShareDeps`):
    - `export interface LibraryEntry { id: string; crew_id: string; publisher_id: string; publisher_email: string; publisher_name: string | null; agent_name: string; summary: ShareSummary; size_bytes: number; version: number; updated_at: string }`
    - `list(deps): Promise<LibraryEntry[]>`: only `version > 0`, newest first; `[]` when signed out.
    - `publish(deps, payload: AgentPayload, parts: unknown, entryId: string | null): Promise<{ id: string; version: number }>`: begin → upload `v<version>` (`upsert: false`) → finish → best-effort remove the entry folder's other files. A begin for a given `entryId` failing with `P0002` retries once with `null`. Upload failure throws `friendly("Couldn't upload the agent: …")` and never calls finish.
    - `open(deps, entryId: string): Promise<OpenedShare>`: downloads the current version, keeps the full snapshot in memory keyed by entry id, returns `{ snapshot: previewOf(snapshot) }` (it carries `agent`, `skills`, `teammates`, `from`, which is all `planUpdate` needs).
    - `writeLocal(deps, entryId: string, newBotId: string): LocalWriteResult` (Add), via `writeSnapshot`, then forgets the snapshot.
    - `mergeLearned(deps, entryId: string, botId: string): { lessons: number; playbooks: number }` (Update), via `learning.mergeShared`, then forgets the snapshot.
    - `remove(deps, entryId: string): Promise<void>`: RPC, then best-effort remove the folder's files.
  - IPC `library:list|publish|open|write-local|merge-learned|remove`; preload `window.desktop.library.{list, publish, open, writeLocal, mergeLearned, remove}`; types in `desktop.d.ts`.

- [ ] **Step 1: Write `src/host/library.check.ts`** (bundled and run like `crew.check.ts`) with a fake client recording calls. Assertions:
  - `list` signed out → `[]`.
  - `publish` new: calls `library_begin_publish` with `entry: null`, uploads to `<crew>/<id>/v1.json.gz` with `upsert: false`, then `library_finish_publish({ entry: id, version: 1 })`; returns `{ id, version: 1 }`.
  - `publish` with an `entryId` whose begin errors `{ code: "P0002" }` → a second begin with `entry: null`; returns the new id.
  - Upload error → rejects `/Couldn't upload the agent/`; finish never called.
  - `mergeShared` on a temp memory dir: existing lesson "Use metric units." + incoming "use metric units. " and "Cite sources." → adds 1 lesson; an incoming playbook with an existing name is skipped.
- [ ] **Step 2: Run** the check → fails (module missing).
- [ ] **Step 3: Implement** the interfaces above; `crew.check.ts` must still pass unchanged.
- [ ] **Step 4: Run** both checks and `npm run typecheck` → pass.
- [ ] **Step 5: Commit** `git commit -m "Crew library: main-process API"`.

### Task 3: The update merge (`planUpdate`)

**Files:**
- Modify: `src/types.ts` (Bot gets `library?: { entryId: string; version: number; skillIds: string[]; commands: string[] }` for a copy, and `libraryEntry?: string` for the publisher's own agent), `src/lib/agentImport.ts`
- Create: `src/lib/libraryUpdate.check.ts`

**Interfaces:**
- Consumes: `planImport`'s sanitising (extract a shared helper used by both; don't copy).
- Produces:
  - `export function planUpdate(state: Pick<AppState, "bots" | "skills" | "connections" | "prefs" | "mcpServers">, bot: Bot, snapshot: unknown, entryId: string, version: number, newId: (prefix: string) => string): { bot: Bot; newSkills: Skill[]; notes: string[] }`.
  - `planImport`'s result also gets `skillIds: string[]` and `commandNames: string[]` (the skills it created or reused, the commands it kept), so Add can stamp `library`.

- [ ] **Step 1: Write `src/lib/libraryUpdate.check.ts`**: a bot with `library: { entryId: "e1", version: 1, skillIds: ["s-lib"], commands: ["brief"] }`, its own skill `s-mine`, own command `mine`, a custom name, model, workingFolder, budget and threads. Snapshot v2 with new instructions and role, skill "Summarise" identical to `s-ws` already in `state.skills`, command `brief2`, and an unknown engine preset. Assertions:
  - instructions and role replaced; name, modelId, backupModels, workingFolder, budget, workplace unchanged.
  - `skills` = `["s-mine", "s-ws"]`; `newSkills` = `[]`.
  - command names = `["mine", "brief2"]`.
  - `engine` undefined, and a note says it answers with your own model.
  - `library` = `{ entryId: "e1", version: 2, skillIds: ["s-ws"], commands: ["brief2"] }`.
  - `planImport` of a fixed snapshot gives the same `bot` fields as before the refactor (literal expected values), plus `skillIds` and `commandNames`.
- [ ] **Step 2: Run** the check → fails.
- [ ] **Step 3: Implement** the shared helper and `planUpdate`.
- [ ] **Step 4: Run** the check and `npm run typecheck` → pass.
- [ ] **Step 5: Commit** `git commit -m "Crew library: update keeps the crewmate's work"`.

### Task 4: Page state and publishing from the Share window

**Files:**
- Create: `src/state/library.ts`
- Modify: `src/state/sharing.ts` (refresh the library with the share poll; `clearLibrary()` on account change), `src/components/ShareAgent.tsx`, `src/lib/libraryUpdate.check.ts`

**Interfaces:**
- Consumes: Task 2 preload API, Task 3 `planUpdate`/`planImport`, `useCrewPlan` (paid = `plan.crew !== null && plan.crew.seats >= 2`).
- Produces (`src/state/library.ts`): `useLibrary(): LibraryEntry[]`, `refreshLibrary(): Promise<void>`, `clearLibrary(): void` (generation counter like `state/crew.ts`), `publishToLibrary(botId: string, parts: SharePart[]): Promise<boolean>`, `addFromLibrary(entry: LibraryEntry): Promise<string>` (new bot id), `updateFromLibrary(entry: LibraryEntry, botId: string): Promise<void>`, `removeFromLibrary(entry: LibraryEntry): Promise<boolean>`. Pure helpers in `src/lib/library.ts`: `libraryStatus(entry: LibraryEntry, bots: Bot[]): { kind: "add" | "added" | "update" | "mine"; botId?: string }`, `updatesAvailable(entries: LibraryEntry[], bots: Bot[]): number`.
  - `publishToLibrary` stamps the source agent's `libraryEntry` with the returned id (also when a removed entry was republished as new).
  - `addFromLibrary` mirrors `acceptShare` (folder picker, `writeLocal`, welcome thread "Added from the crew library, published by …") and stamps `library`.
  - `updateFromLibrary` opens, runs `planUpdate`, saves the bot and new skills, calls `mergeLearned`, and posts a system message in the agent's main thread: "Updated to version N from the crew library." plus the notes.
- ShareAgent: when paid, a two-button choice "A person" / "Crew library" above the email field. Crew library hides the email field and the free-shares text, and shows "Publish to crew library", or "Publish update" when the agent has `libraryEntry`. Success toast: "Published <name> to the crew library".

- [ ] **Step 1:** Add to `libraryUpdate.check.ts`: `libraryStatus` → "mine" for a bot with `libraryEntry === entry.id`; "update" when `library.version < entry.version`; "added" when equal; "add" otherwise. `updatesAvailable` counts "update" only.
- [ ] **Step 2: Run** → fails. **Step 3: Implement.** **Step 4: Run** the check and typecheck → pass.
- [ ] **Step 5:** Check the Share window in the browser with a stubbed `window.desktop` (paid and unpaid; new and already-published agent).
- [ ] **Step 6: Commit** `git commit -m "Crew library: publish from the Share window"`.

### Task 5: The Crew library sheet and sidebar item

**Files:**
- Create: `src/components/CrewLibrary.tsx`
- Modify: `src/state/store.ts` (`SheetId` gets `"library"`), `src/App.tsx` (render the sheet), `src/components/Sidebar.tsx` (Tools item "Crew library", icon `Library` from lucide-react, only when paid; count = `updatesAvailable`)

**Interfaces:**
- Consumes: Task 4 state and helpers.
- Produces: the sheet. One card per entry: agent name, "by <publisher name or email>", "Version N · updated <ago> ago", a summary line (threads, lessons, files…, like the Inbox share card), one button by `libraryStatus` (Add / Added, disabled / Update with "Update available" text / nothing for "mine"), and "Remove from library" for the publisher and the captain (confirm: "Remove <name> from the crew library? Copies crewmates already added stay theirs."). Empty state: "Nothing in the crew library yet. Publish an agent from its Share window." Every button shows a busy state while its call runs.

- [ ] **Step 1:** Build the sheet and the sidebar item.
- [ ] **Step 2:** `npm run typecheck` → pass.
- [ ] **Step 3:** Check in the browser with stubs: empty; entries in each state; a long agent name; captain vs crewmate view; unpaid (item hidden).
- [ ] **Step 4: Commit** `git commit -m "Crew library: library sheet and sidebar item"`.

### Task 6: Go live (needs the user)

- [ ] **Step 1:** Ask the user to run `supabase/migrations/20261212120000_crew_library.sql` in the dashboard for `qutiabcfujyjfuewkqjh`; then probe the RPCs as in the Crew plan rollout.
- [ ] **Step 2:** Two-account test: publish, add, publish update, update (own skill kept), remove, leave crew.
- [ ] **Step 3:** Docs: `docs/features.md` (Crew library row), `docs/code-map.md` (`library.ts` ×3, `CrewLibrary`, `library:*`, the new migration), `docs/todo.md` item 1.2 done. Commit.
