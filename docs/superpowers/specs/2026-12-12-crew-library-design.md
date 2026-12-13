# Crew library: design

Date: 2026-12-12. Status: draft, waiting for approval.
Builds on `2026-12-12-crew-plan-sharing-design.md` (the Crew plan, live in
Supabase `qutiabcfujyjfuewkqjh`).

## Why

The Crew plan is Clowder's only paid plan, and everything in it is about working
as a group. Sharing an agent today is one copy to one email. A crew wants a
shared shelf: put an agent up once, and every crewmate (including people who join
later) can add their own copy whenever they like. When the publisher improves the
agent, crewmates take the improvement without losing their own work. This is the
first step toward crew workspaces, where agents stay in sync on their own.

## Decided by the owner

- **A shelf, not a broadcast.** An agent stays in the library until it's taken
  off. Anyone in the crew can add it, any time, including future crewmates.
- **Publishers can put up new versions.** Crewmates who added it see
  "Update available".
- **Update refreshes the setup and keeps their work.** Clicking Update replaces
  the agent's setup with the new version's and adds any new lessons and
  playbooks. Their threads, memory, files and automations stay as they are.
- Paid only (Crew plan).

## Goals

- Publish an agent to the crew library from the Share window.
- A Crew library view listing what's on the shelf, with Add / Added / Update.
- Publish a new version of an agent you published; crewmates update in one click.
- Take an agent off the shelf (publisher or captain).
- All access enforced in the database and storage policies, not the app.

## Non-goals

- Live sync (agents updating on their own): that's crew workspaces, later.
- Editing someone else's library agent, comments, ratings, folders, search.
- Version history or rollback: only the current version is kept.
- Payments (seats are still set by hand).

## Anti-goals (a failure even if it works)

- An update that deletes or overwrites a crewmate's threads, memory, files,
  automations, name, model or working folder.
- Anyone outside the crew (or in an unpaid crew, or who left) able to list or
  download library packages.
- Secrets leaving the machine: the package goes through the same `scrub` as shares.

## Approaches considered

1. **Library rows + per-entry storage folder + "update" as a setup merge (picked).**
   A `crew_library` table with one row per agent and a current version number;
   packages in a new storage bucket under `<crew>/<entry>/`. Crewmates' copies
   remember which entry and version they came from. Reuses the share packer,
   scrubber and importer.
2. **Reuse `agent_shares`, one share per crewmate.** No shelf for future
   crewmates and no versions; rejected by the owner (option A).
3. **Store the agent as rows (JSON per field) and sync fields live.** That's the
   workspace feature; much bigger, and live sync isn't wanted yet.

## Design

### Database (new migration)

- `crew_library`: `id`, `crew_id` (FK crews, cascade), `publisher_id`
  (FK auth.users, cascade), `publisher_email`, `publisher_name`, `agent_name`,
  `summary` jsonb (same shape and size check as shares), `size_bytes`,
  `version int` (current; **0 = never finished**), `pending_version int null`
  (an upload in progress), `created_at`, `updated_at`.
