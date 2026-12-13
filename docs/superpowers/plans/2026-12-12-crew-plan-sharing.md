# Crew plan and crew sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A paid Crew plan (people who share agents freely with each other) and a 3-a-month limit on shares to anyone else, enforced in Supabase.

**Architecture:** New Supabase migration holds crews, members, invites and a send log; every change goes through `security definer` RPCs, and the existing `agent_shares` insert trigger enforces the limit. A main-process module `src/host/crew.ts` wraps the RPCs behind `crew:*` IPC. The page polls the plan with the share poll and shows it in Settings → Plan & billing, the Inbox and the Share window.

**Tech Stack:** Supabase Postgres (pgTAP via `supabase test db`), supabase-js 2 in the Electron main process, React 19 page.

**Spec:** `docs/superpowers/specs/2026-12-12-crew-plan-sharing-design.md`

## Global Constraints

- Prices: Crew plan **$15 a month for 2 people** (captain + 1), **+$7 a month per extra crewmate**. Price for n seats = `15 + 7 * (n - 2)`.
- Free sends: **3 per calendar month (UTC)** to anyone who isn't a crewmate. Receiving is unlimited.
- A crew is paid when `seats >= 2`. `seats` counts everyone including the captain. Users can never write `seats`.
- One crew per person. Nobody joins without accepting an invite sent to their confirmed email.
- Only the captain sees pending invites. Members see crew name, captain and member list only.
- Counting starts when this ships; earlier shares never count. Deleting or revoking a share never gives a send back; a failed upload does.
- UI words: **"Crew plan"**, **"crewmate(s)"**, **"captain"**. Never "team" for people (the app already calls agents "your team").
- Identity in SQL only from `auth.uid()` and `private.my_email()`; every function `security definer set search_path = ''`, revoked from `public, anon`.
- Typecheck with `npm run typecheck` (`--noEmit`); never run an emitting `tsc`.
- Payments are out of scope; seats are set by hand with SQL.
- Applying the migration to the live project (`qutiabcfujyjfuewkqjh`) needs the user's go-ahead.

## Review Focus

1. Two sends fired at once when one free send is left: only one may succeed (advisory lock per sender in the trigger). Test in Task 2.
2. Recipient email typed with capitals or spaces still matches a crewmate (compare lowercased confirmed emails). Test in Task 2.
3. Inviting yourself, a current crewmate, someone already in another crew, or the same email twice while pending: refused with a clear message. Tests in Task 1.
4. Seats lowered below the member count: nobody is removed, sharing among them stays free while seats ≥ 2, new invites refused. Test in Task 1.
5. Signed out, or a build without accounts: `crew.plan()` returns `null` and the UI shows nothing about the Crew plan or limits. Test in Task 3.

## Prerequisites

- Docker Desktop running (for `supabase start` / `supabase test db`). It is currently stopped; ask the user to start it before Task 1.

---

### Task 1: Crew tables and crew RPCs

**Files:**
- Create: `supabase/migrations/20261212090000_crew_plan.sql`
- Test: `supabase/tests/crew_plan_test.sql`

**Interfaces:**
- Produces (SQL, callable by `authenticated` only):
  - `public.crews(id uuid pk, owner_id uuid unique not null → auth.users on delete cascade, name text 1..60, seats int not null default 0 check (seats between 0 and 100), created_at)`
  - `public.crew_members(crew_id → crews on delete cascade, user_id unique → auth.users on delete cascade, email text, role text check in ('owner','member'), joined_at, pk (crew_id, user_id))`
  - `public.crew_invites(id, crew_id → crews on delete cascade, email (same check as agent_shares.recipient_email), status in ('pending','accepted','declined','revoked'), created_at, responded_at)`
  - RLS enabled on all three, **no grants to anon/authenticated**: all access goes through the RPCs below.
  - `private.my_crew_id() → uuid`, `private.is_paid_crew(crew_id uuid) → boolean` (seats ≥ 2), `private.crewmates(a uuid, b_email text) → boolean` (a and the confirmed account with that email, compared lowercased and trimmed, are in the same paid crew).
  - RPCs in `public`, `returns void` unless stated: `create_crew(name text) → uuid`, `rename_crew(name text)`, `invite_crewmate(email text) → uuid`, `revoke_crew_invite(id uuid)`, `respond_crew_invite(id uuid, accept boolean)`, `remove_crewmate(user_id uuid)`, `leave_crew()`, `delete_crew()`.
  - Error messages are user-facing sentences (they reach the UI through `friendly()`).

