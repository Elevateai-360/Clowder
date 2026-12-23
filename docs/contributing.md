# Contributing

How to work on Clowder day to day. Setup is in the [main README](../README.md#development-setup).

## The usual loop

```mermaid
flowchart LR
    A["npm run desktop<br/>(Vite + Electron)"] --> B["Change code"]
    B --> C{"Changed src/host<br/>or electron/?"}
    C -->|"src/ interface only"| D["Vite reloads it"]
    C -->|"src/host"| E["npm run build:host,<br/>restart the app"]
    C -->|"electron/*.cjs"| F["Restart the app"]
    D --> G["npm run typecheck"]
    E --> G
    F --> G
    G --> I["npm run checks"]
    I --> H["Commit"]
```

- Interface changes (`src/components`, `src/state`, most of `src/lib`) hot-reload.
- **Host changes need a rebuild:** `src/host/*` is bundled into
  `electron/host.cjs`. Run `npm run build:host` and restart the app.
- `src/lib/*` is used by both sides: if the host uses the file you changed,
  rebuild the host too.
- Use a throwaway profile while testing so your own data is safe:
  `TOMBOT_USER_DATA=./.ref/test-profile npm run desktop`.
- **Mac, This PC:** under `npm run desktop` the Accessibility permission belongs
  to the terminal or editor that launched Electron, so grant it to that app (in
  System Settings > Privacy & Security > Accessibility), not to Clowder.
  `npm run desktop` rebuilds the Swift helper each run; `npm run mac-helper`
  rebuilds it on its own.

## Conventions

- **Typecheck without emitting:** `npm run typecheck` (`tsc --noEmit`). A stray
  `.js` next to a `.ts` file shadows it in Vite.
- **Line endings are LF.** Some Windows tools write CRLF and turn a small change
  into a whole-file diff; check `git diff --stat` before committing.
- **Never edit `electron/host.cjs`** by hand; it's generated.
- **Keys never go to the interface.** Anything that needs a secret runs in the
  main process; the page gets a `vault:<id>` placeholder or a yes/no.
- **New IPC:** add the handler (`electron/main.cjs` or `src/host/index.ts`),
  expose it in `electron/preload.cjs`, and type it in `src/desktop.d.ts`.
  Validate every argument in the handler; treat the page as untrusted input.
- **New agent tools:** add them in `src/host/tools.ts`, give them a tool key so
  `guard()` and the permission rules cover them, and decide their default
  (allow or ask) in `src/host/protocol.ts`.
- **State shape changes:** `src/types.ts` and `src/state/store.ts`. Saved state is
  loaded on start, so make new fields optional or give them defaults.
- **Writing for the interface:** short, plain sentences, no jargon. Say what
  happened and what to do next.

## Testing changes

- `npm run typecheck` for every change.
- **`npm run checks` before every pull request.** It runs every `*.check.*` file
  (`.ts`/`.tsx` ones are bundled with esbuild first) and prints one line per failure
  and a total. Give names to run only some: `npm run checks -- voiceBridge "vision*"`.
  Checks that need a microphone, voice models, the real keyboard or a desktop session
  are skipped and listed; `npm run checks -- --all` runs them too. Logs are in
  `node_modules/.cache/clowder-checks/logs/`.
- **CI runs the same on Windows, macOS and Linux** for every pull request: typecheck,
  the interface and host builds, then `npm run checks`.
- For new logic in `src/lib` or `src/host`, add a `name.check.ts` next to it: plain
  Node `assert`, no network, no real accounts. Flags it needs (for example
  `--external:electron` or `--define:import.meta.env={}`) go in its first 12 lines.
- Run the desktop app and click through the feature.
- `npm run desktop:capture` screenshots the window and exits.

## Gotchas

| Symptom | Cause |
|---|---|
| Host change has no effect | `electron/host.cjs` wasn't rebuilt (`npm run build:host`) or the app wasn't restarted |
| A feature works in the desktop app but not in `npm run dev` | It needs the main process (files, vault, sign-in, sharing, memory) |
| Agents reply with a demo message | No AI provider connected, or the agent's model points at a removed connection |
| The app opens on the sign-in screen in development | `src/host/accountConfig.ts` has a Supabase project; sign in, or point `CLOWDER_SUPABASE_URL` elsewhere |
| Release refuses to start | The Supabase URL or key is missing in `src/host/accountConfig.ts` |
| Anything else | See [troubleshooting](troubleshooting.md) |

## Releasing

See [Building and releasing](../README.md#building-and-releasing). In short: bump
the version, add `release-notes/<version>.md`, run `npm run release`.
