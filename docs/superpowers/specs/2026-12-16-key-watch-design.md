# Key watch: take-over on typing, and Esc twice to stop computer use

Date: 2026-12-16. Status: design, awaiting approval.
Origin: `docs/todo.md`, "Ideas from Open Skydive" item 3 and "Ideas from OpenAI Skydive" items 1–2.

## Why

When an agent uses This PC (Windows computer use, `src/host/computer.ts`), the user must always be
able to take back control instantly and stop it from anywhere:

1. **Take-over on typing.** Take over and resume (`src/host/takeover.ts`) pauses the agent when the
   user uses the computer. It notices input by polling Windows' last-input time every 100 ms
   (`GetLastInputInfo`). That clock can't tell the user's input from the agent's simulated input, so
   while the agent is typing every key is ignored, and while it clicks every mouse event is ignored.
   A user who starts typing while the agent types isn't noticed until the agent's next
   24-character piece.
2. **Esc twice stops computer use** from any app, even when Clowder isn't the front window. Today
   the only Stop is on the take-over banner, which appears only once the agent is paused.

## What the user gets

- Typing or clicking anywhere outside Clowder pauses the agent's screen actions at once, even in
  the middle of the agent's own typing or clicking.
- Pressing **Esc twice** quickly, in any app, stops every agent that is using This PC (decided:
  only This PC runs; other agents keep working, and "Hey Chief" speech is not affected). The Esc
  presses still reach the app they were typed into; nothing is swallowed.
- A setting, on by default, in Screen tab → This PC, next to "When you use the computer":
  **"Watch the keyboard while agents use this PC"**, with the line "Clowder only notices that a key
  was pressed, never which one, so typing pauses the agent at once and Esc twice stops it." Turning
  it off brings back today's behaviour (polling only, no Esc twice).

## Goals, non-goals, anti-goals

- Goals: the user's real keys and clicks always count and the agent's own never do; Esc twice stops
  This PC runs; nothing about which keys were pressed is read beyond "a key" and "Esc", and nothing
  is stored, logged or sent.
- Non-goals: Mac (later, with Mac computer use); stopping agents that don't use This PC; a
  configurable stop shortcut.
- Anti-goals (a failure even if it works): anything that records or transmits keystrokes; slowing
  or blocking the user's typing; tripping antivirus; listening when no agent is using This PC.

## Approaches considered

- **A. Raw input in the existing watcher (chosen).** The watcher's hidden message-only window asks
  Windows for a copy of keyboard and mouse input in the background (`RegisterRawInputDevices`,
  `RIDEV_INPUTSINK`). Input from a real device carries a device handle; simulated input (`SendInput`,
  `SendKeys`, `mouse_event`, which the agent uses) has none. It receives a copy, so it can't slow or
  block input.
- B. Low-level hooks (`WH_KEYBOARD_LL` / `WH_MOUSE_LL`) in the watcher: precise ("injected" flag), but
  set up from PowerShell it is the textbook keylogger pattern most likely to trip Defender, and it
  sits in the input path (a stalled watcher lags typing until Windows silently drops the hook).
- C. A separate compiled helper: looks less suspicious than script, but needs a build and signing
  step. Kept as the fallback if A is ever flagged.

Spike (2026-12-16, throwaway, not in the app): a PowerShell `NativeWindow` with an `HWND_MESSAGE`
parent and `RIDEV_INPUTSINK` for keyboard (usage page 1, usage 6) and mouse (usage 2) received the
user's keys as real (73, including 7 Esc), the user's mouse as real, `SendKeys` keys and Esc as
simulated (device handle 0), and `mouse_event` as simulated. AMSI let the script run and Defender
logged no detection. A held key repeats key-down events with no key-up between, so Esc twice must
ignore repeats.

## Design

**Where it runs.** Inside the existing take-over watcher (`WATCH_SCRIPT` in `src/host/takeover.ts`).
It already runs only while an agent has used This PC in the last 3 minutes (`WATCH_IDLE_MS`) and is
started by `touchTakeover()`. Nothing listens otherwise. The watcher stays one process, with raw
input added next to its 100 ms polling loop.

**Never worse than today** (my call, from the builder check). Two kinds of input are treated exactly
as today, by today's rules (counted only when the agent isn't acting itself):

- Input with no device handle that the agent didn't send: the on-screen and touch keyboards, key
  remappers (PowerToys, AutoHotkey), voice typing, remote-control tools. Raw input can't tell these
  from the agent's input, so they are "unknown", not "agent".
- Input raw input can't see: an elevated (admin) window in front (Windows blocks a normal-level
  listener from its input), and the secure desktop (UAC prompt, Ctrl+Alt+Del, lock screen). The
  100 ms `GetLastInputInfo` poll keeps running as the backstop and reports it.

