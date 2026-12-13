# Crew agents (shared crew workspace): design

Date: 2026-12-12. Status: draft, waiting for approval.
Builds on the Crew plan and the Crew library (both live in Supabase
`qutiabcfujyjfuewkqjh`).

## Why

The Crew plan sells working as a group. The library copies an agent once and
updates it on request. A crew also wants agents that are *the same agent* for
everyone: when anyone improves its setup, or its work teaches it a lesson,
every crewmate's copy has that within a minute, with no Update button. This is
the "shared crew workspace" item on the paid list.

## Decided by the owner

- **What syncs (option B, narrowed):** the agent's **setup** and its **lessons
  and playbooks**. **Memory stays private** to each person: the agent's
  memory holds facts about the person it works for, so it never leaves their
  computer. **Chats stay private.**
- **How (approach 1):** crew agents stored in Supabase; the app checks for
  changes when the window gets focus and about every minute; local edits are
  sent right away.
- **Defaults accepted:** a "Share with crew" switch in the agent editor; a
  crew agent appears automatically for every crewmate; any crewmate can edit
  it; the latest edit wins field by field, with "Edited by …" shown; lessons
  from everyone are kept; leaving the crew or the crew no longer paying leaves
  everyone with a normal private agent as it was at that moment.
- Paid only (Crew plan, `seats >= 2`).

## Goals

- Turn an agent into a crew agent; every crewmate gets it automatically.
- Setup edits by anyone reach everyone within about a minute (and at once on
  window focus).
- Lessons and playbooks learned or written by anyone's copy reach everyone;
  deletions and playbook edits too.
- Each person's chats, memory, files, model and computer stay theirs.
- Access enforced in the database: only current members of a paid crew can
  read or change a crew agent.

## Non-goals

- Instant (live connection) updates: a later add-on.
- Syncing memory, chats, threads, files, automations or usage.
- Per-agent permissions (who may edit): that's "Admin rules", later.
- Edit history / undo of crew changes; merging two edits of the same text
  field (the latest wins).
- The team-wide "shared with every agent" lessons (`_team`) stay local.

## Anti-goals (a failure even if it works)

- Any memory note, chat, file or personal setting reaching a crewmate.
- A crewmate's sync wiping lessons they had, or a stale copy overwriting a
  newer edit made by someone else.
- An ex-member, unpaid crew or outsider reading or changing a crew agent.
- A deleted crew agent reappearing on its own.

## Approaches considered

1. **Crew agents in Supabase + polling (picked).** A `crew_agents` row holds
   the shared setup with a per-field "last edited" stamp; lessons and
   playbooks are one row each. The app polls on focus and every ~60 s and
   pushes edits right away. Reuses the library's sanitising and paid-crew rules.
2. **Same with Supabase Realtime.** Instant, but a live connection to keep
   healthy; can be layered on 1 later.
3. **Self-updating library entries.** Only the publisher could change the
   agent and lessons wouldn't flow back; misses the point of B.

## Design

### What is shared vs kept (per copy)

> Changed in the build: `subtitle` is not shared (the app fills it from the latest chat reply), and lessons/playbooks are sent with source "crew" (shown as "crew · <who added it>").

- **Shared setup fields:** name, colours (from/to), role,
  instructions, skills (carried inline as name/emoji/description/
  instructions, matched to identical local skills like `planImport`),
  slash commands, disabled tools, thinking, check before done, learning.
- **Kept per copy (never sent):** model and backup models, engine (external
  CLI agent), memory and memory upkeep switches and all memory files,
  threads and chats, files and working folder, automations, budget,
  workplace/computer and browser settings, voice settings, pinned/hidden,
  lesson usage counts.
- Incoming setup is untrusted: it goes through the same sanitising as
  `planImport`/`planUpdate` (`readSetup`).

### Database (new migration)

- `crew_agents`: `id`, `crew_id` (FK crews, cascade), `created_by`, `setup`
  jsonb (the shared fields), `field_edits` jsonb (per field: `{ at, by_name }`),
  `version bigint` (bumped on every change), `deleted_at` (a crew agent that
  stopped being shared; kept as a tombstone so copies know), `created_at`,
  `updated_at`. Limit 50 live crew agents per crew; `setup` size capped.
- `crew_agent_learned`: `id` uuid, `crew_agent_id` (FK, cascade), `kind`
  ('lesson' | 'playbook'), `body` jsonb (lesson: text, tags, source;
  playbook: name, when, steps), `added_by_name`, `version bigint`,
  `deleted_at`, `updated_at`. Caps per crew agent: 150 lessons, 60 playbooks
  (live rows), same as an agent's local caps.
- A per-crew `change_seq` (sequence or counter) stamped into `version` on
  every write, so a client can ask "what changed since N".
- Reads: RLS select for members of the row's crew while it's paid (reuse
  `private.my_paid_crew_id()`). No direct writes; RPCs only, identity from
  `auth.uid()`:
  - `crew_agent_create(setup jsonb) → { id, version }`
  - `crew_agent_edit(id, patch jsonb) → version`: only listed shared fields;
    each field in the patch gets `field_edits[field] = { at: now(), by_name }`;
    server time decides "latest".
  - `crew_agent_stop(id)`: creator or captain; sets `deleted_at` (copies
    become private agents).
  - `crew_learned_add(crew_agent_id, kind, body) → { id, version }`, refusing a
    lesson whose normalised text (or a playbook whose name) is already live,
    returning the existing id instead.
  - `crew_learned_edit(id, body)` (playbooks), `crew_learned_delete(id)` (any
    crewmate).
  - `crew_changes(since bigint) → { version, agents[], learned[] }`: everything
    in the caller's crew with `version > since`, including tombstones.

