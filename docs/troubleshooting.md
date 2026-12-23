# Troubleshooting

Find what you see, then try the fixes in order. If nothing here matches, check
`startup.log` in the app's data folder (`%APPDATA%\Clowder` on Windows,
`~/Library/Application Support/Clowder` on macOS, `~/.config/Clowder` on Linux) and
[open an issue](https://github.com/Elevateai-360/Clowder/issues/new/choose).

- [Installing and starting](#installing-and-starting)
- [Signing in](#signing-in)
- [Agents and replies](#agents-and-replies)
- [Voice](#voice)
- [This PC on a Mac](#this-pc-on-a-mac)
- [Running from source](#running-from-source)
- [Not tested on real hardware yet](#not-tested-on-real-hardware-yet)

## Installing and starting

### macOS says Clowder "can't be opened" or "could not be verified"

The Mac builds aren't signed yet, so macOS blocks the first launch.

1. Click **Done** (not **Move to Trash**).
2. Open **System Settings → Privacy & Security**, scroll down to the message about
   Clowder and click **Open Anyway**, then confirm.

If macOS instead says the app "is damaged and can't be opened", there's no Open
Anyway button. Move Clowder to Applications, then run
`xattr -dr com.apple.quarantine /Applications/Clowder.app` in Terminal and open it
again.

You only need to do this once per download. On older macOS versions you can instead
right-click the app and choose **Open**. Because the app isn't signed, updates are a
new download rather than automatic.

### "Clowder cannot save chats to its data folder"

Clowder checks that it can save to its data folder before it opens, and stops with
this message if Windows or the file system refuses. Your existing chats are not
changed.

1. Open the installed Clowder from its shortcut.
2. If you started a development copy (`npm run desktop`) from a terminal inside
   another app and saw `EPERM` in the message, start it from Windows Terminal
   instead. Some terminals start programs in a restricted mode that can't write to
   your user profile, whatever the folder permissions say. Don't loosen the data
   folder's permissions to work around it.

`node scripts/profile-storage.check.cjs` checks this start-up guard on its own.

## Signing in

### Sign-in waits forever

1. If no browser opened, click **Copy the sign-in link** and paste it into your
   browser.
2. Finish sign-in within five minutes. After that Clowder stops waiting and says
   "Sign-in timed out. Try again."
3. If the browser ends up on some other page, and you run your own Supabase
   project, check that `http://127.0.0.1:53682/auth/callback` is in its Redirect
   URLs (see the [README](../README.md#2-google-sign-in)).

### "Port 53682 is busy, so Clowder can't catch the sign-in"

Clowder listens on port 53682 on your own computer to receive the sign-in. Another
program is using it: close that program (or a second copy of Clowder) and try again.

Signing in with a ChatGPT plan uses port 1455 the same way. If that one is busy,
it's often Codex signing in at the same time; close it and try again.

### A shared agent doesn't appear

1. Shares go to the exact Google email they were sent to. Check that you're signed
   in with that account.
2. Click away from the Clowder window and back: Clowder checks for new shares when
   its window comes to the front, and every few minutes anyway.

## Agents and replies

### Agents answer with a demo message

A reply that says it's the offline demo means no AI account is connected, or the
agent's model belongs to a connection that was removed. Open the model menu → **Manage AI accounts** and connect one, then pick a
model for the agent.

### I pressed Stop but a CLI agent keeps going

For a CLI agent (Claude Code, Codex and the like), Stop asks the agent to cancel and
the reply ends when it confirms. Most do so at once; one busy with a long command
may take a moment.

1. Wait a few seconds for it to finish its current step.
2. If it's working on This PC (your screen), press **Esc** twice quickly, in any
   app. That stops every agent using your screen, as long as **Watch the keyboard**
   is on (Screen tab → This PC).
3. If it still doesn't stop, quit Clowder. That ends every CLI agent's process.

## Voice

### "Voice listening is Windows-only for now"

"Hey Chief" and push-to-talk listen only on Windows at the moment.

### "Clowder needs to download its speech model before it can listen"

The first time you turn voice on, Clowder downloads its speech model (661 MB,
once). Settings → Voice shows **Downloading the speech model** with a
progress bar; voice starts when it finishes. If the download fails, click
**Try again** there.

### "Clowder isn't allowed to use the microphone"

Windows is blocking the microphone. Allow it in **Windows Settings → Privacy &
security → Microphone**, then try again.

### "No microphone found" or "The microphone isn't sending any sound"

Plug a microphone in, or pick another one under **Microphone** in Settings → Voice.
If you chose a microphone that's no longer connected, Clowder uses the default one
and says so.

## This PC on a Mac

### "Clowder doesn't have Accessibility permission yet"

This PC reads other apps' buttons and fields through macOS Accessibility.

1. In Clowder, click **Open System Settings** on the "Allow Clowder to use your other
   apps" card, or open **System Settings → Privacy & Security → Accessibility**.
2. Turn Clowder on in the list. After an update macOS may ask again: switch Clowder
   off and on.

Running from source (`npm run desktop`), the permission belongs to the terminal or
editor that started Electron, so grant it to that app, not to Clowder.

**Screen Recording** works the same way, for windows Clowder can't read as text
("Clowder needs Screen Recording permission to see this window.").

### "The Mac helper isn't built"

Only when running from source: run `npm run mac-helper` (needs Swift, which comes
with Xcode's command line tools), then restart Clowder. `npm run desktop` also rebuilds it each run.

## Running from source

### `npm run desktop` says "Port 5211 is already in use"

The development server always uses port 5211 and won't pick another one. Something
else is on it, usually an earlier `npm run dev` or `npm run desktop` that's still
running. Close it (or end the leftover `node` process) and start again.

If it stops with "Vite never answered at http://127.0.0.1:5211/", the development
server didn't start: scroll up for its error.

### A change in `src/host` has no effect

The host is bundled into `electron/host.cjs`. Run `npm run build:host` and restart
the app. See [contributing](contributing.md#gotchas) for more.

### `npm run checks` fails

Each failing check gets one line; its full output is in
`node_modules/.cache/clowder-checks/logs/`. Checks that need a microphone, voice
models, the real keyboard or a desktop session are skipped by default;
`npm run checks -- --all` runs them, and the key-watching ones fail if you type or
click while they run.

## Not tested on real hardware yet

These are in Clowder, but haven't been tried end to end on real hardware yet:

- **This PC on a Mac**, including its Swift helper.
- **Mac code signing.** The build can sign and notarize, but it isn't switched on,
  so Mac builds are unsigned (see above).
- **The phone app** (pairing a phone, then watching and approving from it).
- **Replies in Slack.**
- **Nightly memory review.**
- **Talk over Chief** (interrupting the Chief while it speaks).
- **The Linux app.** Each release build is started once in CI to check that its
  window loads, but it hasn't been used on a Linux desktop.

If you try one of these, an issue saying whether it worked helps.
