# Hosted AI Credits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Crewmates of a paid crew run agents on a shared, hand-granted pool of Clowder credits with no API key of their own. Each person's OpenRouter key is capped so the pool can't be overspent.

**Architecture:**
- A new migration holds grants, per-member key records, a sync lease, and service-role-only RPCs.
- The first Supabase Edge Function, `credits`, provisions and caps per-member OpenRouter keys, and reports balances.
- The Electron host fetches the member's key and swaps `vault:credits` for it on OpenRouter URLs only. It re-syncs once on a 402.
- A Settings Credits group and a "Clowder credits" provider complete the feature.

**Tech Stack:** Supabase Postgres (pgTAP), Supabase Edge Functions (Deno), OpenRouter provisioning API, Electron IPC, React 19 + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-13-hosted-credits-design.md`

## Global Constraints

**Migrations**
- One new migration: `supabase/migrations/20261213090000_hosted_credits.sql`.
- Never edit applied migrations. Everything through `20261212200000_crew_audit.sql` is live.
- SQL style: security definer, `set search_path = ''`, revoke from public, anon and authenticated. The RPCs the function uses are granted to `service_role` only.

**Money**
- Amounts are integer US cents at our price.
- `markup` comes from env `CREDITS_MARKUP` (default `1.25`).
- spent cents = `round(usage_usd * 100 * markup)`.
- headroom USD = `max(0, remaining_cents) / 100 / markup`.

**Limit rule**
- On every sync, each active member key gets `limit_usd = usage_usd + headroom_usd / n` (n = active keys in the crew), rounded *down* to 4 decimals.
- When remaining <= 0, `limit_usd = usage_usd`.

**Exact messages**
- "Clowder credits are only for crews on the Crew plan."
- "Your crew is out of Clowder credits."
- "Clowder credits aren't set up yet."

**Secrets**
- The OpenRouter provisioning key exists only as the function secret `OPENROUTER_PROVISIONING_KEY`.
- A member key's plaintext never reaches the renderer, logs, or the audit log. `host/audit.ts` already redacts `sk-…`, so keep it that way.

**Placeholder rule**
- `vault:credits` is substituted only when the request URL starts with `https://openrouter.ai/`. Anywhere else it is left as is, and the call fails.

**Copy**
- "$12.40 left of your crew's credits"
- "Credits are added by Clowder for now. Buying them here is coming."
- Audit sentence: "Clowder added $20.00 of credits"

**Tooling**
- `npm run typecheck` only, never an emitting tsc.
- LF line endings.
- Check scripts: `npx esbuild <file> --bundle --platform=node --format=cjs --log-level=warning > <scratch>.cjs && node <scratch>.cjs`.
- DB: `npx supabase test db`.

## Review Focus

1. **Two crewmates sync at the same moment.** Only one sync runs per crew at a time, through the lease, and the second waits or retries. The combined limits never exceed the pool. Tested in T2.
2. **A member is removed, or the crew lapses, while a key is still in their app.** Their key is disabled at the next sync by anyone, and their own `key` call is refused with the plan message. Tested in T2.
3. **A personal OpenRouter connection and a credits connection exist side by side.** Each request carries only its own key. A personal request never picks up `vault:credits`, and a credits request never picks up the personal key. Tested in T3.
4. **The provisioning key is missing, or OpenRouter is down.** `key` fails with "Clowder credits aren't set up yet." or a readable network error. No partial key record is saved when key creation fails. Tested in T2.
5. **A 402 mid-agent-turn.** One re-sync and one retry, never a loop. A second 402 surfaces "Your crew is out of Clowder credits." Tested in T3.

---

### Task 1: Credits tables and service RPCs

**Files**
- Create: `supabase/migrations/20261213090000_hosted_credits.sql`
- Test: `supabase/tests/hosted_credits_test.sql`

**Produces**
- **Tables**
  - `public.crew_credit_grants (id bigint identity, crew_id uuid → crews on delete cascade, cents int > 0, note text, at timestamptz default now())`. RLS on, no client grants.
  - `private.crew_credit_keys (crew_id, user_id, key_hash text unique, key_secret text, disabled bool default false, month text, month_start_usage numeric default 0, primary key (crew_id, user_id))`.
  - `private.crew_credit_sync (crew_id primary key, lease_until timestamptz)`.
