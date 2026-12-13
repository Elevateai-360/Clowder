# Payments (Paddle): design

Date: 2026-12-13. Status: draft for review. Decided by the user in conversation: Paddle (selling from India), checkout approach A, individuals can buy credits for themselves and captains for the crew, crew credits are spent before a person's own. Everything marked *my call* is mine.

## Intent

The Crew plan and Clowder credits exist, but nobody can pay for them: seats and credits are set by hand with SQL in the dashboard. This makes them buyable, so Clowder earns money from the two things that cost us money or that we sell (`docs/todo.md`, paid item 9).

Selling from India rules out Stripe (invite-only for new Indian businesses). Paddle is a merchant of record: it is the legal seller, collects and pays sales tax and VAT everywhere, and pays us out. Dodo Payments was the runner-up.

## Goals

- **Crew plan subscription.** A captain upgrades their crew from Plan & billing: $29 a month for 2 seats, billed monthly. The user's breakdown: $15 for the team plan, $10 of Clowder credits for the crew, $5 Clowder platform charge. Each extra seat is $7 a month and adds no credits (*my call*). The crew is on the Crew plan within seconds of paying.
- **Monthly crew credits.** Every paid billing period (the first payment and each renewal) adds $10 of credits to the crew, once per Paddle transaction. Seat-change charges add none. They don't expire while unused, like packs (*my call*: simpler than a monthly reset, and nobody loses what they paid for). A refunded plan payment removes that month's unspent credits, the same rule as a refunded pack.
- **Seats.** The captain adds or removes seats; Paddle charges or credits the difference for the rest of the period.
- **Cancel and failed payments.** Cancelling keeps the plan until the end of the paid period, then the crew drops to free. A payment that Paddle finally gives up on does the same. Everything a lapsed crew already does (pause crew-agent sync, refuse credits) then applies unchanged.
- **Credit packs.** Anyone signed in can buy credits for themselves. A captain can buy credits for the crew. Packs: $10, $25 (*my call*: a $5 pack loses money after Paddle's $0.50 fixed fee), one-time payments, priced in US dollars. Credits don't expire (*my call*).
- **Personal credits.** A person with their own credits can use "Clowder credits" with no crew at all. In a crew, the crew's credits are used first, then their own (user's decision). Their own credits are never spent by anyone else and stay with them if they leave the crew.
- **Receipts, invoices, card changes, cancelling:** Paddle's own customer portal, linked from Plan & billing. We build none of it.
- **Nothing a client says decides what was bought or who gets it.** Only Paddle's signed notifications change seats or balances.

## Non-goals

- Yearly billing, trials, coupons, team invoicing by bank transfer. *My call: later, if asked.*
- Paying in rupees as a separate price list. Paddle shows local currency at checkout from the dollar prices. *My call.*
- Automatic top-up when credits run low. *My call: later.*
- Cloud runner and cloud backup (separate to-do items).
- Changing the crew rules, crew agents or the credit-limit maths beyond what personal credits need.

## Anti-goals

- Credits or seats granted without a payment, or the wrong person/crew credited.
- The same Paddle event applied twice (a retried webhook doubling credits).
- A paying captain left on the free plan because a webhook was missed, with no way to recover.
- Personal credits leaking into the crew pool, or crew credits into a personal balance.
- Any Paddle secret (API key, webhook secret) on a user's computer or the website.

## Approaches

**How a purchase is made and credited** (decided in conversation):

