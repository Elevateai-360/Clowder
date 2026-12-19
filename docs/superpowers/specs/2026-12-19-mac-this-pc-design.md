# This PC on Mac — design

Date: 2026-12-19
Status: draft, waiting for approval. Reviewed by a builder check; the user
settled media (not on Mac) and Input Monitoring (ask for it if needed).

## Why

"This PC" lets an agent use the user's other windows: list them, read their
controls as text, click, type, press keys, open apps, pause or play media. Today
it only works on Windows (`computerSupported()` in `src/host/computer.ts` is
`process.platform === "win32"`). On a Mac the tools are never offered, so the
agent says "I can't launch desktop apps" (seen in a tester's log on 2026-12-19).

The goal is a version that is **ready for real Mac users**, not just testers.
Apple's own real-time Mac control product will set Mac users' expectations
(`docs/todo.md` item 9).

## Goals

- The same agent tools on Mac as on Windows: `computer_windows`, `computer_read`,
  `computer_open`, `computer_focus`, `computer_click`, `computer_type`,
  `computer_key`. Same names, same inputs, same kind of answers. The one
  exception is `computer_media`, which isn't offered on Mac (section 6).
- Text only, like Windows: controls are read through the macOS Accessibility API.
  No screenshots, no image model, nothing leaves the computer.
- Both safety features from Windows, on Mac:
  1. **Takeover pause**: the agent pauses when the user moves the mouse, clicks
     or types, and long typing stops partway (`src/host/takeover.ts`).
  2. **Esc twice stops everything**, from any app, during screen use and
     during a "Hey Chief" conversation.
- A clear one-time permission step: Clowder tells the user it needs
  Accessibility, opens the right System Settings page, and notices when it has
  been granted, with no app restart.
- Works on Apple Silicon and Intel, in the installed app and in `npm run desktop`.

## Non-goals

- Mac signing and notarization (separate, waiting on the Apple account;
  `.github/workflows/mac.yml` already turns it on when the secrets exist).
- Screenshots or pixel-based control.
- The Linux private desktop and other Windows-only features (computer audio in
  meetings, the Voice settings section being hidden on Mac).
- New features that Windows doesn't have.

## Anti-goals (would be a failure even if it works)

- An agent can read, click or type into Clowder's own windows (it could
  approve its own permission requests).
- Keys land in a window other than the one the agent read or focused.
- A tool says something worked when macOS didn't confirm it.
- More permission prompts than needed. Accessibility is the one required
  permission. No Screen Recording, no per-app Automation prompts. Input
  Monitoring only if testing proves Esc twice needs it (section 5).
- The agent keeps acting while the user is using the computer.

## Constraints

- The project avoids native Node modules (they need rebuilding for each Electron
  version). A separate helper program is fine; that is what Windows does.
- The developer works on Windows. The Swift code is built on GitHub's Mac
  runners (`mac.yml`) and tested on a tester's Mac. On a Mac, a local build
  must also work for `npm run desktop`.
- Until the app is signed, macOS may forget the Accessibility permission after
  each update. Accepted for now. The permission step has to make re-granting
  easy, because users will see it again.
- macOS 15.4 and later block third-party apps from the system-wide
  "now playing" information (MediaRemote). See Media below.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | A small **Swift helper program** shipped inside the Mac app, speaking the same line-by-line JSON commands as the Windows PowerShell helper | Fast, uses Apple's real Accessibility functions, gets a proper permission prompt, signs with the app. Costs a second language and a build step; can't be built on Windows. |
| B | An AppleScript/JavaScript-for-Automation script run with `osascript`, written at runtime like today's `.ps1` | Nothing to compile. But reading a window through System Events takes seconds and can take far longer in a browser, it adds an Automation prompt for System Events, and an always-on input watcher is impractical in a script. Not good enough for real users. |
| C | A native Node add-on | Ruled out: the project avoids native modules. |

The user picked **A**.

## Design

### 1. The helper program

- A Swift command-line program, `clowder-computer`, in `native/mac-computer/`
  (Swift Package Manager). No third-party packages.