- **Grant function:** `private.add_crew_credits(crew uuid, cents int, note text default null) returns bigint`. It inserts a grant. Admins call it from the dashboard; it is granted to nobody.
- **Audit:** an `after insert` trigger on grants logs `credits_added` to `crew_events` with `detail = {cents}` and actor "Clowder". Use the live `private.log_crew_event` if its signature allows a null actor; otherwise insert directly. The migration drops and re-adds the `crew_events` kind check constraint with `credits_added` added. Read the live constraint name from `20261212200000_crew_audit.sql`.
- **Service RPCs** (granted to `service_role` only):
  - `public.credits_state(uid uuid) returns jsonb`: `{crew_id, paid bool, role, members:[{user_id,name,email}], granted_cents, keys:[{user_id,key_hash,disabled,month,month_start_usage}], my_key_secret}`, or `{crew_id:null}`. `name` comes from `private.crew_agent_user_name`.
  - `public.credits_save_key(crew uuid, uid uuid, hash text, secret text, month text, month_start_usage numeric) returns void`. Upsert; re-enabling clears `disabled`.
  - `public.credits_set_disabled(crew uuid, uid uuid, disabled bool) returns void`.
  - `public.credits_set_month(crew uuid, uid uuid, month text, start_usage numeric) returns void`.
  - `public.credits_take_lease(crew uuid, seconds int default 20) returns bool`. True if there was no lease or the lease has expired; then it sets `lease_until`.
  - `public.credits_release_lease(crew uuid) returns void`.

**Steps**
- [ ] **Step 1: pgTAP tests**
  - grants sum per crew, and `credits_added` is logged with the right cents
  - an authenticated user can't call any of the new RPCs (permission denied), and can't read `crew_credit_grants`
  - `credits_state` for a captain, a crewmate, a non-member and a lapsed crew (`paid=false`)
  - save, disable and re-enable a key
  - a lease taken twice → true, then false; after expiry or release → true
  - crew delete cascades grants, keys and lease
  - earlier tests still pass with the redefined kind constraint
- [ ] **Step 2:** `npx supabase test db`. The new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** All tests pass.
- [ ] **Step 5:** Commit "Credits: tables and service RPCs".

### Task 2: The `credits` Edge Function

**Files**
- Create: `supabase/functions/credits/logic.ts` (pure, runs in Node and Deno, no Deno or npm imports)
- Create: `supabase/functions/credits/index.ts` (Deno entry: `Deno.serve`, env, supabase-js client with the service role, JWT check via `auth.getUser(token)`)
- Create: `supabase/functions/credits/logic.check.ts`
- Modify: `supabase/config.toml` if functions need config

**Produces** (in `logic.ts`)
- `limits(input: { remainingCents: number; markup: number; keys: { hash: string; usageUsd: number }[] }): { hash: string; limitUsd: number }[]`
- `spentCents(usageUsd: number, markup: number): number`
- `monthKey(d: Date): string` (`"YYYY-MM"`, UTC)
- `handle(req: { uid: string; action: "key" | "status" }, deps: Deps): Promise<{ status: number; body: unknown }>`. `Deps` has:
  - db RPC calls (the T1 service RPCs)
  - `openrouter: { create(name, limitUsd): Promise<{hash, key}>; get(hash): Promise<{usageUsd, limitUsd, disabled}>; update(hash, {limitUsd?, disabled?}): Promise<void> }`
  - `markup`
  - `now()`
  - `sleep(ms)`
- `index.ts` implements `openrouter` against the real provisioning API with `fetch`, `Authorization: Bearer OPENROUTER_PROVISIONING_KEY`. Confirm the endpoints in the current OpenRouter docs: create key with `name` + `limit`, get by hash, update `limit` / `disabled`.

**What `handle` does** (`key` and `status` share the sync)
1. Get `credits_state(uid)`. If there's no crew, or `paid` is false: 403 "Clowder credits are only for crews on the Crew plan." Also disable any of the crew's keys that are still enabled when `paid` is false.
2. Take the lease: up to 10 tries 300 ms apart, else 503 "Try again in a moment.". Always release it in `finally`.
3. Disable keys of users who are no longer members.
4. `key` only: if the caller has no key, create one with limit 0, then `credits_save_key`. A failed create saves nothing, and a missing provisioning key gives 503 "Clowder credits aren't set up yet."
5. Read the usage of every active key. Roll `month` / `month_start_usage` when `monthKey(now)` changed.
6. remaining = granted − Σ spentCents(usage). Apply `limits()` with `update`.
7. Respond:
   - `key`: `{ key, balanceCents: granted, remainingCents }`
   - `status`: `{ balanceCents, remainingCents }`, plus for the captain `members: [{ userId, name, spentCents }]` (spentCents this month = spentCents(usage − month_start_usage))

**Steps**
- [ ] **Step 1: Tests in `logic.check.ts`**
  - `limits` splits evenly, the sum of headroom ≤ the pool, rounding down, and remaining ≤ 0 → limit = usage
  - `spentCents` and the markup
  - `monthKey`
  - `handle` with fakes:
    - a first `key` creates the key and caps it
    - a second member re-splits the pool
    - a removed member's key is disabled
    - a lapsed crew → 403 with the exact message and keys disabled
    - a held lease → waits, then 503
    - a missing provisioning key → 503 with the exact message and nothing saved
    - OpenRouter create throws → nothing saved
    - the month rollover resets this month's spend
    - the captain's `status` includes members; a crewmate's doesn't
    - concurrent: two `handle` calls interleaved through the fake lease never set limits summing above the pool
