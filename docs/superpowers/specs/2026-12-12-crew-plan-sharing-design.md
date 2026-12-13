# Crew plan and crew sharing: design

Date: 2026-12-12. Status: draft, waiting for approval.

## Why

Clowder stays free for one person. Money comes from groups that work together.
The paid features are: unlimited agent sharing, shared crew workspaces, admin rules,
one crew audit log, hosted AI credits, a cloud runner and cloud backup. This
design covers the first one: **the Crew plan and sharing inside a crew**. The
next step (not in this design) is a shared crew library ("publish an agent to
the crew"), which grows into crew workspaces.

## Pricing (decided by the owner of Clowder)

- Crew plan: **$15 a month for a crew of 2** (the owner plus 1 crewmate).
- **$7 a month for each extra crewmate.** A crew of 4 = $15 + $7 + $7 = $29.
- Billing is monthly (assumed; the owner may switch to yearly later).
- Payments are **not** in this design. Until a payment provider is chosen
  (Stripe or Paddle, still open), the number of seats is set by hand in Supabase.

## What users get

**Free (no crew, or a member of no paid crew):**
- Receive shared agents: unlimited.
- Send shared agents: **3 a month** (calendar month, UTC), to anyone.

**Crew plan (owner and every member):**
- Shares to **crewmates**: unlimited, never counted.
- Shares to people **outside the crew**: count toward the same 3 a month.
- Owner can invite people by email and remove members.
- Members can leave a crew.

## Goals

- A crew exists in Supabase with an owner, a number of paid seats, members and
  invitations.
- The share limit is enforced **in the database**, so a modified copy of the
  app can't skip it.
- The app shows the plan, the crew and the remaining free shares.

## Non-goals

- Taking payments, invoices, receipts (later, with Stripe or Paddle).
- Crew library, shared workspaces, admin rules, crew audit log (later steps).
- More than one crew per person.
- Changing what's inside a share (the package format stays the same).

## Anti-goals (a failure even if it works)

- Anyone ends up in a crew without saying yes.
- A user can raise their own seats, join a crew without an invite, or get around
  the monthly limit by calling Supabase directly.
- A crewmate sees another member's shares, agents or data. Being in a crew only
  gives: seeing the crew's name, owner and member list, and free shares to them.
- Existing free users lose anything they can do today, except sending more than
  3 shares a month.

## Constraints

- Supabase project `qutiabcfujyjfuewkqjh`; schema in `supabase/migrations/`.
  Follow the first migration's style: RLS on every table, column-level grants,
  `security definer` helpers in the `private` schema, identity from
  `auth.uid()` and the confirmed email from `private.my_email()` (never from
  the JWT or user metadata).
- Supabase calls run in the main process (`src/host/*`); the page talks to them
  through IPC (`electron/preload.cjs`, `src/desktop.d.ts`, `src/host/index.ts`).
  The page never sees the session token.
- Naming: the app already calls a user's **agents** "your team" ("Add to my
  team", "Team map"). The people feature must not be confused with that. In the
  UI it's always **"Crew plan"** and **"crewmates"** (people), never "team". The paying owner is the **crew captain**.

## Approaches considered

1. **Enforce in the database (chosen).** New tables, and the existing
   `agent_shares` insert trigger counts outside shares this month and refuses
   the 4th. Same pattern as today's "50 waiting" limit. Can't be bypassed.
2. Enforce only in the app. Simple, but a modified app or a direct API call
   skips it. Rejected: the to-do says paid features must be protected on the
   server.
3. Send shares through a Supabase Edge Function that checks the plan. Same
   protection as 1 with an extra moving part to deploy. Rejected.

## Design

### Database (new migration)

- `crews`: `id`, `owner_id` (unique: one crew per owner), `name`,
  `seats int` (total people including the owner; **0 = no paid plan**),
  `created_at`. Users may create their own crew and rename it; **`seats` is
  not writable by users** (no grant), only by the service role (by hand now,
  by the payment webhook later).
- `crew_members`: `crew_id`, `user_id`, `email`, `role` (`owner` | `member`),
  `joined_at`. Primary key `(crew_id, user_id)`, and `user_id` unique (one crew
  per person). The owner's row is added by a trigger when the crew is created.
- `crew_invites`: `id`, `crew_id`, `email` (lowercased, same check as
  `agent_shares.recipient_email`), `status` (`pending` | `accepted` |
  `declined` | `revoked`), `created_at`, `responded_at`.
- Helpers in `private`: `my_crew_id()`, `is_paid_crew(crew_id)` (seats ≥ 2),
  `crewmates(a, b)` (both members of the same paid crew).
- Rules (RLS and triggers):
  - A member reads their crew and its member list. Only the owner reads the
    crew's invites; the invited person reads invites addressed to them.
  - Only the owner invites, revokes invites and removes members.
  - An invite is refused when members + pending invites ≥ seats, or when the crew
    isn't paid.
  - The invited person (matched by confirmed email) accepts or declines. Accepting
    is refused if they are already in a crew or the seats are full by then.
  - A member can leave; the owner can't leave (they delete the crew instead,
    which removes everyone).
  - If seats drop (plan cancelled or lowered), nobody is removed automatically;
    the crew simply stops being paid when seats < 2, and new invites are refused
    while members ≥ seats. (Payment handling later decides what to do.)