### App: sync (main process, `src/host/crewSync.ts`)

- Runs only when signed in and in a paid crew. Polls `crew_changes(since)` on
  window focus and every 60 s; keeps `since` per account in userData.
- **Lessons and playbooks** live where they do today (`learned.json` per
  agent). Each lesson/playbook in a crew agent carries `crewId` once synced.
  - Local add (by the agent's tools, the editor, or a share) → pushed with
    `crew_learned_add`; the returned id is stamped as `crewId`. Unsynced ones
    are retried on the next poll (offline-safe).
  - Local delete / playbook edit → `crew_learned_delete` / `crew_learned_edit`.
  - Pulled rows: add missing ones (without evicting the person's own — the
    same "only adds under the cap" rule as `mergeShared`), apply edits, remove
    tombstoned ones. Usage counts stay local.
- **Setup** is owned by the page: `src/state/crewAgents.ts` pushes a changed
  shared field with `crew_agent_edit` right after `updateBot` changes it
  (debounced ~1 s), and applies pulled setup by fields: a pulled field
  replaces the local value unless that field has a local edit not yet
  acknowledged.

### App: screens

- Agent editor: **Share with crew** switch (paid crews only). On: creates the
  crew agent from this agent (setup + its current lessons and playbooks) and
  links the local agent (`bot.crewAgent = { id, version }`). Off on a crew
  agent: **Stop sharing** (creator or captain), confirm "Everyone keeps a
  private copy as it is now."
- A crew agent shows a small "Crew" badge in the sidebar and, in the editor,
  "Shared with your crew · edited by B, 2 min ago".
- New crew agents appear in the sidebar automatically with a one-line toast
  "B shared Researcher with the crew".
- Deleting a crew agent on your own computer: "Remove it just for you" (it
  won't come back; kept in a per-account list) — or, for the creator or
  captain, "Stop sharing it with the crew".

### Edge cases

- Leaving the crew / crew stops paying / crew deleted: sync stops; every copy
  keeps its last state, loses the Crew badge and becomes a private agent.
- Rejoining a crew: crew agents appear again (fresh copies), except ones you
  removed for yourself.
- Two crewmates edit the same field within a poll: the one the server
  received last wins; the other sees it change on the next poll.
- The same lesson learned on two computers at once: the server keeps one
  (normalised text match); both copies end up with that one.
- A crew agent and the library: publishing a crew agent to the library is
  allowed (it's just a package); library copies aren't crew agents.

## Builder's calls (from the design review)

1. **Unpaid is a pause, leaving is a break.** A crew that drops below 2 seats
   (a payment hiccup) pauses sync: copies keep their `crewAgent` link and show
   "Crew paused"; sync resumes where it stopped when the crew pays again. Only
   leaving the crew (or the crew being deleted, or the crew agent being
   stopped) removes the link and makes the copy a normal private agent. The
   app tells the two apart from `my_plan()` (no crew vs crew with seats < 2).
   Without this, every payment hiccup would duplicate every crew agent.
2. **Lists merge by item, not as one value.** Skills, slash commands and
   disabled tools sync as add/remove of single items (each skill and command
   has a crew item id), so one crewmate's edit never replaces the whole list,
   and an item a crewmate's computer can't use (an MCP server they don't
   have) stays in the crew list. A pulled skill whose text changed updates the
   local skill linked to that crew item in place (no pile of copies); editing
   that skill's text locally pushes the change.
3. **For a crew agent, every lesson and playbook is a crew one.** New ones are
   pushed; the server keeps at most 150 lessons and 60 playbooks, the same as
   the local caps, so copies hold the same set. When the crew agent is full, a
   new lesson is refused and the agent is told "This crew agent's lessons are
   full; remove one first" (it isn't retried forever). A local trim never
   deletes for the crew; crew agents skip the local trim.
4. **One copy per person, not per computer.** A crew agent's local id is
   derived from the crew agent id (`crew-<uuid>`), so the user's own device
   sync merges it instead of making duplicates; the "removed just for me" list
   lives in the synced workspace settings, so a removal holds on every computer.
5. **A stale edit can't overwrite a newer one.** `crew_agent_edit` sends, for
   each field (and each list item), the version it was last seen at; the
   server skips anything changed since by someone else, and returns what it
   skipped. The page then takes the newer value on the next pull and shows
   "B changed this meanwhile" once. This is how the anti-goal "a stale copy
   overwriting a newer edit" is kept.

## Tests

- pgTAP: members of paid crews read; outsiders, unpaid, ex-members can't;
  edit only touches allowed fields and stamps `field_edits`; `crew_changes`
  returns only newer rows incl. tombstones; caps; duplicate lesson returns the
  existing id; stop sharing by creator or captain only.
- Check scripts: host sync (push unsynced lessons, apply pulled adds/edits/
  deletes without evicting own lessons, offline retry); page setup merge
  (pulled field vs unacknowledged local edit; personal fields never sent or
  overwritten).
- Typecheck; screens in the browser with stubs; a local two-user end-to-end
  run like the library's.

## Left to the builder

Exact column checks, RPC error wording, debounce and poll timing within the
stated bounds, how `since` is stored, and badge/toast styling within the
existing sidebar and editor styles.
