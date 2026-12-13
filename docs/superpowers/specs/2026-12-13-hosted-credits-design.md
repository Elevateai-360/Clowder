# Hosted AI credits: design

Date: 2026-12-13. Status: written after the user said "just dive in". The user opted out of questions, so every call below is mine and is marked as such.

## Intent

This is the next paid Crew plan feature (`docs/todo.md`, paid item 6: "Hosted AI credits: start without any key; we keep a margin"). A paid crew gets a pool of Clowder credits. Any crewmate can run agents on it with no API key or AI account of their own. We pay the model provider and charge the crew more than that.

## Goals

- A crewmate of a paid crew with credits left picks "Clowder credits" as a provider. It needs no key, and they can use it right away with hundreds of models.
- One shared pool per crew. Everyone draws from it, and when it runs out, calls stop with a clear message.
- **The pool can never be overspent**, even with several crewmates running agents at once.
- The captain sees the balance and how much each person has spent this month. Crewmates see the balance.
- Our provider key never reaches a user's computer. Each crewmate gets their own capped key instead. A leaked key can spend at most its current cap, and only from that crew's pool.

## Non-goals

- **Taking payments.** Payments (Stripe vs Paddle) are undecided (todo item 9). For now, credits are granted by hand, like seats: one SQL call in the dashboard. Buying in the app comes with payments. *My call.*
- Credits for people outside a paid crew. *My call, per the recorded decision "paid = team only".*
- Per-person allowances or limits set by the captain. *My call: YAGNI for v1; the pool is shared evenly as described below.*
- Our own model proxy. *My call: see Approaches.*

## Anti-goals

- Users spending money we didn't receive (overspend).
- A user's personal key being used, or charged, by mistake when they meant credits, or the other way round.
- A provider secret, the provisioning key, sitting anywhere a client can read it.

## Approaches

1. **Per-crewmate OpenRouter keys with capped limits (chosen).** OpenRouter's provisioning API creates keys with a dollar limit and reports each key's usage. Our server holds the provisioning key, gives each crewmate their own key, and keeps every key's limit in step with the crew's pool. The app treats that key as one more OpenRouter connection, which it already supports.
   - Trade-off: we depend on OpenRouter, and their own fee sits under our margin.
   - Trade-off: a key is used directly from the user's computer, so its limit is the only guard.
2. **Our own proxy.** A Supabase Edge Function forwards every model call, using our key, and meters tokens in Postgres.
   - Gain: exact metering, and the key never leaves the server.
   - Cost: every streaming call and long agent turn runs through our function. Edge-function time limits cut long streams, and we carry the outages and the load. This is too much to build and run for a first version.
3. **One OpenRouter key per crew.** This is simpler.
   - Cost: we can't see who spent what, and one leaked key exposes the whole pool. Rejected.

## How

### The pool and the margin

- **Units.** Balances are kept in US cents at *our* price. Grants go into `public.crew_credit_grants`: `crew_id`, `cents`, `note`, `at`, `granted_by`. Only `service_role` and SQL can insert, so there are no client grants. The crew's balance is its total grants minus what it has spent.
- **Spent.** For each crewmate key, spent = (OpenRouter `usage` in USD) × 100 × `markup`.
- **Markup.** `markup` is one server setting, the env var `CREDITS_MARKUP`, default `1.25`. *My call.*
- **Remaining.** remaining = balance − spent, in cents at our price. In OpenRouter dollars, the headroom is remaining / 100 / markup.

### Key limits (no overspend)

- On every sync, each active crewmate key gets `limit = its usage + headroom / n`, where `n` is the number of the crew's active member keys.
- The keys' combined room to spend therefore never exceeds the pool. A heavy user who reaches their share gets a 402 (payment required) from OpenRouter. The app then asks for a sync, which re-splits what is left, including others' unused shares, and retries once.
- When remaining reaches zero, every limit is set to its usage, so all calls stop.
- **No limit is ever sent as 0.** Whether OpenRouter reads `limit: 0` as "blocked" or as "no limit" is unverified, so wherever a limit would be exactly 0 (an unused key with no room, or a key made for a crew that is out of credits), the function sends a floor of `0.0001` USD instead. This applies to key creation and to `limit = usage` when usage is 0.
- **A new key is made at its share.** The split counts the new key in `n`. The other keys' decreases go first, then the key is created already at its share, then any increases. So a first-time user never waits on OpenRouter's propagation delay for a raise.
- *My call: an even split rather than "everyone may spend everything". The latter lets n people each spend the whole pool before the next sync.*
- Syncs are serialised per crew with a row lock, so two concurrent syncs can't both hand out the same headroom.

### Server

**Supabase Edge Function `credits`.** The repo has no Edge Functions yet; this is the first.
- It authenticates with the caller's Supabase JWT. Its secrets are `OPENROUTER_PROVISIONING_KEY`, `CREDITS_MARKUP`, and the service-role key (provided automatically).
- `POST {action: "key"}` (crewmate of a paid crew):
  1. Creates this member's OpenRouter key if they have none. The key is named `clowder-<crew>-<user>`.
  2. Syncs the crew's limits.
  3. Returns `{ key, balanceCents, remainingCents }`.
  - The key secret is stored in `private.crew_credit_keys` (`crew_id`, `user_id`, `key_hash`, `key_secret`, `disabled`), with no client grants. OpenRouter shows a secret only once, so we must keep it to hand it out again. *My call:* a private-schema table; later we can move it to Supabase Vault.
