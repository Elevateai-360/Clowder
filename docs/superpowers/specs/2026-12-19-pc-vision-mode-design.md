# PC vision mode — design

Date: 2026-12-19
Status: draft, waiting for the owner's approval

## Why

The owner tried to have Chief play chess in a browser, and it couldn't. Other agents can move the mouse and click anything on screen. Chief can't, because today it only sees and acts through lists of named controls: UI Automation on Windows, Accessibility on Mac, and the DOM in the browser. A chess board, a canvas, a game, a map, a slider, or any app that hides its controls has no names to read, so Chief is blind there.

The owner wants Chief to **see the screen and use the mouse like a person**, on the user's own PC first. The browser inside Clowder can come later.

## Decided by the owner

- **PC first.** "This PC" (Windows and Mac) comes before Clowder's built-in browser.
- **Only the window it's working in.** Chief sees one window, the one it's working in, never the whole desktop. Other windows, other screens and the taskbar or Dock stay out of its sight.
- **Use the best technical features and architecture.** The choices below are my calls under that instruction (see "My calls").
- **Approvals: "Allow for this task in this window".** The approval card for a vision action gets this button. After it, vision actions in that window run without cards until the task ends or Chief switches windows. Paying and deleting are still checked and asked about.
- **Windows and Mac ship together**, in one release, with the Mac side untested on a real Mac (as with 0.33.0).

## Goals

- Chief can look at the window it's working in as a picture, and click, double-click, right-click, drag, hover and scroll at any point in it.
- It works for things with no named controls: board games, canvas apps, maps, sliders, drawing, video players, custom-drawn apps.
- It works with Claude models through Anthropic's native computer-use toolset, and with any other model that can see images through ordinary tools.
- Every existing safety rule still holds: the user's own input takes over, Esc twice stops, Clowder's windows are off-limits, the approval modes (Relaxed / Strict) and the risk judge still ask before paying or deleting, and every step is audited.

## Non-goals

- Seeing the whole desktop or several windows at once.
- Vision in Clowder's built-in browser (later, separate design).
- Vision for the Orgo cloud computers (they already work from screenshots).
- Live video or a screen stream. Chief sees still pictures.
- Reading text from the picture with our own OCR. The model reads the picture.

## Anti-goals (would make this a failure even if it works)

- Chief sees or clicks anything outside the window it was given, including Clowder itself.
- A click lands somewhere the user didn't expect because of display scaling or a second monitor.
- The agent's mouse fights the user's mouse, or Esc / taking over stops working.
- Vision silently replaces the text mode and makes ordinary tasks slower and more expensive.
- A risky click (Buy, Delete, Send) goes through in vision mode when the same click by control number would have asked.

## How it works today (what this builds on)

