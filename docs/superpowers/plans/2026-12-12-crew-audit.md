# Crew Audit Log Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The captain of a paid crew sees a server-recorded, append-only list of crew events (joins, invites, shares, crew agent changes, library publishes, and rule and seat changes) in Settings.

**Architecture:** One new migration adds `public.crew_events`, filled by `after` triggers on the existing crew tables, plus a captain-only read RPC `crew_activity`. The Electron host exposes it over IPC. A pure page-side formatter turns events into sentences. A Settings panel lists them.

**Tech Stack:** Supabase Postgres (plpgsql, pgTAP), Electron IPC, React 19 + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-12-crew-audit-design.md`

## Global Constraints

- **Migrations.** New migration `supabase/migrations/20261212200000_crew_audit.sql` only. Never edit applied migrations (crew_plan, crew_library, crew_agents and crew_rules are live).
- **SQL style.** Functions are `security definer`, `set search_path = ''`, and revoked from public and anon; `authenticated` is granted only on the read RPC. `crew_events` has RLS on and no table grants.
- **Never block the write.** Each trigger's event insert is wrapped in `begin … exception when others then null; end`. A failed log insert never fails the original write.
- **Exact messages (SQLSTATE 42501):**
  - "Only the captain can see crew activity."
  - "Crew activity is only for crews on the Crew plan."
- **Kinds:** `crew_created`, `crew_renamed`, `seats_changed`, `rules_changed`, `invite_sent`, `invite_revoked`, `invite_accepted`, `invite_declined`, `member_left`, `member_removed`, `agent_shared_with_crew`, `crew_agent_changed`, `crew_agent_stopped`, `library_published`, `library_updated`, `library_removed`, `agent_shared`.
- **No content.** Events store names, emails, field names and old → new for seats and rules only. Never instructions, skill text or files.
- **Coalescing.** A `crew_agent_changed` by the same actor on the same agent within 10 minutes replaces the latest row: it deletes it and inserts a new one with merged `detail.fields` (top-level names, sorted, unique), so `id` order always matches `at` order.
- **Retention.** Rows older than 400 days for the crew are deleted on insert, at most 500 per insert. `crew_activity` never returns rows older than 400 days.
- **Actor name.** Use `private.crew_agent_user_name(auth.uid())`. If `auth.uid()` is null, the name is "Clowder". If the lookup returns null, the name is "Someone".
- **Copy:**
  - Empty state: "Nothing yet. Shares, edits and rule changes will show here."
  - Crewmate line: "Your captain can see crew activity: who joined, which agents were shared and with whom (including outside the crew), and changes to crew agents, the library and rules. Nothing on your computer is included."
- **Tooling.**
  - `npm run typecheck` only, never an emitting tsc.
  - LF line endings.
  - Check scripts run with `npx esbuild <file> --bundle --platform=node --format=cjs --log-level=warning > <scratch>.cjs && node <scratch>.cjs`.
  - DB tests run with `npx supabase test db` (Docker Desktop must be running).

## Review Focus

1. A crewmate removed from the crew: their earlier events still show their name. `actor_name` is a snapshot, and `actor_id` is not a foreign key. Test this in T1.
2. A crew agent edited in a burst: exactly one row; the fields are merged; an edit by a different person makes a new row. Test this in T1.
3. A non-crew user's share (`agent_shares` insert by someone not in a crew) logs nothing and still succeeds. Test this in T1.
4. Deleting the crew cascades its events, and no other crew can read them. Paging with `before` returns no duplicates or gaps. Test this in T1.
5. An unknown or future kind reaching the app renders a neutral sentence ("<actor> did something") instead of crashing. Test this in T2.

---

### Task 1: Events table, triggers and read RPC

**Files:**
- Create `supabase/migrations/20261212200000_crew_audit.sql`.
- Test: create `supabase/tests/crew_audit_test.sql`, following `crew_rules_test.sql` for its user and JWT setup helpers.

**Interfaces:**
- Produces: `public.crew_activity(before bigint default null, member uuid default null, page int default 50)` returning a table with these columns:
  - `id bigint`
  - `at timestamptz`
  - `actor_id uuid`
  - `actor_name text`
  - `kind text`
  - `subject text`
  - `detail jsonb`
- Ordering: `id desc`, rows with `id < before`, and `actor_id = member` when `member` is given. `page` is clamped to 1..100.

**Event details:**
- `seats_changed` and `rules_changed`: `detail = {from, to}`. For rules, store only the keys that changed.
- `crew_renamed`: `{from, to}`.
- Invites: `subject` = the invite email.
- Members: `subject` = the member's email. It is `member_left` when `auth.uid()` = the deleted `user_id`, else `member_removed`.
- Crew agents: `subject = setup->>'name'`, and `detail.agent_id`.
  - `crew_agent_changed` fires when `setup` differs. Its `detail.fields` are the keys whose values differ between `old.setup` and `new.setup`, reduced to the part before the first dot.
  - `crew_agent_stopped` fires when `deleted_at` goes from null to not null.
- Library: `subject` = the agent name.
  - Published fires when `version` goes from 0 to >= 1; updated fires when `version` increases from >= 1.
  - Removed fires on delete. Skip it when the crew row is already gone (cascade).
- `agent_shared`: logged only when the owner is in a crew (`crew_members`). `subject = agent_name`, `detail = {to: recipient_email, crewmate: bool}`, using `private.crewmates` or an equivalent lookup.

**Steps:**
- [ ] **Step 1: Tests.** pgTAP, one assertion per kind:
  - The captain creates a crew, renames it, invites, and the invite is accepted.
  - A crewmate shares a crew agent and edits it 3× (1 row, merged fields).
  - The captain edits the same agent (new row).
  - The agent is stopped.
  - A library entry is published, then updated, then removed.
  - An outside share and a crewmate share are made.
  - A non-crew user shares (no row, and the insert succeeds).
  - Rules and seats are changed.
  - The crewmate leaves (`member_left`). Their old events keep `actor_name`.
  - The captain removes another member (`member_removed`).
  - `crew_activity` as a crewmate fails with 42501 "Only the captain can see crew activity."
  - With seats set to 1, the captain gets 42501 "Crew activity is only for crews on the Crew plan."
  - Paging (`page := 2`, then `before`) returns disjoint, ordered rows. The `member` filter works.
  - anon gets "permission denied" on `crew_activity`. `authenticated` cannot select, insert, update or delete `crew_events`.
  - Deleting the crew removes its events.
- [ ] **Step 2:** `npx supabase test db`. The new tests fail.
- [ ] **Step 3:** Implement the migration, following the Global Constraints. Use one `private.log_crew_event(crew uuid, kind text, subject text, detail jsonb)` helper that does the insert, the retention prune and the actor lookup. The coalescing lives in the crew-agent trigger.
- [ ] **Step 4:** `npx supabase test db`. Everything passes, with the earlier test files unchanged.
- [ ] **Step 5:** Commit "Crew audit: events table, triggers and read RPC".

### Task 2: App plumbing and sentences

**Files:**
- Modify `src/host/crew.ts`, `src/host/index.ts`, `electron/preload.cjs`, `src/desktop.d.ts` and `src/lib/crew.ts` (types).
- Create `src/lib/crewActivity.ts`.
- Tests: `src/host/crew.check.ts` and a new `src/lib/crewActivity.check.ts`.

**Interfaces:**
- Consumes: T1 `crew_activity`.
- Produces:
  - `export interface CrewEvent { id: number; at: string; actorId: string | null; actorName: string; kind: string; subject: string | null; detail: Record<string, unknown> }` in `src/lib/crew.ts`.
  - Host `activity(deps, opts: { before?: number; member?: string; page?: number }): Promise<CrewEvent[]>`, mapping snake_case to camelCase.
  - IPC `crew:activity`.
  - Preload `window.desktop.crew.activity(opts)`.
  - `describeEvent(e: CrewEvent): string` in `src/lib/crewActivity.ts`. It returns the sentence without the time. Examples:
    - "Maya changed Brody: instructions, skills"
    - "Anil changed the rules: who can change a crew agent → Whoever shared it and the captain". Reuse the rule labels from Settings.
    - "Maya shared Brody with sam@x.com (outside the crew)"
    - "Anil removed sam@x.com from the crew"
  - Unknown kinds give "<actorName> did something".

**Steps:**
- [ ] **Step 1: Tests.**
  - Host `activity` sends `before`, `member` and `page`, and maps the rows.
  - `describeEvent` gets one assertion per kind in the Global Constraints, plus the unknown kind, and `crew_agent_changed` with no fields ("Maya changed Brody").
- [ ] **Step 2:** Run them; they fail. **Step 3:** Implement. **Step 4:** The checks and `npm run typecheck` pass.
- [ ] **Step 5:** Commit "Crew audit: activity in the app".

### Task 3: Crew activity panel

**Files:**
- Modify `src/components/SettingsPanel.tsx` (crew section).
- Create `src/components/CrewActivity.tsx`.

**Interfaces:**
- Consumes: T2 `window.desktop.crew.activity` and `describeEvent`.

**What to build:**
- The captain of a paid crew sees a "Crew activity" row that opens the panel, in the style of the existing Settings sub-views.
- The panel groups events by day ("Today", "Yesterday", then the date), shows each sentence with a relative time, and has an "Everyone / <member name>" filter built from `plan.crew.members`.
- "Show older" pages with `before = last id` and is hidden when a page comes back with fewer than 50 rows.
- It has loading, error (the message plus "Try again") and empty states, using the exact copy.
- Crewmates of a paid crew see the crewmate line instead. A lapsed or no crew sees neither.

**Steps:**
- [ ] **Step 1:** Build it, following the spec and the existing Settings components.
- [ ] **Step 2:** `npm run typecheck`.
- [ ] **Step 3:** Browser check with a stubbed `window.desktop`:
  - captain with events, empty, error, and paging;
  - crewmate line;
  - lapsed crew.
- [ ] **Step 4:** Commit "Crew audit: activity panel".

### Task 4: Go-live

- [ ] The user runs `20261212200000_crew_audit.sql` in the live dashboard.
- [ ] Probe as anon: `crew_activity` returns 42501, and `crew_events` is not readable.
- [ ] Local two-user e2e: the actions above produce the expected sentences for the captain.
- [ ] Docs:
  - `docs/features.md`: a "Crew activity" row.
  - `docs/code-map.md`: the new files and the table.
  - `docs/todo.md`: mark item 5 done, with known gaps.
- [ ] Merge and push only on the user's word.
