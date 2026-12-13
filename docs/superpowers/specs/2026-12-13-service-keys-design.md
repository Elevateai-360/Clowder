# Service keys — design

From docs/todo.md, "Areas to improve", Credentials row: "Extend that pattern
[encrypted vault + origin-bound substitution] to arbitrary service credentials."
The user said "continue" twice (go ahead, no questions); every choice below is
Claude's call unless noted.

## Intent

People can save a key for any HTTP API (Stripe, Notion, an internal service)
and agents can call that API with it. The key value never reaches the model,
the chat, the page, the logs or a shared/synced file.

## Today

- `electron/main.cjs` vault: keys encrypted with the OS keychain, each bound to
  one origin; `vault:<id>` placeholders in request headers are swapped only for
  that origin, refusals are audited.
- The host already gets `setSecret`, `secretFor`, `hasSecret`, `removeSecret`.
- Agents' only HTTP tool, `fetch_url`, is GET-only with fixed headers, so no
  agent can use a key today.

## Approaches

1. **Header-injection API tool (picked).** A `call_api` tool takes a saved key
   by name plus method/URL/headers/body. The host adds the auth header as a
   `vault:` placeholder; the existing transport swaps it in for the bound
   origin only. Smallest change, reuses every existing guard.
2. Keys as environment variables for agent shells/scripts. Rejected: the agent
   can print them, so the value reaches the model.
3. A local proxy the agent's scripts call. Rejected for now: much more code
   for the same outcome as (1).

## Design

- **Storage:** secret in the vault under id `svc-<slug>` via `deps.setSecret`
  (bound to the key's origin). Non-secret metadata in
  `<userData>/service-keys.json`: `{ id, name, origin, header, scheme, note, createdAt }`.
  `header` defaults to `Authorization`; `scheme` is `bearer` (`Bearer <key>`)
  or `raw` (`<key>`). Names are unique case-insensitively, 1–40 chars.
- **Settings → Vault:** a "Service keys" group: list (name, address, header),
  remove, and an add form (name, https address, header, format, key, note).
  The key field is a password input; the value is never shown again.
- **Tool `call_api`:** offered when the run has web tools on, at least one
  service key exists, and this is not a cloud-desktop worker. Its description
  lists each key's name, address and note. Input: `key`, `method`
  (GET/POST/PUT/PATCH/DELETE), `url`, optional `headers`, optional `body`
  (string or JSON). Rules: URL must be https and on the key's origin; agent
  headers may not set the key's header, `host`, `cookie`, or contain `vault:`;
  body may not contain `vault:`. Response: status line + body text up to
  20,000 chars; any occurrence of the secret is replaced with `[hidden key]`.
  Redirects are refused (transport already does this for secret-bearing
  requests).
- **Permission:** tool key `api.call`, label "Call APIs with saved keys",
  default **ask**. The approval preview shows method, URL and body, never the
  key. Every call gets the engine's usual audit entry (key name, method,
  address); saving and removing a key are audited too.
- **IPC:** `serviceKeys:list` (metadata only), `serviceKeys:add`,
  `serviceKeys:remove`; preload `desktop.serviceKeys`.

## Hardening (from the security review)

- Redaction covers the key as is, JSON-escaped (with and without `\/`),
  URL-encoded and base64, in the body and the status text. The key is read
  once before sending, so removing it mid-call can't unhide an echo.
- Keys are at least 8 characters; names and notes carry no control characters.
- Replies are read to 2 MB at most; the rest is dropped unread.
- The reply is redacted before it is cut to 20,000 characters, and a tail at
  the cut that could be the start of the key is dropped, so a padded echo
  can't reveal the key a few characters at a time.
- A damaged `service-keys.json` is reported and never overwritten, so no vault
  entry is orphaned. Removal saves the row first, then drops the secret.
- The add form warns that a key for a shared host (one origin serving many
  people's content) can reach any page on that host.

## Non-goals

- Query-string or Basic-auth key placement; OAuth; keys for scripts/shells.
- Cloud desktops (workers) — keys there come from host env settings.
- CLI agents (Claude Code / Codex engines): the engine turns web tools off for
  them, so `call_api` isn't offered there.
- Sharing keys with the crew, syncing, or exporting them.
- An in-chat "agent asks you for a key" card — follow-up, after the app
  connection card work (uncommitted on main) lands.

## Anti-goals

- Any path where the key value appears in a tool result, approval preview,
  audit entry, chat message or renderer state.
- A key sent to an origin other than the one it was saved for.