- *Builder's call:* an entry with `version = 0` is visible only to its publisher
  (so a failed first upload never shows crewmates a card that can't be added),
  and counts toward the 100-entry limit only once finished.
- Reads: RLS select for members of the entry's crew **while the crew is paid**
  (`private.my_crew_id()` and `private.is_paid_crew`). No insert/update/delete
  grants: every change goes through `security definer` RPCs that take identity
  from `auth.uid()` only, like the Crew plan RPCs.
- RPCs (all require the caller to be in a paid crew):
  - `library_begin_publish(entry uuid null, agent_name, summary, size_bytes)`
    → `{ id, version }`. `entry` null = new entry; otherwise the caller must be
    its publisher. The new number is `greatest(version, pending_version) + 1`,
    so a retry after a failed upload always gets a fresh path and never needs
    to overwrite. Sets `pending_version`. Limit 100 finished entries per crew.
    The app saves the agent's `libraryEntry` stamp right after begin, so a
    retry continues the same entry instead of making a new one.
  - `library_finish_publish(entry uuid, version int)`: the package for that
    version must exist in storage; makes it current (`version`, `agent_name`,
    `summary`, `size_bytes`, `updated_at`), clears `pending_version`.
  - `library_remove(entry uuid)`: publisher or captain; deletes the row (the
    app then removes the files; see storage).
  - "Publish update" for an entry that no longer exists (removed by the
    captain) clears the stamp and publishes a new entry.
- When a crewmate leaves or is removed, their published entries **stay** (the
  crew keeps them; the captain can remove them). When the crew is deleted, the
  cascade removes the rows.

### Storage (new private bucket `crew-library`, 50 MB per file)

- Path: `<crew_id>/<entry_id>/v<version>.json.gz`.
- Upload: only the entry's publisher, only to `v<pending_version>`, no upsert.
- Download: members of that crew while it's paid, current version only.
- Delete: the publisher or captain of that crew, for any version that isn't
  current; and any member of that crew for files whose entry row is gone
  (after Remove there is no row left to say who published it). The app deletes
  older versions after a new one is finished, and all files after Remove.
- Leftover files from a failed upload are harmless (unreadable, not current)
  and are cleaned up on the next publish of that entry.

### App: publishing

- Share window: when the user is in a paid crew, a choice at the top:
  **A person** (today's flow) / **Crew library**. Same parts picker, same
  scrub and size limit. Library sends never count toward the 3 free shares.
- If this agent is already on the shelf from this user (the agent remembers
  `libraryEntry` it was published as), the button reads **Publish update**
  and makes a new version; otherwise **Publish to crew library**.
- Main process: `library:*` IPC in `src/host/library.ts` (begin → upload →
  finish; on a failed upload, nothing becomes current, and the next publish
  retries).

### App: the library view

- A **Crew library** item in the sidebar's tools list, shown only to members of
  a paid crew, opening a panel (sheet) with one card per agent: name, publisher,
  version and "updated 2 days ago", what's inside (summary), and one button:
  - **Add** (not added on this computer),
  - **Added** (disabled, up to date),
  - **Update** (added, but an older version), with "Update available" text.
  - **Remove from library** in a small menu, for the publisher and the captain.
- The sidebar item shows a small count of updates available. No pop-ups.
- Add uses the existing import (`planImport`, folder picker, `writeLocal`) and
  stamps the new agent with `library: { entryId, version, skillIds, commands }`.

### App: Update (the merge)

A pure function in `src/lib/agentImport.ts`, `planUpdate(state, bot, snapshot)`,
returns the changed agent plus notes, using the same sanitising as `planImport`.

- **Replaced with the new version's:** role, instructions, disabled tools,
  thinking, check before done, learning, memory and memory upkeep switches,
  voice settings, colours, subtitle, and `engine` (whether an external CLI
  agent answers; only presets this Clowder knows, as in `planImport`; when the
  new version has no engine, the agent answers with the crewmate's own model).
- **Skills and slash commands, merged (builder's call, from "keep their
  work"):** the library's set replaces the set that came from the library last
  time; skills and commands the crewmate added themselves stay. The `library`
  stamp remembers which skill ids and command names came from the library.
  Identical skills are reused as in `planImport`; a skill the publisher edited
  becomes a new skill, and the old one stays in the workspace's skill list.
- **Kept as theirs:** name, model and backup models, threads, memory files,
  files and working folder, automations, budget, workplace and computer label,
  computer and browser settings, pinned/hidden.
- **Added:** lessons and playbooks from the new version that aren't already
  there (same text / same name), merged into the agent's `learned.json` by the
  main process; existing ones are never removed or changed.
- After updating: `library.version` set to the new version, and a short system
  message in the agent's main thread: "Updated to version 3 from the crew
  library" plus the notes.

### Edge cases

- Entry removed from the shelf: copies stay; the card disappears; the agent's
  link is kept but nothing more happens.
- Crewmate leaves or the crew stops paying: the library view and sidebar item
  disappear; copies stay theirs.
- Publisher's own original agent is not shown as "Update available".
- "Added" follows the agent's `library` stamp, which is part of the synced
  workspace, so it's per workspace (an agent added on one of the user's
  computers shows as Added on the others that sync).

## Tests

- pgTAP: reads limited to members of paid crews; outsiders, unpaid crews and
  ex-members see nothing; only the publisher can begin a new version; only the
  publisher or captain can remove; storage upload/download/delete rules;
  100-entry limit.
- Check script: `planUpdate` keeps the listed fields, replaces the listed
  fields, adds skills without duplicates; the learned merge adds only new
  lessons and playbooks.
- Typecheck; the screens checked in the browser with stubs, then a two-account
  test like the Crew plan's.

## Left to the builder

Exact column checks and indexes, RPC error wording, the card layout within the
existing Settings/Inbox style, and how the sheet is opened (follow the existing
`openSheet` pattern).