- [ ] **Step 1: Write the failing pgTAP tests** in `supabase/tests/crew_plan_test.sql`. Create users in `auth.users` with confirmed emails; switch identity with `set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', <id>)::text, true);`. Assertions:
  - `create_crew('Night shift')` returns an id; captain is a member with role `owner`; seats = 0.
  - `invite_crewmate` with seats 0 → throws ("isn't switched on").
  - As `postgres`: `update crews set seats = 2`. Captain: `invite_crewmate(' Mate@Example.com ')` ok (stored lowercase); a second invite to anyone → throws (1 member + 1 pending = 2 seats).
  - Inviting own email, a current member, someone in another crew, or an email with a pending invite → throws.
  - As authenticated: `update public.crews set seats = 10` and `select * from public.crews` → both throw (no grant).
  - Outsider `respond_crew_invite(<mate's invite>, true)` → throws.
  - Mate accepts → member with role `member`; invite `accepted`.
  - Mate `create_crew` → throws (already in a crew). Captain `leave_crew()` → throws.
  - A user with their own empty unpaid crew accepts an invite → their crew is deleted and they join. One whose crew has another member → throws.
  - As postgres set seats = 1: `invite_crewmate` → throws; both still members.
  - `remove_crewmate(mate)` → mate gone; `leave_crew()` by a member → gone; `delete_crew()` removes members and invites.

- [ ] **Step 2: Run to verify it fails**
  Run: `supabase start` then `supabase test db`
  Expected: FAIL, `function public.create_crew(unknown) does not exist`.