1. **Server-created checkout + a payment page on the website (chosen).** The app asks a new Edge Function to create a Paddle transaction. The function fills in who is buying and what (from the caller's sign-in and the crew tables) as the transaction's `custom_data`, and returns Paddle's checkout link. The link opens the website's payment page, whose Paddle.js script shows the checkout. Paddle's signed webhook then tells the server what was paid. The buyer can't change what the purchase credits.
2. Paddle hosted checkout links with the buyer in the URL: no server step, but the URL decides who is credited and anyone could edit it; seat changes don't fit. Rejected.
3. Checkout inside the app window: still needs the approved domain, and buyers trust a card form in their own browser more. Rejected.

**How personal credits sit next to crew credits** (*my call*):

1. **Two keys per person (chosen).** Crew credits keep the existing per-crewmate key and even split, untouched. Personal credits get a separate personal OpenRouter key per user, whose limit is simply its usage plus the person's own remaining balance (one key, no split). The app uses the crew key first; when the crew key is refused for lack of credits (after the existing resync and retry), it switches to the personal key. Every key's spend belongs to exactly one balance, so nothing needs to be apportioned.
2. One key per person that draws from both balances, with each sync attributing the new usage to the crew first, then the person. One key fewer, but the accounting depends on recording each sync's crew share exactly and gets hard to audit or correct. Rejected.

## How

### Paddle setup (user, once)

- A Paddle account (sandbox first; live after Paddle's review).
- Products and prices, created by the user in the Paddle dashboard (the IDs go into function secrets):
  - Crew plan: a $29/month base price (quantity 1) and a $7/month extra-seat price (quantity = seats − 2).
  - Credit packs: one-time prices of $10, $25.
- `CREDITS_MARKUP` stays one setting for all credits (monthly, packs, personal), default 1.25. Raising it is a secret change, no release (*my call*).
- A client-side token (public; goes in the website's payment page), an API key and a webhook secret (server only).
- The website domain approved under Checkout → Website approval, and the payment page set as the default payment link.
- A webhook destination pointing at the `paddle-webhook` function, subscribed to the transaction, subscription and adjustment events the function handles.

**Domain:** `clowder-website.vercel.app` is a shared Vercel domain; Paddle's live review may refuse it. A custom domain pointing at the same Vercel site is the safe route. Sandbox works on any HTTPS address.

### Server

**Migration** `supabase/migrations/<timestamp>_payments.sql` (a new file; `hosted_credits` is live and must not be edited):

- `public.crew_subscriptions`: one row per crew: `crew_id`, `paddle_subscription_id` (unique), `paddle_customer_id`, `status` (Paddle's), `seats`, `current_period_end`, `cancel_at_period_end`, `updated_at`, the last applied Paddle `occurred_at`. Members of the crew can read their crew's row; nobody writes it except the service role.
- `crews.seats` stays the one thing the rest of the app reads. The webhook sets it from the subscription (seats while active or past due, 0 once canceled). Seats set by hand (no subscription row) keep working, for comped crews. *My call.* A comped crew (seats ≥ 2 with no subscription) isn't offered Upgrade and `checkout` refuses a plan for it, so a payment can never overwrite or later zero a comp.
- **Captain and crew lifetime.** There is no captain transfer today; a captain can only delete the crew. `delete_crew` refuses while the crew has a subscription that hasn't ended: "Cancel the Crew plan in Manage billing first. You can delete the crew once it ends." *My call.* The subscription belongs to the captain's Paddle customer, so only they see it in the portal.
- Personal credits: `public.user_credit_grants` (`user_id`, `cents`, `note`, `granted_by`, `at`, `paddle_transaction_id` unique nullable) and `private.user_credit_keys` (one personal OpenRouter key per user, tombstone-style like the crew keys). `private.add_user_credits(user, cents, note, granted_by)` for hand grants.
- `crew_credit_grants` gains `paddle_transaction_id` (unique, nullable) so a paid pack is recorded once.
- Refunds remove unspent credits: a refund inserts a negative grant capped at what's left, so a balance never goes below what was already spent. This needs the `cents > 0` check on `crew_credit_grants` relaxed to `cents <> 0` with a check that negative rows carry a Paddle reference. *My call: refunds of spent credits are absorbed, not clawed back.*
- `private.paddle_events`: processed Paddle event IDs, so a retried webhook is applied once.
- `private.paddle_checkouts`: every transaction the billing function creates (`paddle_transaction_id`, `kind`, `user_id`, `crew_id`, pack or seats, `created_at`, `applied_at`). It is what recovery reads (below). *My call.*
- Service-role-only functions for the webhook and the billing function, in the existing style (security definer, `set search_path = ''`, revoked from public/anon/authenticated). Audit: new `crew_events` kinds for plan started / seats changed / plan ended by payment, and `credits_added` with actor "Paddle" for crew packs.

**Edge Function `billing`** (caller's Supabase sign-in, `verify_jwt = false` and `auth.getUser` like `credits`):

- `checkout {item}` where item is one of:
  - `crew_plan {seats}`: captain of a crew without an active subscription; seats ≥ max(2, current members).
  - `crew_credits {pack}`: captain of a paid crew.
  - `my_credits {pack}`: anyone signed in.
  Creates a Paddle transaction with the right prices and quantities and `custom_data = {kind, user_id, crew_id?}`, and returns its checkout URL.
- `seats {seats}`: captain with an active subscription; updates the subscription's extra-seat quantity with prorated immediate billing. Refuses fewer seats than current members ("Remove a crewmate first."). The new seat count takes effect when Paddle's webhook confirms it.
- `portal`: returns a Paddle customer portal link for the caller's own Paddle customer (receipts, card, cancel).
- `status`: the caller's subscription summary (status, seats, renews/ends on, pending cancel) for Plan & billing.
- Exact user-facing errors live in the plan; all are plain sentences, never Paddle's raw text.

**Edge Function `paddle-webhook`** (no sign-in; `verify_jwt = false`):

- Verifies the `Paddle-Signature` header (HMAC-SHA256 with the webhook secret, timestamp within 5 minutes) before reading anything; otherwise 400.
- Skips event IDs already in `private.paddle_events`.
- `transaction.completed` for a credit pack: adds a grant (crew or personal, from `custom_data`) once per transaction.
- `transaction.completed` for a Crew plan billing period (Paddle origin `api` for the first payment, since our `billing` function creates the transaction, and `subscription_recurring` for renewals; the transaction must include the plan price): adds the $10 monthly crew grant (1000 cents) once per transaction. Other subscription transactions (seat-change proration) add nothing. A renewal credits only a subscription that is already ours (never through `custom_data`), so a duplicate subscription earns nothing.
- `subscription.created` / `subscription.updated`: upserts `crew_subscriptions` and sets `crews.seats`; ignores events older than the last applied `occurred_at` for that subscription (Paddle doesn't promise order).
- `subscription.canceled`: seats 0.
- `adjustment.created` / `adjustment.updated` for an approved refund of a credit pack: removes unspent credits as above; for a refunded plan payment, removes that payment's unspent monthly credits.
- A `custom_data` that doesn't match a real user or crew is logged and acknowledged (200) so Paddle stops retrying; nothing is granted.
- Any other failure returns 500 so Paddle retries.
- **Recovery** (*my call*): if a webhook is missed for good, the billing function's `status` looks at the caller's own unapplied rows in `private.paddle_checkouts` from the last 30 days, reads each transaction (and, for a plan, its subscription) from Paddle's API, and applies any that completed, through the same code and the same once-only guards as the webhook. This covers credit packs as well as the plan, so neither a paying captain nor a credit buyer is stuck.
- **The crew changed between checkout and payment** (*my call*): money was taken, so it is always credited. A crew pack for a crew that still exists goes to that crew even if it lapsed meanwhile (the credits wait for the plan to come back). If the crew is gone, the pack goes to the buyer's own credits. A plan payment for a crew that is gone is logged for a manual refund in Paddle.

**Credits function changes** (`supabase/functions/credits`):

- The `key` action returns the crew key (as now, when the caller is in a paid crew with credits) and/or the personal key (when they have personal credits), each with its remaining balance.
- Personal key: created on first use, limit = usage + own headroom, never sent as 0 (same `0.0001` floor), disabled when the balance reaches zero and re-enabled on top-up.
- `status` adds the person's own balance and this month's personal spend, priced with the same `CREDITS_MARKUP`. Only the person sees their own credits; the captain sees crew spend only. *My call.*
- A person with no crew and no personal credits gets "Buy Clowder credits to use them." (*my call*).

### Website (`D:\personal-projects\crowdler-website`, Vite, deployed to Vercel)

- `/pay/`: loads Paddle.js with the client-side token and the right environment (sandbox or live); Paddle.js opens the checkout from the `_ptxn` in the URL. On completion it shows "Payment done. You can go back to Clowder." Nothing else on the page.
- `/pricing/`: Free (everything local, your own keys), Crew plan ($29/month for 2, with $10 of credits each month, +$7 per extra crewmate), Clowder credits (packs).
- `/terms/`, `/refunds/`, `/privacy/`: plain pages naming Paddle as the merchant of record, as Paddle's review requires. Drafted by us; the user has them checked (we are not lawyers).
- Linked from the site's footer. New pages follow the site's `DESIGN.md`.
- Built with the site's existing Vite multi-page setup (add inputs in `vite.config.js`).

### App

- **Plan & billing, free crew (captain):** "Upgrade to the Crew plan" with a seat picker (minimum 2, at least the current members) and the price shown live; opens the browser.
- **Plan & billing, paid crew (captain):** plan, seats, "renews on" / "ends on", Change seats, Manage billing (portal). Crewmates see the plan read-only, as today.
- **Credits:** captain: "Buy crew credits" (packs). Everyone: "Your own credits" with balance and "Buy credits" (packs). The old line "Credits are added by Clowder for now" goes.
- **After the browser opens:** the screen shows "Finish paying in your browser…" and refreshes the plan and credits when the window regains focus and every few seconds for up to 10 minutes (*my call*), then shows the new state.
- **Clowder credits provider:** shown to anyone with a usable balance (crew or own), not only paid crews. The host keeps both keys in memory (cleared on user change, as now) and falls back from the crew key to the personal key as described. Out-of-everything message: "You're out of Clowder credits. Buy more in Plan & billing."
- Paid-plan price constants stay in `src/lib/crew.ts` (`CREW_BASE_PRICE` 15 → 29, plus the monthly credit amount, shown in Upgrade); the app never sends prices to the server, only the item and seats or pack.

## Constraints

- Builds on the unmerged `hosted-credits` branch. The credits live test (in `docs/todo.md`) should pass and the branch be merged before the credit-pack part ships.
- Never edit applied migrations (everything through `20261213090000_hosted_credits.sql` is live).
- SQL style and tests as before: security definer, `set search_path = ''`, revoked from public/anon/authenticated; pgTAP.
- Edge Function logic in plain TypeScript modules with injected Paddle and OpenRouter fetches, tested by the repo's esbuild + node checks, like `credits/logic.ts`. Signature verification gets its own checks (good, tampered, stale timestamp, missing header).
- Paddle environment chosen by a secret (`PADDLE_ENV=sandbox|live`); all Paddle IDs and secrets are function secrets, never in the repo.
- `npm run typecheck` only (no emitting tsc). LF line endings.
- The website isn't a git repo; changes there are files on disk that the user deploys to Vercel.
- Go-live steps are the user's: Paddle account and review, products and prices, secrets, deploying both functions, the migration, the webhook destination, the domain.

## Left to the builder

- Exact Paddle API calls and fields (transactions, subscriptions update with proration, customer portal sessions, adjustments), checked against Paddle's current docs.
- The file layout of the two functions and the split into pure logic and wiring.
- The Plan & billing layout for the new rows, within the existing Settings style.
- The website pages' visual design within `DESIGN.md`.