- Built as one universal binary (arm64 + x86_64) and shipped inside the app as
  an extra resource (for example `Contents/Resources/bin/clowder-computer`).
  electron-builder must sign it with the app (its `mac.binaries` list), with the
  same entitlements, so macOS counts it as part of Clowder.
- Two modes, chosen by its first argument:
  - `serve <clowder-pid>`: the action helper. Reads one JSON command per line on
    stdin and writes one JSON answer per line on stdout. Same protocol as the
    Windows helper: `{id, op, ...}` in; `{id, ok, ...}` or
    `{id, ok:false, error}` out.
  - `watch <clowder-pid> raw|poll`: the input watcher (section 5).
- It runs as Clowder's child, so macOS gives it Clowder's Accessibility
  permission. Only Clowder needs to appear in System Settings.

### 2. Commands (`serve` mode)

These are the same commands the Windows helper answers, so `computer.ts` keeps one
code path. Each one behaves like its Windows version:

| op | Mac behaviour |
|---|---|
| `windows` | From the **Accessibility API**, not `CGWindowListCopyWindowInfo`: since macOS 10.15 that list hides other apps' window titles unless the app has Screen Recording permission, which this design doesn't ask for. For each regular running app (`NSWorkspace.runningApplications`, activation policy `.regular`, not Clowder), its `AXWindows`. `handle` = the window number from `_AXUIElementGetWindow` (private, but the standard way window managers such as Rectangle and Hammerspoon do it); `title` = `AXTitle`; `app` = the app's name. Windows with no title are skipped, as on Windows. Minimised windows are listed with "(minimised)" after the title, and `focus` restores them, as `ShowWindow` does on Windows. Windows on other Spaces are listed only if the app reports them; no special handling. *(Builder's calls, marked.)* |
| `alive` | Is that window still there (found again by its number among the app's `AXWindows`); its current title. |
| `read` | Find the Accessibility window for the handle (same lookup as `alive`), walk its controls, keep the useful ones, number them from 1, at most 220, names and values cut to 100 characters. Remember each one as `type|name` for the re-check. |
| `focus` | Activate the owning app, raise that window (`AXRaise`, `AXMain`), then check it is really in front. If not, fail with the same honest message as Windows, worded for macOS. |
| `click` | Re-check the control first (still there, same type and name; otherwise fail and say nothing was clicked). Then `AXPress`; if it has no press action, select it; last resort, a mouse click at its centre. |
| `type` | Re-check the control if one is given and focus it. Bring the target window to the front and check it's still in front just before sending. Refuse if Clowder is in front. Send the text as keyboard events carrying Unicode text, so any character types as itself. Keys (`computer_key`) are sent as key codes with modifier flags. |
| `forget` | Drop the numbered controls. |
| `apps` | Apps the user can open: `.app` bundles in `/Applications`, `/Applications/Utilities`, `/System/Applications`, `/System/Applications/Utilities` and `~/Applications` (one level deep). `name` = the display name, `id` = the bundle identifier. |
| `launch` | Only an `id` from `apps`. Open it with `NSWorkspace` with no documents and no arguments. |
| `media`, `media-do` | Not on Mac (see Media below). |
| `trust` (new) | Reports whether Accessibility is granted. With `prompt: true` it asks macOS to show its own prompt. |

**Control types use the same names as on Windows**, so the agent's prompts, the
Notepad check (`holdsText`) and the risk judge work unchanged. For example:
AXButton → Button; AXTextField and AXTextArea → Edit; AXCheckBox → CheckBox;
AXRadioButton → RadioButton (TabItem when inside a tab group); AXPopUpButton and
AXComboBox → ComboBox; AXMenuItem → MenuItem; AXLink → Hyperlink; AXRow and
AXCell → ListItem or DataItem; AXStaticText → Text (skipped when empty);
AXWebArea → Document; AXSlider → Slider. Controls that are hidden or off-screen
are skipped.

**Clowder's own windows are off limits**, as on Windows: any window whose owner
is Clowder's process (the pid passed in) or Clowder's bundle identifier is left
out of `windows` and refused by `read`, `focus`, `click` and `type`.

**Our own key and mouse events are marked.** Every event the helper sends carries
a marker in the event's source user-data field, so the watcher can tell them
apart from the user's own input (Windows does the same with "real" input).

### 3. Changes on the Clowder side

- `computer.ts`: `computerSupported()` becomes true on `win32` and `darwin`.
  `start()` launches the right helper: PowerShell on Windows, the bundled binary
  on Mac. The binary is found in `process.resourcesPath/bin` when packaged and in
  the local build folder in development. Everything after `start()` stays shared.
- Keys: `keyCombo` and `sendKeysLiteral` produce SendKeys text, which only
  Windows understands. On Mac the helper gets structured keys instead, for example
  `{ mods: ["cmd"], key: "s" }`, built from the same key names plus `cmd`/`command`
  and `option`/`opt`. "ctrl" stays Control and is **not** turned into Command: on
  a Mac they do different things. The tool descriptions tell the agent to use
  `cmd` on Mac.
- Wording: the tool descriptions and the answers in `openApp.ts`, `media.ts` and
  `computer.ts` say "Start menu", "Windows" and "this PC". On Mac they should say
  "Applications folder", "macOS" and "this Mac". Pick the words by platform in one
  place; the behaviour stays the same.
- The Notepad step in `openApp` (start an empty note when old notes are open)
  is Windows-only. TextEdit opens a file picker at start instead, which the agent
  can read and act on. No special TextEdit step for now.
- `takeover.ts`: `touchTakeover()` and `watchForVoice()` run on Mac too, and
  `startWatcher()` launches `clowder-computer watch` there instead of the
  PowerShell watcher.
- The renderer: This PC is offered on Mac (right panel, agent editor, settings).
  `RightPanel.tsx` (~line 158) gates This PC and the private desktop with one
  condition; split it so This PC opens on Mac and the private desktop stays
  Windows-only. Other Windows checks in `computer.ts`, `takeover.ts` and
  `tools.ts` are updated the same way. Other Windows-only sections stay as they are.

### 4. Permission step

- When This PC is picked, or an agent first uses a `computer_*` tool, Clowder asks
  the helper `trust`. If it's not granted:
  - the tool answers the agent with a plain error ("Clowder doesn't have
    Accessibility permission yet; the user has been asked to allow it. Nothing
    was done.");
  - the This PC panel shows a short card: why it's needed (to read and use other
    apps' windows as text, no screenshots), a button that opens
    `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility`,
    and a note that after an update they may need to switch it off and on again.
- Clowder checks again every couple of seconds while the card is showing and hides
  it once permission is granted, with no restart.
- In development the permission belongs to the app that started Electron (Terminal,
  iTerm, VS Code). A short note in the developer docs says so.

### 5. Safety features (the watcher)

`clowder-computer watch <pid> raw|poll` prints exactly the lines the Windows
watcher prints today (`takeover.ts` lines ~341–463), so `watcherLine`,
`watcherSession`, `watchPlan` and `EscTwice` stay as they are:

| line | when (raw mode) | when (poll mode) |
|---|---|---|
| `ready raw` / `ready poll` | watching started, in that mode | same |
| `k` | a real key press outside Clowder (Clowder not in front) | — |
| `c` | a real click outside Clowder's windows | — |
| `m` | a real mouse move outside Clowder's windows | the pointer moved |
| `e` | Esc went down (once per press, not repeated while held) | — |
| `u` | input that isn't the user's: carries our marker (the helper's own clicks and keys) | — |
| `p` | the pointer moved with no real mouse event behind it | — |
| `i` | — | other input reset the idle time |
| `fallback` | raw watching couldn't start; **the same process carries on in poll mode** and prints `ready poll` | — |

The same small rate limits as on Windows (one line per kind per short interval).

- **raw**: an app-wide monitor for key presses, clicks and mouse moves in other
  apps (`NSEvent.addGlobalMonitorForEvents`, which needs Accessibility; see the
  open question on Input Monitoring). Events carrying our marker are reported as
  `u`, like injected input on Windows. If it can't start, print `fallback` and
  continue as poll.
- **poll**: checks the mouse position and the idle time a few times a second
  (`CGEventSourceSecondsSinceLastEventType`), printing `m` / `i`. Needs no
  permission. It can't see Esc, same as on Windows.
- Esc twice stops all computer use, exactly as on Windows (`onEscTwice`). It
  also stops a voice conversation, but only voice that already runs on Mac:
  wake-word listening ("Hey Chief") is Windows-only today
  (`voiceListen.ts`, `WINDOWS_ONLY`), and bringing it to Mac is **not** part of
  this work. *(Builder's call, marked.)*
- While Clowder itself is in front, its own Esc handling applies as today.
- **If a real Mac shows that catching keys in other apps also needs Input
  Monitoring** (decided by the user): ask for it too. It is a second, separate
  step shown the first time This PC is used, explaining that it's for the
  Esc-twice stop, with a button to the Input Monitoring page of System Settings.
  The helper's `trust` command reports both permissions. Until it is granted, the
  watcher runs in poll mode (the mouse still pauses the agent). This is checked
  early in the build on a real Mac, before the permission step is built.

**Early check (pending).** A tester with a real Mac will run
`docs/mac-this-pc-early-check.md` and send back the output. From it we decide:
(1) whether Esc is seen with Accessibility alone (`e` lines appear) or Input
Monitoring is also needed (`m` lines but no `e`); (2) that the helper's own
typing shows as `u` (or nothing), never `k`; (3) that a Safari `read` returns
in under 10 s with at most 220 items; (4) that unicode text and Cmd+A typing
work. Until the result is in, `MAC_NEEDS_INPUT_MONITORING` (in
`src/host/macHelper.ts`, created in Task 7) is `false`. If Input Monitoring
turns out to be needed, it becomes `true` and `trust {prompt}` requests it.

### 6. Media (`computer_media`)

macOS 15.4+ no longer lets other apps read or control the system-wide
"now playing" info. The Mac play/pause key is a toggle that goes to whichever app
macOS last treated as playing (sometimes Clowder itself), and nothing confirms
what it did.

**Decided by the user: `computer_media` is not offered on Mac.** The agent pauses
or plays by reading the window and clicking the player's own button (for example
YouTube's Pause button in the browser), which `computer_read` and
`computer_click` already confirm. The helper has no `media` / `media-do` commands.
On Mac, the `computer_click` or `computer_read` description gets one line saying
to pause or play media that way.

### 7. Build and release

- `mac.yml`: before "Typecheck and build", run `swift build -c release --arch arm64
  --arch x86_64` in `native/mac-computer` and copy the binary to the resource
  folder electron-builder picks up. Add it to `mac.binaries` so it is signed and,
  with secrets, notarized with the app. Fail the build if the binary is missing or
  isn't universal (`lipo -info`).
- An npm script (for example `npm run mac-helper`) builds it locally on a Mac for
  `npm run desktop`. On Windows and Linux the script does nothing.
- The Windows and Linux builds are unchanged.

### 8. Testing

- TypeScript checks (run on Windows): choosing the helper by platform, Mac key
  mapping (`cmd+s`, `option+left`, ctrl stays ctrl, unknown keys rejected), Mac
  wording, the not-trusted answer, the watcher still reading the same letters.
- Swift: small unit tests for role → type mapping, the control re-check, app
  listing filters and key-name parsing, run with `swift test` in `mac.yml`.
- On a real Mac, with the **installed** app built by CI: a written checklist the
  tester follows. Grant permission, list windows, open TextEdit, type a line with
  emoji and accents, `cmd+s`, click a button in System Settings, pause YouTube in
  Safari and Chrome by its Pause button, check whether Esc twice in another app
  works with Accessibility alone, refused on Clowder's own window, mouse move pauses typing,
  Esc twice in another app stops the run, update the app and re-grant.

## Left to the builder

- **Matching a window number to its Accessibility window.** Options: the widely
  used private `_AXUIElementGetWindow`, or matching by app, title and frame. Pick
  one, and make a mismatch fail honestly rather than act on the wrong window.
- How to walk large trees (browsers) quickly: depth limits, skipping hidden
  subtrees, time limits. Keep the 220-control cap and finish well inside the
  40-second limit `computer.ts` gives `read`.
- Whether `serve` and `watch` run as two processes (like Windows) or one.
- Exact key-code table for US and other layouts. Typing uses Unicode text, so
  only shortcuts depend on the layout.
- Swift version and minimum macOS version (match Electron 38's minimum).