- [ ] **Step 3: Write the migration** (header comment like the first migration's: tables, access model). Every RPC that checks seats takes `pg_advisory_xact_lock(hashtext('crew:' || crew_id))` first, so two accepts can't both take the last seat. `respond_crew_invite` matches `private.my_email()` and re-checks seats on accept.

- [ ] **Step 4: Run to verify it passes**
  Run: `supabase db reset && supabase test db`
  Expected: `crew_plan_test.sql` PASS.

- [ ] **Step 5: Commit**
  `git add supabase/migrations/20261212090000_crew_plan.sql supabase/tests/crew_plan_test.sql && git commit -m "Crew plan: crews, members and invites in Supabase"`

---

### Task 2: Share limit, send log, failed-upload discard, `my_plan()`

**Files:**
- Modify: `supabase/migrations/20261212090000_crew_plan.sql` (append; not applied anywhere live yet)
- Test: `supabase/tests/share_limit_test.sql`

**Interfaces:**
- Consumes: `private.crewmates`, `private.my_crew_id`, `private.is_paid_crew` (Task 1).
- Produces:
  - `public.share_sends(share_id uuid primary key` (no FK, so deleting a share keeps its log row)`, owner_id uuid not null, counted boolean not null, created_at timestamptz not null default now())`, RLS on, no grants.
  - `agent_shares` loses the user `delete` grant and the policy `"shares: sender deletes own"`.
  - `public.discard_failed_share(id uuid) → void`: deletes the share **and** its `share_sends` row only if the caller owns it, it's `pending`, and `storage.objects` has no object in bucket `agent-snapshots` named `<owner>/<id>/…`. Otherwise raises "This share can't be discarded."
  - `public.my_plan() → jsonb`, exactly this shape (camelCase; Task 3's `CrewPlan`):
    ```
    { plan: "free" | "crew",
      sharesLeft: int, sharesPerMonth: 3,
      crew: null | { id, name, role: "owner"|"member", seats,
                     members: [{ userId, email, name, role, joinedAt }],
                     invites: [{ id, email, createdAt }] /* [] unless owner */ },
      invitesToMe: [{ id, crewName, captainEmail, captainName, createdAt }] }
    ```
    `plan` is `"crew"` when the caller is in a paid crew. `name` comes from `profiles.name`.
  - Limit error: `raise exception 'You''ve used your 3 free shares this month. Crewmates on a Crew plan share without limits.' using errcode = 'CL429';`

- [ ] **Step 1: Write the failing pgTAP tests** in `supabase/tests/share_limit_test.sql` (captain + mate in a crew with seats 2, plus outsiders):
  - Captain sends 5 shares to the mate → all succeed; `(my_plan()->>'sharesLeft')::int = 3`.
  - `private.crewmates(captain, ' MATE@Example.com ')` is true.
  - Captain sends 3 to outsiders → ok; the 4th → `throws_ok(…, 'CL429')`.
  - Revoke an outsider share, send again → still `CL429`.
  - As authenticated `delete from agent_shares` → throws (no grant).
  - `discard_failed_share` on a pending share with no storage object → share gone, `sharesLeft` up by one. With a `storage.objects` row inserted as postgres → throws.
  - A user with no crew → `plan = 'free'`, `crew` null, `sharesLeft = 3`.
  - Captain's `crew.invites` lists the pending invite; the mate's is `[]`, `members` has 2.
  - Seats set to 1 → captain's shares to the mate now count, `plan = 'free'`.
  - A `share_sends` row dated 35 days ago doesn't count.

- [ ] **Step 2: Run to verify it fails**
  Run: `supabase db reset && supabase test db`
  Expected: FAIL in `share_limit_test.sql` (`function public.my_plan() does not exist`).

- [ ] **Step 3: Implement.** Replace `private.agent_shares_before_insert()` keeping its existing checks, and add: `pg_advisory_xact_lock(hashtext('send:' || me))`; `counted := not private.crewmates(me, new.recipient_email)`; refuse when counted and this month's counted sends ≥ 3 (month start `date_trunc('month', now() at time zone 'utc') at time zone 'utc'`). Write the `share_sends` row from an `after insert` trigger (recompute `counted`; the lock makes it consistent).

- [ ] **Step 4: Run to verify it passes**
  Run: `supabase db reset && supabase test db`
  Expected: both test files PASS.

- [ ] **Step 5: Commit**
  `git add supabase && git commit -m "Crew plan: 3 free shares a month outside the crew, enforced in Supabase"`

---

### Task 3: Main process `crew.ts`, IPC, and share.ts changes

**Files:**
- Create: `src/lib/crew.ts` (types and price, safe for the page), `src/host/crew.ts`
- Modify: `src/host/share.ts:173-197` (export `friendly`, failed-upload clean-up), `src/host/index.ts:~250` (IPC), `electron/preload.cjs:~282`, `src/desktop.d.ts`
- Test: `src/host/crew.check.ts` (run with esbuild + node; not in the app bundle)

**Interfaces:**
- Consumes: the RPCs and `my_plan()` shape (Tasks 1–2); `accountClient` from `src/host/account.ts`.
- Produces:
  - `src/lib/crew.ts`: `export interface CrewPlan` (the shape above), `export const FREE_SHARES = 3`, `export function crewPrice(seats: number): number` (0 below 2 seats, else `15 + 7 * (seats - 2)`).
  - `src/host/crew.ts`: `export interface CrewDeps { client: () => SupabaseClient | null }`; `plan(d): Promise<CrewPlan | null>` (null when signed out or not configured); `createCrew(d, name: unknown)`, `renameCrew(d, name: unknown)`, `invite(d, email: unknown)`, `revokeInvite(d, id: unknown)`, `respondInvite(d, id: unknown, accept: unknown)`, `removeMember(d, userId: unknown)`, `leave(d)`, `deleteCrew(d)`, all `Promise<void>`. Emails through `normalizeEmail`.
  - `src/host/share.ts`: `export function isShareLimit(e: unknown): boolean` (true for `{ code: "CL429" }`).
  - IPC `crew:plan`, `crew:create`, `crew:rename`, `crew:invite`, `crew:revoke-invite`, `crew:respond`, `crew:remove`, `crew:leave`, `crew:delete`; page API `window.desktop.crew.{plan, createCrew, renameCrew, invite, revokeInvite, respondInvite, removeMember, leave, deleteCrew}`.

- [ ] **Step 1: Write the failing checks** in `src/host/crew.check.ts` with `node:assert` and a fake client whose `rpc(name, args)` records calls and returns scripted `{ data, error }`:
  - `plan({ client: () => null })` resolves `null`.
  - `plan` returns the RPC's object unchanged.
  - `invite(d, " A@B.com ")` calls `rpc("invite_crewmate", { email: "a@b.com" })`; `invite(d, "nope")` rejects "That doesn't look like an email address." without calling rpc.
  - rpc error `{ message: "fetch failed" }` rejects "Couldn't reach Clowder's server. Check your connection and try again."
  - `crewPrice(1) === 0`, `crewPrice(2) === 15`, `crewPrice(4) === 29`.
  - `isShareLimit({ code: "CL429" }) === true`, `isShareLimit(new Error("x")) === false`.
  - `share.send` with a fake client whose upload fails calls `rpc("discard_failed_share", { id })` and never `.delete()`.
  - Prints `crew checks: ok` at the end.

- [ ] **Step 2: Run to verify it fails**
  Run (Git Bash): `npx esbuild src/host/crew.check.ts --bundle --platform=node --format=cjs > "$TMP/crew.check.cjs" && node "$TMP/crew.check.cjs"` (add `--alias:electron=<stub>` only if an import pulls in electron)
  Expected: build error, `Could not resolve "./crew"`.

- [ ] **Step 3: Implement** `src/lib/crew.ts`, `src/host/crew.ts`, the share.ts changes, IPC handlers next to `share:*` (`const crewDeps = { client: accountClient }`), preload entries and `desktop.d.ts` types.

- [ ] **Step 4: Run to verify it passes**
  Run: the Step 2 command, then `npm run typecheck`
  Expected: `crew checks: ok`; typecheck clean.

- [ ] **Step 5: Commit**
  `git add src/lib/crew.ts src/host/crew.ts src/host/crew.check.ts src/host/share.ts src/host/index.ts electron/preload.cjs src/desktop.d.ts && git commit -m "Crew plan: main-process API"`

---

### Task 4: Page state and Settings → Plan & billing

**Files:**
- Create: `src/state/crew.ts`
- Modify: `src/state/sharing.ts` (`startShareWatch` also refreshes the plan), `src/components/SettingsPanel.tsx:720-737` (`Billing()`), `src/components/ProfileMenu.tsx:80`

**Interfaces:**
- Consumes: `window.desktop.crew`, `CrewPlan`, `crewPrice`, `FREE_SHARES` from `src/lib/crew.ts`.
- Produces: `useCrewPlan(): CrewPlan | null`, `refreshCrewPlan(): Promise<void>`, and `createCrew(name)`, `inviteCrewmate(email)`, `revokeCrewInvite(id)`, `respondCrewInvite(id, accept)`, `removeCrewmate(userId)`, `leaveCrew()`, `deleteCrew()`: each awaits the API, toasts the cleaned error on failure, then refreshes, returning `Promise<boolean>` (true on success).

- [ ] **Step 1: Implement `src/state/crew.ts`** in the `sharing.ts` style (module store, `useSyncExternalStore`, `cleanError`); `startShareWatch` calls `refreshCrewPlan()` at start and on its timer.
- [ ] **Step 2: Rewrite `Billing()`** with the existing `Title` / `Group` / `Row` components. States:
  - plan `null`: today's "Free" row, unchanged.
  - Free, no crew: "Free" row, "Free shares left this month: N of 3", and a "Crew plan" group: "$15 a month for 2 people, $7 for each extra crewmate. Crewmates share agents with each other without limits." plus "Create a crew" (asks for a name).
  - Captain, seats < 2: crew name, "Waiting to be switched on. Contact Clowder to switch the Crew plan on.", Delete crew.
  - Captain, paid: "Crew plan · N of S seats · $X a month", members (Remove, confirm), pending invites (Revoke), invite field (disabled with "All seats are taken." when full), Rename, Delete crew (confirm).
  - Member: crew name, captain, members, Leave crew (confirm).
  - `Title` sub: "Free" or "Crew plan".
- [ ] **Step 3: Profile menu** line 80 value: `"Free"`, or `` `Crew · ${members.length} people` `` on a paid crew.
- [ ] **Step 4: Verify** `npm run typecheck`, then `npm run dev` in the browser with a stubbed `window.desktop.crew` for each state; screenshot each and check copy against Global Constraints.
- [ ] **Step 5: Commit** `git add src/state/crew.ts && git commit -am "Crew plan: Plan & billing section"`

---

### Task 5: Inbox invites and the Share window

**Files:**
- Modify: `src/state/selectors.ts` (`useInbox` returns `crewInvites`, counted in `count`), `src/components/InboxPanel.tsx` (a "Crew invites" block above "Shared with you"), `src/components/ShareAgent.tsx`

**Interfaces:**
- Consumes: `useCrewPlan`, `respondCrewInvite`, `refreshCrewPlan` (Task 4); `FREE_SHARES`.

- [ ] **Step 1: Inbox.** Row text: "{captainName or captainEmail} invited you to the crew {crewName}". Join → `respondCrewInvite(id, true)` then toast "You joined {crewName}."; Decline → `respondCrewInvite(id, false)`.
- [ ] **Step 2: Share window.** Under the email field: when `plan?.plan === "crew"` and the normalized email is in `crew.members` → badge "Crewmate · free"; otherwise, when `plan` isn't null → "N of 3 free shares left this month". When `sharesLeft === 0` and not a crewmate → Send disabled, text "You've used your 3 free shares this month. Crewmates on a Crew plan share without limits." and a link to `openSheet("settings", { section: "billing" })`. After a successful send, `refreshCrewPlan()`.
- [ ] **Step 3: Verify** `npm run typecheck`; browser check with stubs: crewmate badge, counter, zero-left state, Inbox Join / Decline.
- [ ] **Step 4: Commit** `git commit -am "Crew plan: invites in the Inbox, limits in the Share window"`

---

### Task 6: Go live and test end to end (needs the user)

**Files:**
- Modify: `docs/features.md` (Share an agent row: crew + limit; new "Crew plan" row → `host/crew.ts`, `state/crew.ts`, migration), `docs/code-map.md` (migration line, `crew.ts`), `docs/todo.md` item 1 (paid list decided; Crew plan sharing built)

- [ ] **Step 1: Ask the user** before applying the migration to `qutiabcfujyjfuewkqjh` (`supabase link --project-ref qutiabcfujyjfuewkqjh` + `supabase db push`, which needs the database password, or pasting the SQL in the dashboard). Tell them: going live removes direct share deletion, so the **released** app's failed-upload clean-up stops working until the new version ships; release right after pushing.
- [ ] **Step 2: End to end in the dev app** (from Windows Terminal, not Orca's): create a crew, set seats with SQL (`update public.crews set seats = 2 where owner_id = '<id>'`), invite a second Google account, accept on it, share both ways (counter unchanged), share to an outsider 3 times, the 4th refused with the sentence.
- [ ] **Step 3: Docs** as listed above.
- [ ] **Step 4: Commit** `git commit -am "Docs: Crew plan"`
