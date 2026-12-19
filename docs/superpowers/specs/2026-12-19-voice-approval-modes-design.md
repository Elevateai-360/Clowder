# Voice approvals by Relaxed / Strict — design (short)

Date: 2026-12-19. Status: approved 2026-12-19.

## Why

A voice request to the Chief of Staff asks too often today: every voice run asks before sending, deleting,
paying, posting, sharing, changing settings, running commands and unclear clicks, and Strict also repeats every
request back and waits for "yes". The user wants voice to just get on with it, with Relaxed / Strict deciding how
much is asked.

## What (approved by the user, as a table)

| | Relaxed | Strict |
|---|---|---|
| Asks before paying or deleting | Yes | Yes |
| Asks before sending, posting, sharing or changing account settings | No, just does it | Yes |
| Asks before small steps (ordinary clicks, Enter, typing, commands) | No | No |
| Asks a question about the request | Only if it really can't tell what was meant | When unsure about anything important |

Scope: voice runs only (the Chief and teammates it hands work to). Typed and scheduled runs are unchanged and keep
following the thread's access level. "No access" still blocks everything; a "deny" rule in Permissions still wins;
the never-run command list still refuses.

## Approach

One sensible way: keep the existing action classifier (`src/lib/voiceRisk.ts`, which sorts an action into
send / delete / pay / post / share / settings / command / click) and filter its answer by the mode. The other ways
(a new per-action settings screen; making the model decide what to ask) either add UI nobody asked for or move a
safety check into the model.

## Design

- `alwaysConfirm` gains the mode. The categories that ask:
  - Relaxed: `pay`, `delete`.
  - Strict: `pay`, `delete`, `send`, `post`, `share`, `settings`.
  - `command` never asks by category; `click` only in Strict (see Builder's calls).
- The mode is the existing voice setting `repeatBack` (Relaxed / Strict), read by the host in `permit()`
  (`src/host/engine.ts`) via `voiceListenSettings()`.
- Strict no longer repeats every request back and waits for "yes" (the `restate` stage goes). Instead the Chief's
  voice prompt (`voicePromptSection`) says: start at once; ask one short question when anything important is unclear
  (who, which, how much); the app asks before paying, deleting, sending, posting, sharing or changing settings.
- Relaxed's prompt says the app asks only before paying or deleting, and to ask a question only when something
  essential is missing.
- Settings copy for the Relaxed / Strict choice changes to match: e.g. "Relaxed only asks before paying or deleting.
  Strict also asks before sending, posting, sharing or changing settings."

## Builder's calls (marked as mine, not the user's)

- An Enter press or typed line break counts as `send` today: in Strict it asks (the fast risk judge may still let a
  plain Enter go, as now); in Relaxed it runs unless the fast model sees it paying or deleting (added 2026-12-19 at the user's request; see below).
- A click whose button names an action ("Delete", "Pay", "Place order") asks per its category. A click on a button
  that commits without saying what ("Confirm", "OK") or has no useful name (category `click`): Strict keeps today's
  handling (a commit button asks; an unnamed one goes to the risk judge, which asks if unsure); Relaxed runs it unless the
  fast model sees it paying or deleting.
- A request whose wake phrase wasn't clearly heard (it may have been the TV) is still repeated back in both modes,
  and only a clear "yes" goes on. This is a mishearing guard, not an approval, and is kept as it is today.
- Wording of the settings line and the prompts.

## Not doing

- No change to typed runs, access levels, Permissions rules, the voice check (Anyone / Mostly me / Only me) or
  the spoken yes/no approval flow itself.

## Relaxed fast check (added 2026-12-19, user: "add the fast check for Enter and unnamed clicks in Relaxed")

- In Relaxed, an Enter, a typed line ending in a line break, or a click on a nameless button goes to the fast model
  with a narrower question: does it pay or delete? A scored "yes" raises the card, named as paying or deleting; a
  "no" runs it.
- The check is an extra look, not a gate: if it is off, has no model, can't see the window, times out or fails, the
  step runs, as Relaxed did before.
- In a terminal, Relaxed also checks the typed command's words first (no model needed): a delete or payment asks.
- Stop ends the check at once. The audit log records what really happened (went ahead / asked).