So only real-device input gets the new "always counts" treatment; everything else behaves as now.

**What the watcher reports** (one token per line on stdout, as today, never a key code):

- `k`: a real key went down (not a repeat) and the front window isn't Clowder's.
- `m`: the real pointer moved and the window under it isn't Clowder's (today's "m").
- `c`: a real mouse button or wheel, outside Clowder.
- `x`: Esc twice: two real Esc key-downs, each following an Esc key-up, the second within 600 ms of
  the first (my call: 600 ms). Counted whichever window is in front, including Clowder's, since
  stopping must work everywhere.
- `u`: input with no device handle (unknown origin), keys or clicks outside Clowder.
- `i`: the poll saw new input (`GetLastInputInfo` changed) and raw input reported nothing in that
  100 ms (an elevated window or the secure desktop), outside Clowder by today's `Ours(...)` rule.
- `fallback`: raw input couldn't be registered; the watcher keeps only the poll (today's behaviour).

Only real-device input is reported as `k`, `m`, `c` or `x`. The "Clowder's own window" rule is today's
(`Ours(...)`: the front window for keys, the window under the pointer for mouse), so typing a
message to the agent or clicking Allow still doesn't pause it. Pointer movement is reported at most
every 100 ms (raw mouse events arrive at about 60 a second); keys and clicks are reported at once.

**Inside the watcher, per raw event:** read the header's device handle and type; for the keyboard,
the key-down/up flag and whether the virtual key is Esc (0x1B). Nothing else from the event is read
or kept, and no buffer of keys exists.

**Take-over core (`Takeover` class).** `input(kind)` today drops input during the agent's own action
(`busyKeys`, `busyPointer`, `keysUntil`, `pointerUntil`). Real-device input (`k`, `m`, `c`) is
marked as known to be the user's and always counts, even during the agent's action. Unknown input
(`u`, `i`) and everything with raw input off (setting off, or `fallback`) follows today's rules
unchanged. Esc twice comes only from real-device Esc presses; a remapped Esc (no device handle) can't
trigger it (known limitation, stated in `docs/features.md`).

**Typing that is cut short.** `typeText` already checks `takeoverPaused()` between 24-character
pieces. With real keys now counted during the agent's typing, a user who types mid-piece pauses the
agent at the next piece (at most 24 characters later), and the agent is told what wasn't typed, as
today. The current piece can't be recalled once Windows has it.

**Esc twice.** On `x`, the host stops every run that is using This PC: the runs waiting on take-over
(as the banner's Stop does), and any run with a This PC action in progress or that acted on This PC
in its current reply. They end like the banner's Stop ("The user pressed Stop…", run stopped). A
toast in the app says "Stopped computer use (Esc pressed twice)". With no agent using This PC, `x`
does nothing (and after 3 idle minutes the watcher isn't running anyway).

**Setting.** Stored with the take-over settings (`takeoverSettings` / `setTakeoverSettings`, same
file), key `watchKeys: boolean`, default `true`. Changing it restarts the watcher in the new mode.
Shown in Screen tab → This PC with the wording above.

**When raw input isn't available** (my call, from the builder check). If the watcher reports
`fallback`, the host remembers it and the settings show a line under the setting: "Esc twice isn't
available on this PC right now. Typing still pauses the agent, except while it's typing itself."
The host retries registration the next time the watcher starts.

**Privacy wording.** The Settings line above. `docs/features.md` says only "a key was pressed" and
"Esc" are noticed, only while an agent uses This PC, and nothing is stored or sent.

## Constraints

- Windows only (the watcher is Windows-only today); Mac later.
- PowerShell `Add-Type` C#, like the current watcher; no native npm modules.
- The watcher must never write key identities anywhere (stdout, logs, files).
- If raw input fails, behave exactly as today (polling), never "no take-over".

## Left to the builder

- How the host finds "runs using This PC" for Esc twice (e.g. runs with a This PC action in progress
  or since their reply began, tracked where `touchTakeover()` is called in `src/host/engine.ts`).
- The message-loop structure in the watcher script (the spike used
  `System.Windows.Forms.Application.Run()` with a `NativeWindow`).
- Tests: the `Takeover` rule change in `src/host/takeover.check.ts` (real input counts during the
  agent's action, unknown input doesn't); Esc-twice timing (repeats ignored, 600 ms window) as a pure
  function with its own check; a live check that `SendKeys` input is reported as `u`, never `k`,
  and never as `x` (the spike's method).
- Check in the live test, not assumed: whether an elevated window in front really hides raw input
  (the poll covers it either way).