- `POST {action: "status"}`:
  - Returns `{ balanceCents, remainingCents }` for any member.
  - For the captain, it also returns `members: [{userId, name, spentCents}]` for this month. This month's spend is OpenRouter usage per key since the start of the month. If that isn't available per key, the function records a usage snapshot at month start. *Left to the builder to confirm against the API.*
- **Revocation.** A member leaving or being removed, or a crew lapsing (seats < 2) or being deleted, disables that member's or the whole crew's keys on the next sync, and `key` refuses those callers. This means a lapsed crew's keys stop working at the next sync of any crewmate. *My call:* a trigger can't call OpenRouter, so the edge function disables keys lazily. Every `key` and `status` call checks membership and the paid state first.
  - A removed member's cached key keeps spending their current share until any crewmate's next sync.
  - Keys nobody can reach any more (orphans) are swept on every call. Where the runtime has `EdgeRuntime.waitUntil`, the sweep runs after the response; otherwise it runs first, capped at about 1.5 s.
- **Errors (exact):**
  - "Clowder credits are only for crews on the Crew plan."
  - "Your crew is out of Clowder credits."
  - "Clowder credits aren't set up yet." This is shown when the provisioning key is missing.
- **Audit.** Grants are logged to `crew_events` as a new kind, `credits_added`: subject null, `detail = {cents}`, actor "Clowder". The crew_audit migration is live and can't be edited, so the new migration redefines the `kind` check constraint to add it.

### App

- **Provider.** A built-in provider entry, kind `credits`, named "Clowder credits". It uses OpenRouter's base URL and model list, needs no key, and is shown only to crewmates of a paid crew.
  - Its requests carry the placeholder `vault:credits`.
  - The host swaps it for the crewmate's credits key, and only for `https://openrouter.ai/` URLs. The key is fetched with `credits.key` and kept in host memory, never in renderer state or on disk unencrypted. *My call: memory plus an on-demand refetch.*
- **Out of credits.** On a 402 from OpenRouter on a `credits` connection, the host re-syncs once and retries.
  - If it's still 402, the call fails with "Your crew is out of Clowder credits."
  - If someone else has more of the pool, the retry succeeds and nobody notices.
  - A 401 or 403 (the key was disabled or replaced) gets the same one resync and retry. If the resync is refused, the function's own message is shown (the plan message, or "not set up"). If the retry still gets 401 or 403, the call fails with "Clowder credits couldn't be used. Try again in a moment."
- **Spend in the app.** The function's `key` and `status` replies include `markup`. The host caches it and tells the page, and the app prices usage on a `credits` connection at list price × markup (agent budgets, spend limits and the Spending screens). Until the host has heard it, the default 1.25 is assumed.
- **Settings → Plan & billing → Credits.**
  - Everyone sees the balance, "$12.40 left of your crew's credits".
  - The captain also sees each person's spend this month.
  - The line "Credits are added by Clowder for now. Buying them here is coming." *My call.*
  - The Providers screen shows "Clowder credits", with a "Use credits" button that adds the connection.
- **Crew audit sentence.** "Clowder added $20.00 of credits".

## Constraints

- Never edit applied migrations; that covers everything through crew_audit. Add one new migration: `20261213090000_hosted_credits.sql`.
- SQL style: security definer, `set search_path = ''`, revoke from public and anon. pgTAP tests.
- The edge function's pure logic lives in a plain TypeScript module so the repo's esbuild + node checks can test it:
  - the limit split
  - cents and markup math
  - the month start
- The OpenRouter calls go through an injected fetch, so the tests use a fake.
- `npm run typecheck` only. LF line endings.
- **Go-live needs the user:**
  1. Create an OpenRouter account and add funds.
  2. Create a provisioning key.
  3. `supabase secrets set OPENROUTER_PROVISIONING_KEY=… CREDITS_MARKUP=1.25`.
  4. `supabase functions deploy credits`. `supabase/config.toml` sets `[functions.credits] verify_jwt = false`: the function checks the caller itself with `auth.getUser`. For its service key it reads `SUPABASE_SERVICE_ROLE_KEY`, or `SUPABASE_SECRET_KEYS` when the project's legacy keys are turned off (the first one present wins). Both are provided by the platform; check that one of them is set.
  5. Run the migration.
  6. Grant a test crew some credits: `select private.add_crew_credits('<crew id>', 2000, 'note', 'who granted it');`.
  7. **Check OpenRouter's limit behaviour** before real crews use it: confirm that a key at its limit (including one at the `0.0001` floor) gets a 402, and measure how fast a raised limit takes effect.

## Left to the builder

- The exact OpenRouter provisioning endpoints and fields. Check the current docs: create key with a limit, get key usage, update limit, disable.
- The edge function's file layout.
- How the 402 is detected in `src/lib/llm.ts` and the host's fetch path.
- The provider's model list, which should reuse the OpenRouter listing.
- The layout of the Credits group.