- [ ] **Step 2:** Run the checks. They fail.
- [ ] **Step 3:** Implement `logic.ts`, then `index.ts`.
- [ ] **Step 4:** The checks pass.
- [ ] **Step 4b (optional smoke):** Run `npx supabase functions serve credits` locally with a dummy key, and confirm a `status` call as a local user returns the plan error or the state.
- [ ] **Step 5:** Commit "Credits: edge function".

### Task 3: Credits in the app

**Files**
- Create: `src/host/credits.ts`
- Modify: `src/host/index.ts` (IPC, placeholder substitution), `electron/preload.cjs`, `src/desktop.d.ts`, `src/lib/providers.ts` (provider `credits`), `src/types.ts` (provider kind), `src/lib/llm.ts` and/or the host fetch path (402 handling), `src/lib/crewActivity.ts` (`credits_added` sentence)
- Test: create `src/host/credits.check.ts`; modify `src/lib/crewActivity.check.ts`

**Produces**
- Host:
  - `credits.key(deps): Promise<string>`. It calls the function with `functions.invoke("credits", {body:{action:"key"}})` through the signed-in Supabase client in `src/host` (reuse how `crew.ts` gets its client), and caches the key in memory.
  - `credits.resync(deps)` drops the cache and fetches again.
  - `credits.status(deps): Promise<CreditsStatus>`.
- `export interface CreditsStatus { balanceCents: number; remainingCents: number; members?: { userId: string; name: string; spentCents: number }[] }` in `src/lib/crew.ts`.
- IPC `credits:status`; preload `window.desktop.credits.status()`. The key is never exposed over IPC.
- `deps.secretFor("credits", url)` returns the cached key only when `url` starts with `https://openrouter.ai/`. Otherwise it returns the placeholder unchanged.
- Provider entry: kind `credits`, name "Clowder credits", OpenRouter base URL and protocol, `needsKey: false`. Requests use `vault:credits`, and the OpenRouter model listing is reused.
- A 402 on a `credits` connection: `credits.resync`, then retry the request once. A second 402 throws "Your crew is out of Clowder credits."
- `describeEvent` for `credits_added`: "Clowder added $20.00 of credits".

**Steps**
- [ ] **Step 1: Tests**
  - the placeholder is substituted only for openrouter.ai URLs
  - a personal OpenRouter connection's key and `vault:credits` never cross
  - the key is cached, and resync refetches it
  - a 402 then 200 → one resync and success
  - a 402 then 402 → the exact message, one resync, no loop
  - `status` mapping and error passthrough (the plan message)
  - the `credits_added` sentence
- [ ] **Step 2:** Run the tests. They fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The checks and `npm run typecheck` pass.
- [ ] **Step 5:** Commit "Credits: in the app".

### Task 4: Screens

**Files**
- Modify: `src/components/SettingsPanel.tsx` (crew section: "Credits" group)
- Modify: the providers screen, `src/components/MiscPanels.tsx` or wherever providers are added: the "Clowder credits" entry with a "Use credits" button

**What it does**
- Settings Credits group, for a paid crew only:
  - the balance line
  - the captain's per-person spend this month
  - the "added by Clowder" line
  - loading and error states (error text from the server, IPC prefix stripped)
- Providers screen:
  - "Clowder credits" is shown only for a paid crew
  - "Use credits" adds the connection with no key
  - when the remaining balance is 0, show "Your crew is out of Clowder credits."

**Steps**
- [ ] **Step 1:** Build it.
- [ ] **Step 2:** `npm run typecheck`.
- [ ] **Step 3:** Browser check with a stubbed `window.desktop`: captain, crewmate, out of credits, lapsed, not set up.
- [ ] **Step 4:** Commit "Credits: screens".

### Task 5: Go-live (needs the user)

- [ ] The user:
  - creates an OpenRouter account, adds funds, and creates a provisioning key
  - runs `npx supabase secrets set OPENROUTER_PROVISIONING_KEY=… CREDITS_MARKUP=1.25` and `npx supabase functions deploy credits`
  - runs the migration
  - grants a test crew with `select private.add_crew_credits('<crew id>', 500, 'test');`
- [ ] Probe as anon: the RPCs are denied, and the function without a JWT returns 401.
- [ ] Real end-to-end: one agent reply on "Clowder credits", and the balance drops.
- [ ] Docs: `features.md` row, `code-map.md` (functions folder), `todo.md` item 6.
- [ ] Merge and push only on the user's word.
