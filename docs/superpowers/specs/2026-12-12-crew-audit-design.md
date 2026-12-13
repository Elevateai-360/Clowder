# Crew audit log: design

Date: 2026-12-12. Status: written after the user said "just dive in". The user opted out of questions, so every call below is mine and is marked as such.

## Intent

The Crew plan's next paid feature (`docs/todo.md`, paid item 5: "One crew audit log"). The captain of a paid crew gets one place to see what happened across the crew: who joined, who shared what, who changed a crew agent, who published to the library, and who changed the rules. It backs up the admin rules. Rules say what's allowed, and the log shows what was done.

## Goals

- One list of crew events, newest first, readable by the captain while the crew is paid (seats >= 2).
- Events are recorded by the server, so no app can skip or fake them. Nobody can edit or delete an event, the captain included.
- Each event reads as a plain sentence: "Maya changed Brody: instructions, skills · 2h ago".
- Crewmates are told that the captain can see crew activity (Settings line), so nothing is hidden from them.

## Non-goals

- **Activity on each person's computer.** Tool runs, approvals, files, chats and memory stay in the local Audit log (Settings → Audit log), which stays free and local (`docs/todo.md`: "Never paid (safety)"). Nothing new is uploaded. *My call: uploading personal activity is a trust decision the user hasn't made.*
- The contents of anything. The log holds names, emails, field names and counts, never instructions text, skills text or agent files.
- Lessons and playbooks. They are never limited, and they would flood the log.
- Export, search, alerts and a crewmate view. *My call: YAGNI for a first version; the captain can filter by person.*

## Anti-goals

- A log a captain can quietly clean up.
- A log that leaks a crewmate's private agent content.
- Noise: a crew agent edited 40 times in an afternoon must not produce 40 rows.

## What gets recorded

| Event | When |
|---|---|
| `crew_created`, `crew_renamed` | crew created; name changed |
| `seats_changed` | seats changed (old → new) |
| `rules_changed` | `crews.rules` changed (which keys, old → new) |
| `invite_sent`, `invite_revoked`, `invite_accepted`, `invite_declined` | crew invite created or its status changed |
| `member_left`, `member_removed` | crew member row deleted (left if the actor is the member, else removed) |
| `agent_shared_with_crew`, `crew_agent_changed`, `crew_agent_stopped` | crew agent created; setup changed; `deleted_at` set |
| `library_published`, `library_updated`, `library_removed` | library entry's `version` goes 0 → 1, or goes up again; entry deleted |
| `agent_shared` | a member of a paid crew inserts an `agent_shares` row (detail: recipient email, crewmate or outside); nothing is logged while the crew is lapsed |

- **Coalescing.** `crew_agent_changed` by the same person on the same agent within 10 minutes replaces the latest row: the old row is deleted and a new one with the merged field names is inserted, so `id` order always matches `at` order. *My call: 10 minutes.*
- **Field names, not values.** Shared paths are reduced to their top-level names: `skills.abc` → `skills`, `commands.x` → `commands`.
- **Rules.** `rules_changed` stores old and new values. They are small enums and safe to show.
- **Failed uploads.** A share whose upload fails and is then discarded still shows as "shared": the `agent_shares` row was written. Accepted (Ruling 2).

## How

*My call:* `after` triggers on the existing tables (`crews`, `crew_invites`, `crew_members`, `crew_agents`, `crew_library`, `agent_shares`), in one new migration.

The live RPCs (`create_crew`, `crew_agent_edit`, `library_finish_publish`, and so on) are not redefined. Every write already goes through those tables, so triggers catch every path, including future RPCs.

- **Table.** `public.crew_events`:
  - Columns: `id bigint identity`, `crew_id` (cascade on crew delete), `at timestamptz`, `actor_id uuid null`, `actor_name text` (a snapshot, so removed members still read right), `kind text` (checked against the list above), `subject text null` (an agent name or an email), `detail jsonb` (small, size-capped).
  - Access: RLS on, no grants to anon or authenticated. Rows are written only by the security-definer trigger functions. Nobody gets update or delete.
- **Actor.** `auth.uid()` at trigger time; it is null for service or dashboard writes, which show as "Clowder". `actor_name` comes from the profile name, else the email, else "Someone". This reuses `private.crew_agent_user_name` if it fits.
- **Read RPC.** `public.crew_activity(before bigint default null, member uuid default null, page int default 50)` returns rows newest first, plus the id to page from.
  - Captain of a paid crew only. Anyone else gets 42501: "Only the captain can see crew activity." A lapsed crew gets 42501: "Crew activity is only for crews on the Crew plan."
  - Revoked from public and anon. `page` is clamped to 1..100.
- **Retention.** Rows older than 400 days are deleted when new rows are written for that crew, capped per write, and `crew_activity` never returns them. *My call: a year plus slack.*
- **App.**
  - Host `crew.activity(opts)` behind IPC `crew:activity`; preload `window.desktop.crew.activity(opts)`.
  - Page-side, a pure `describeEvent(e): { text, at }` in `src/lib/crewActivity.ts` that turns each kind into the sentence.
  - UI: in Settings → Plan & billing → crew section, the captain gets a "Crew activity" row that opens a panel. It lists events grouped by day, has a "Everyone / <member>" filter, and a "Show older" button. Empty state: "Nothing yet. Shares, edits and rule changes will show here." Crewmates get the line "Your captain can see crew activity: who joined, which agents were shared and with whom (including outside the crew), and changes to crew agents, the library and rules. Nothing on your computer is included."

## Constraints

- Never edit applied migrations (crew_plan, crew_library, crew_agents and crew_rules are live). One new migration, `20261212200000_crew_audit.sql`.
- SQL style: security definer, `set search_path = ''`, revoke from public and anon.
- pgTAP tests via `supabase test db`.
- `npm run typecheck` only, never an emitting tsc. LF line endings.
- The trigger must never block the original write: an event that fails to record must not fail a share or an edit. *My call:* wrap the insert in its own `begin … exception when others then null; end`, so a log failure can never break the product.

## Left to the builder

The exact sentence wording per kind (plain, past tense, names first), the panel's layout within the existing Settings style, and the index choice (`crew_id, id desc`).