- Share limit, in `private.agent_shares_before_insert()`:
  - If the recipient is a crewmate in a paid crew → allowed, not counted.
  - Otherwise count this sender's counted sends this calendar month (UTC).
    At 3 → refuse with a clear message and a distinct error code the app can
    recognise.
  - **Count from a send log, not from `agent_shares`:** a new table
    `share_sends` (`share_id`, `owner_id`, `counted`, `created_at`), written
    only by the trigger and not readable or writable by users. Deleting or
    revoking a share doesn't give a send back.
  - **Users delete share rows only after a failed upload.** The delete policy
    is narrowed to the caller's own share that is still pending and has no
    package in storage (`private.is_failed_upload`). The app's clean-up after a
    failed upload (`share.ts`) calls a new RPC `discard_failed_share(id)`, which
    applies the same check; if the server doesn't have it yet (PGRST202) the app
    falls back to a plain delete. An after-delete trigger removes the log entry
    whenever such a share goes, so a failed upload doesn't use up a send, and
    the released app (which deletes the row itself) keeps working whichever of
    the app and the migration ships first.
  - Counting starts when this ships: shares sent earlier don't count.
- An RPC `my_plan()` returns: plan (`free` | `crew`), crew name, role, seats,
  members, pending invites (owner only), invites addressed to me, and
  `shares_left` this month.

### Calls made while writing (check these)

- **There is one paid plan, the Crew plan.** No solo Pro plan (the owner of
  Clowder decided only the crew features are paid). So paid status can live in
  `crews.seats`; no separate plan table.
- **Only the owner sees pending invites.** They hold outsiders' email
  addresses; members see only the crew name, owner and member list.
- **A crew with no paid seats can't hold members.** "Create a crew" makes a
  crew with seats 0 so Clowder can switch it on. If its owner is invited to
  another paid crew and the own crew has no other members, accepting deletes
  the empty crew automatically.
- **Asking for seats is text only for now:** the Billing section says to
  contact Clowder to switch the Crew plan on. No request button until payments.

### Main process (`src/host/crew.ts`, new)

Thin wrappers over the Supabase client, like `share.ts`: `plan()`,
`createCrew(name)`, `renameCrew`, `invite(email)`, `revokeInvite(id)`,
`respondInvite(id, accept)`, `removeMember(userId)`, `leave()`,
`deleteCrew()`. Same `friendly()` error cleanup. IPC channels `crew:*`,
exposed as `window.desktop.crew` in `preload.cjs` and typed in `desktop.d.ts`.

### App (page)

- **Settings → Plan & billing** (`SettingsPanel.tsx` `Billing()`): shows Free or
  Crew plan, seats used ("2 of 3"), the price for the current size, and the
  shares left this month. With a paid crew: the member list, invite by email,
  pending invites (revoke), remove member; for members, "Leave". With no crew:
  "Create a crew" plus a note that seats are switched on by Clowder for now
  (no payment yet).
- **Invites to me**: shown in the same Inbox as "Shared with you" (state kept in
  `src/state/sharing.ts` style, polled with it), with Join / Decline.
- **Share window** (`ShareAgent.tsx`): a "Crewmate" badge when the email belongs
  to a crewmate; otherwise "2 of 3 free shares left this month". When none are
  left, the Send button explains why and points to the Crew plan.
- **Profile menu**: the "Plan & billing" line shows "Free" or "Crew · 3 people".

### Testing

- SQL tests against a local Supabase (`supabase start`) or a branch: every
  rule above, including the anti-goals (raising seats, joining without an
  invite, bypassing the limit by direct insert, revoke-and-resend).
- Host tests for `crew.ts` with a mocked client.
- In the app: create a crew, set seats by hand, invite a second Google account,
  accept, share both ways (not counted), share to an outsider 3 times, see the
  4th refused.

## Left to the builder

- Exact column names, indexes and error codes.
- Polling interval for the plan (reuse the share poll).
- Layout details of the Billing section, following the existing Settings style.