- **Windows:** `src/host/computer.ts` keeps one PowerShell process running UI Automation, fed JSON over stdin. It already calls `SetCursorPos` + `mouse_event`, is DPI-aware, and brings windows to the front with `AttachThreadInput`.
- **Mac:** the Swift helper `native/mac-computer` (`clowder-computer`) does the same through Accessibility and CGEvent (`Input.swift`, `Serve.swift`, `Windows.swift`), and checks that it never touches Clowder's own process.
- **Tools today:** `computer_windows`, `computer_read`, `computer_open`, `computer_media`, `computer_focus`, `computer_click` (by control number), `computer_type`, `computer_key`.
- **Pictures in tool results already work.** `ToolOutcome.image` goes back as an Anthropic image block, an OpenAI `image_url`, or a Responses `input_image`. `KEEP_IMAGES = 3` swaps older pictures for a short note.
- **Orgo cloud tools** already click at x/y from screenshots (`cloud_screenshot`, `cloud_click`, …), so the prompt wording and the x/y idea are proven.
- **Safety pieces:** `takeover.ts` (user input pauses the agent, Esc twice stops, it tells injected input from the user's), `screenLease.ts` (one agent on the screen at a time), `screenSteps.ts`, `judgeView.ts`, the risk judge (`src/host/riskJudge.ts`, `src/lib/riskJudge.ts`) and the approval modes.

## Approaches considered

1. **Pure pixels, whole screen** (what most computer-use demos do). Simple and general, but it shows Chief everything on screen, including Clowder, other apps and notifications. Ruled out by the owner's "only the window it's working in".
2. **Pure pixels, one window.** Screenshot one window, click at x/y. Works everywhere, but throws away the control names we already have, so ordinary clicks get less accurate and the risk judge loses the button name it relies on.
3. **One window, picture plus numbered boxes (chosen).** Screenshot the one window and, when the app exposes controls, draw small numbered boxes over them (set-of-marks). Chief can click a box by number, which is exact and carries the control's name to the risk judge, or click any x/y point when there's no box (a chess square, a canvas). This keeps the accuracy and safety of today's text mode and adds the pixels where text fails.

Approach 3 because it is the only one that meets the owner's scope, keeps the approval cards meaningful, and still handles games and canvases.

## The design

### 1. Capturing the window

The capture lives in the helpers we already run, so there's no new process.

- **Windows:** the PowerShell host gets a `capture` command. It uses `PrintWindow` with `PW_RENDERFULLCONTENT` on the target window, which works even when the window is partly covered and handles GPU-drawn apps (browsers, Electron, games in windowed mode). If `PrintWindow` returns a blank image (some games and video players), it falls back to `CopyFromScreen` of the window's rectangle after bringing it to the front.
- **Mac:** the Swift helper gets a `capture` command using ScreenCaptureKit with a single-window filter (`SCContentFilter(desktopIndependentWindow:)`), which captures exactly that window and nothing else. This needs the macOS **Screen Recording** permission, asked for with a card like the existing Accessibility card.
- **Size:** the picture is scaled so its long edge is at most 1280 px (my call: a good balance of cost and accuracy for one window; Anthropic suggests up to 1080p for full screens) and sent as JPEG. The API doesn't downscale computer-use screenshots for us, so we must.
- **Coordinates:** the helper returns, with every picture, the window's rectangle on screen in physical pixels, the scale factor from picture to screen, and the monitor's DPI. A point Chief picks in the picture is mapped back as `screen = windowOrigin + point / scale`. Per-monitor DPI and negative coordinates on left-hand monitors are handled in the helper, not in TypeScript.
- **Freshness:** each picture gets an id. An action that names a point is checked against the latest picture's id and the window's current rectangle; if the window moved or resized since, the action is refused with "the window moved, look again", so a click never lands on a stale spot.

### 2. Numbered boxes (set-of-marks)

- After capturing, the helper lists the window's visible, clickable controls (the same walk `computer_read` already does) and returns their rectangles.
- TypeScript draws small numbered labels on a copy of the picture (`sharp` or a canvas in the main process, my call at plan time). Up to about 60 boxes; past that only the controls Chief hasn't seen yet in the text list get boxes, to keep the picture readable.
- The tool result carries the picture **and** a short text list ("12 Buy now (button), 13 Quantity (spin box), …"), so the model has the names even when the label is small.
- A **plain** picture (no boxes) is also available, because boxes can cover what matters on a game board.

### 3. Actions

One executor, `src/host/vision.ts`, does every action. Each action brings the window to the front if needed, performs the input, waits for the window to settle (no change between two quick captures, or up to about 1.5 s), and returns a fresh picture.

| Action | What it does |
|---|---|
| look | Take a picture of the window (boxes on by default, `plain` to turn them off) |
| click | Left, right, middle or double click at a box number or at x/y |
| drag | Press at one point, move in small steps, release at another (chess moves, sliders, drawing) |
| move | Move the mouse to a point and wait, for hover menus and tooltips |
| scroll | Scroll up/down/left/right at a point, by a number of notches |
| zoom | Return a close-up of part of the window at higher detail, for small text or fine aim |
| type / key | The existing `computer_type` and `computer_key` |

Input on Windows moves from `mouse_event` to **`SendInput`**, with Clowder's own marker in `dwExtraInfo`, so the takeover watcher can tell the agent's input from the user's with certainty instead of by timing. On Mac this already exists: `Input.swift` tags events with `eventSourceUserData` and `Watch.swift` checks it.

The Windows helper today calls `SetProcessDPIAware` (system DPI). Capture and pixel clicks need **per-monitor (v2) awareness** so points map correctly on mixed-scale monitors. Switching it changes how today's control-number clicks land, so the switch comes with a re-check of those clicks at 100 %, 150 % and mixed scales.

### 4. Talking to the models

- **Claude (Anthropic connection):** use the native **`computer_toolset_20260801`** entry. It is the only form current Claude models accept on the Claude API, it needs no beta header, and Claude is trained on it. The toolset's actions (screenshot, left_click, left_click_drag, mouse_move, scroll, zoom, type, key, …) map onto the executor above. Points come in the picture's pixel space, which is exactly what we send. Box numbers don't exist in that toolset, so for Claude we add one small extra tool, `screen_click_box`, and the box list arrives as text alongside the picture.
  - The Anthropic loop in `src/lib/llm.ts` needs three changes: declare the toolset entry; route `tool_use` blocks that carry `toolset_name: "computer"` to the vision executor; and send each result back with `toolset_name: "computer"` echoed.
  - **Pictures in toolset results:** screenshot and zoom return their picture. Other actions return "OK", except the **last action of a turn**, which also carries the settle picture, so Claude sees the outcome without spending a turn on a screenshot. This keeps one picture per turn, so `KEEP_IMAGES = 3` never pushes out the picture Claude is aiming from.
  - The toolset entry takes no screen size, so a window resizing or Chief switching windows needs no change to the entry and doesn't break prompt caching. Pictures are sent at their own size (no padding).
  - Claude can send several computer actions in one turn and they must run **in order**. Screen steps already run one at a time through `inOrder` in `screenSteps.ts`; what's new is stopping at the first failure (the rest get "skipped because the step before failed").
  - Only the `anthropic` provider uses the native toolset. Claude reached through Clowder credits, OpenRouter or a custom OpenAI-style provider gets the plain tools below, so no provider is sent a toolset entry it might reject.
- **Other models that can see images** (OpenAI, OpenRouter, credits, etc.): the same actions as ordinary function tools named `screen_look`, `screen_click`, `screen_drag`, `screen_move`, `screen_scroll`, `screen_zoom`, all going to the same executor. Each returns its settle picture.
- **Models that can't see images:** the vision tools are hidden, and if a task needs them, Chief says so and suggests a model that can see.

### 5. Safety

- **One window, enforced in the helper.** Vision mode is tied to the window Chief is working in (the one it opened or focused). The capture only ever covers that window. Pictures never include other windows, even if they overlap it (PrintWindow and ScreenCaptureKit's window filter both draw only that window; the `CopyFromScreen` fallback blacks out any part covered by another window).
- **Clicks stay inside.** Before any click, drag or scroll, the helper checks the window under the point (`WindowFromPoint` / the Mac equivalent) and its process. If it isn't the working window, or belongs to Clowder, the action is refused. A drag checks both ends and the path's box.
- **Approval cards and the risk judge get the real name, not just the model's word.** Every action carries a short `target` description from the model ("the e2 pawn"). Before acting, the helper also asks the system what control is under the point (UI Automation `ElementFromPoint` on Windows, the Accessibility hit test on Mac). When it finds a named control, **that name wins** and goes on the card, to the judge and into the audit log, next to the model's description, so a model can't call "Buy now" a pawn. When there's no named control (a canvas, a board), the model's description is used.
- **The judge sees text, not pictures.** The risk judge may run on a different provider from the chat model, so it gets the control name under the point, the model's description and the window title, never the picture. Pictures go only to the model the user picked.
- **Approval modes.** In voice runs, Relaxed sends any vision action with no named control, or whose name or description sounds like paying or deleting, to the same fast check that unnamed clicks get today; Strict also asks before sending, posting, sharing and settings, as today.
- **"Allow for this task in this window."** In typed runs, vision actions use the existing `computer.act` permission. Its approval card gets a new button, "Allow for this task in this window". Once pressed, vision actions in that window run without cards until the task ends or Chief moves to another window. Paying and deleting are still checked with the fast check and asked about, even after this.
- **Takeover, Esc twice, the screen lease and the audit log are reused as they are.** The SendInput marker makes takeover more reliable, not less.
- **Pictures stay local and short-lived.** Pictures go to the model the user picked and into nothing else: not saved to disk, not synced, not shared with the crew. `KEEP_IMAGES` keeps only the last few in the conversation.

### 6. When Chief uses vision

Text mode stays the default because it's faster, cheaper and exact. Chief switches to vision when:

- the control list doesn't contain what it needs, or a click by number didn't change anything;
- the task is visual by nature (a game, a canvas, a map, a chart, a slider, drawing, dragging);
- the user asks it to look.

This is taught in Chief's instructions and the tool descriptions, not hard-coded, with one hard rule: `look` is only offered after the window has been chosen with `computer_open` or `computer_focus`.

## My calls (the owner can override)

- Picture size: long edge up to 1280 px, JPEG.
- Approach 3 (picture plus numbered boxes) over pure pixels.
- Claude uses the native toolset; everyone else gets the same actions as plain tools; one executor behind both.
- SendInput with a marker on Windows, tagged CGEvents on Mac.
- A fresh picture after every action, once the window settles.
- Text mode stays the default; vision is the fallback and the tool for visual tasks.
- Pictures are never stored or synced.
- The control name under the point overrides the model's description on cards, the judge and the audit.
- The risk judge gets text only, never pictures.
- Claude through non-Anthropic providers uses the plain tools.
- One picture per turn for the Claude toolset (the last action's settle picture).

## Left to the builder

- Which library draws the box labels.
- The exact settle test and timeout.
- How drag paths are split into steps (count and timing), tuned so chess sites register the drag.
- Exact tool descriptions and Chief's instruction wording.
- The Mac Screen Recording card's copy, following the Accessibility card.

## Testing

- Unit checks for the coordinate mapping (scales 100–200 %, left-hand monitors with negative x, a window moved since the picture), the box-label list, the toolset result shape (`toolset_name` echoed; pictures on screenshot, zoom and the turn's last action only), the in-order run of batched actions with stop-at-first-failure, the hit-test name winning over the model's description, the "allow for this window" scope ending on a window switch, and the refusal of points outside the window or on Clowder.
- A manual test on Windows: play a few moves of chess on a chess website in a normal browser window, drag a slider in Settings, hover a menu, scroll a map.
- Mac ships in the same release, untested on a real Mac; the Mac tester runs the same list afterwards, including the Screen Recording permission card.
