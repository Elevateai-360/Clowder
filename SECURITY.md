# Security policy

## Reporting a problem

Please report security problems privately through GitHub:

1. Go to <https://github.com/Elevateai-360/Clowder/security>.
2. Click **Report a vulnerability** and fill in the form.

Only the maintainers see the report. Include what you found, the Clowder version
and operating system, and the steps to reproduce it. You'll get a reply in the same
place, and we'll agree with you when the details can be made public.

Please don't:

- open a public issue, discussion or pull request about it before it's fixed;
- test against other people's accounts, data or computers, or the shared sign-in
  and sharing backend beyond what you need to show the problem (use your own
  accounts, or your own Supabase project as the README describes);
- run denial-of-service, spam or social-engineering tests.

## What's in scope

- **The desktop app** on Windows, macOS and Linux: the main process, the interface,
  how it stores keys (the vault) and data, permissions and approvals, the audit log,
  and agents' use of files, commands and the screen (This PC).
- **Its local servers**: the sign-in callbacks on `127.0.0.1`, the Bot API, webhooks
  and the outside-agents server (when turned on), and the development servers.
- **The `clowder` MCP server and its bridge**, which give CLI agents (Claude Code,
  Codex and others) Clowder's tools, and MCP servers Clowder runs or imports from
  other apps' settings.
- **Clowder as an MCP server for outside agents** (Settings → Outside agents): its
  token, the tool allowlist and activity log, drafts and proposed tasks (which must
  never send or start anything without you), and installing it into Claude Code,
  Claude desktop and Codex (the config change, backup and rollback).
- **Outgoing events**: the signing of event deliveries and where they're sent.
- **The installers and updates**: what gets installed, and how updates are fetched
  and checked.
- **The Supabase backend in `supabase/`**: database and storage rules (row-level
  security) and the edge functions in `supabase/functions/`.

Out of scope: problems in AI providers, Supabase, GitHub or other services
themselves (report those to them), and an agent doing something you allowed it to
do in its permissions.

## Supported versions

Only the latest release gets security fixes. Installed copies check for updates at
launch; Mac builds are unsigned for now, so on a Mac, download the latest release.
