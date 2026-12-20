# PC Vision Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chief can see the one window it's working in as a picture and click, drag, hover, scroll and zoom anywhere in it, on Windows and Mac, with every This PC safety rule still holding.

**Architecture:** The existing helpers (the PowerShell UI Automation host in `src/host/computer.ts`, the Swift helper `native/mac-computer`) gain `capture`, `rect`, `hit` and `pointer` commands. A TypeScript executor (`src/host/vision.ts`) owns picture state, coordinate mapping, refusals and settling; numbered boxes are drawn in TypeScript on the bitmap, so one implementation serves both platforms. Claude on the Anthropic connection talks to it through the native `computer_toolset_20260801`; every other model that can see images gets the same actions as `screen_*` function tools.

**Tech Stack:** Electron 38 main process (TypeScript, `nativeImage`), Windows PowerShell 5 + C# P/Invoke (`PrintWindow`, `SendInput`, UI Automation), Swift (ScreenCaptureKit, CGEvent, AX), `@anthropic-ai/sdk` 1.13.

**Spec:** `docs/superpowers/specs/2026-12-19-pc-vision-mode-design.md`

## Global Constraints

- Only the window Chief is working in (`computer.screenNow().target`) is ever captured or acted on; nothing outside it, never a Clowder window.
- Picture long edge at most **1280 px**, JPEG. The API does not downscale; we must.
- Box numbers **are** control numbers: a capture with boxes refreshes the same control cache `computer_read` fills, so `computer_click 12` and box 12 are the same control.
- At most **60** boxes on one picture.
- Settle: after an action, capture until two consecutive pictures match, or **1.5 s** passes.
- A point is refused when the window moved or resized since the picture it came from, with the text "The window moved since your last look. Look again."
- The control name under the point (hit test) wins over the model's `target` text on cards, in the risk judge and in the audit log; both are shown.
- The risk judge receives text only (control name, model's description, window title), never a picture.
- Pictures are never written to disk, synced or shared with the crew; `KEEP_IMAGES = 3` stays.
- Claude toolset results echo `toolset_name: "computer"`; pictures only on `screenshot`, `zoom` and the **last** toolset action of a turn.
- Toolset calls in one turn run in order and stop at the first failure; the rest get "Skipped because the step before it failed."
- Native toolset only on the `anthropic` provider and only for model ids matching `/^claude-(opus|sonnet|haiku)-5|^claude-(fable|mythos)-5/`; everything else gets `screen_*` tools.
- Windows synthetic mouse input uses `SendInput` with `dwExtraInfo = 0x434C4457` ("CLDW"); Mac keeps its existing `eventSourceUserData` marker.
- The approval card button text is exactly **"Allow for this task in this window"**. After it, `screen_*` actions in that window skip the card until the run ends or the working window changes; paying and deleting are still fast-checked and asked about.
- Windows and Mac ship in the same release; the Mac side is compiled and unit-tested by the `mac-helper.yml` workflow only (no Mac here).
- Checks are `*.check.ts(x)` files run by `bash /d/personal-projects/tombot/.superpowers/all.sh <name>` (it `cd`s to the main checkout: in a worktree, run the same loop from the worktree root or copy the script with the path changed); typecheck with `npx tsc -p tsconfig.json --noEmit`, never an emitting tsc.
- Python edits write with `newline="\n"`.

## Review Focus

1. **Mixed-DPI monitors / a monitor left of the primary (negative x).** A click on a window on a 150 % monitor left of a 100 % primary lands where Chief aimed. Pinned by `toScreen` cases in Task 1 and the manual list in Task 10.
2. **A popup or menu opens over the working window** (a dropdown or dialog owned by it). Clicking it is allowed, while another app's window on top is refused. Pinned in Task 4 (`hit` popup vs other app).
3. **Clowder's own window overlaps the working window.** The picture doesn't show it and a click on that area is refused. Pinned in Task 2 (blackout in the fallback) and Task 4 (`own` refusal).
4. **PrintWindow returns black for a GPU or game window.** It falls back to the screen copy rather than sending Chief a black picture. Pinned by `isBlank` in Task 1, used in Task 2.
5. **The working window changes mid-task** (the user switches, or Chief opens another app). The window grant ends and the next vision action asks again; pictures from the old window are stale. Pinned in Task 7 (`WindowGrants.switched`) and Task 4 (stale on handle change).

---

### Task 1: Pure geometry and picture helpers

**Files:**
- Create: `src/host/visionGeometry.ts`
- Test: `src/host/visionGeometry.check.ts`

**Interfaces:**
- Produces:
  - `type Pt = { x: number; y: number }`, `type Rect = { x: number; y: number; w: number; h: number }`
  - `type Shot = { id: string; handle: number; rect: Rect; width: number; height: number; scale: number }` — `rect` is the window on screen in physical px; `width/height` the picture; `scale = width / rect.w`.
  - `fitSize(w: number, h: number, max = 1280): { width: number; height: number; scale: number }` — never upscales.
  - `toScreen(shot: Shot, p: Pt): Pt` — `rect.x + p.x / scale`, rounded; throws `RangeError("outside")` when `p` is outside `0..width-1 × 0..height-1`.
  - `sameRect(a: Rect, b: Rect): boolean` — ±1 px tolerance per field.
  - `dragPath(from: Pt, to: Pt, steps = 12): Pt[]` — `steps + 1` integer points, both ends included, evenly spaced.
  - `isBlank(bgra: Uint8Array, width: number, height: number): boolean` — true when ≥ 98 % of sampled pixels (every 16th) equal the first sampled pixel.
  - `sameImage(a: Uint8Array, b: Uint8Array): boolean` — equal length and ≤ 0.5 % of sampled bytes (every 16th) differ by more than 8.

- [ ] **Step 1: Write the failing checks** in `visionGeometry.check.ts` (header comment with the esbuild run line, like `screenSteps.check.ts`):
  - `fitSize(2560, 1440)` → `{ width: 1280, height: 720, scale: 0.5 }`; `fitSize(800, 600)` → `{ width: 800, height: 600, scale: 1 }`.
  - Shot `rect { x: -1920, y: 100, w: 2560, h: 1440 }`, 1280×720, scale 0.5: `toScreen(shot, { x: 640, y: 360 })` → `{ x: -640, y: 820 }`.
  - Shot `rect { x: 0, y: 0, w: 1920, h: 1080 }`, 1280×720, scale `2/3`: `(100, 50)` → `(150, 75)`.
  - `toScreen(shot, { x: 1280, y: 0 })` throws `/outside/`.
  - `sameRect` true for a 1 px difference, false for 3 px.
  - `dragPath({x:0,y:0}, {x:120,y:0}, 12)` has 13 points, first `{0,0}`, last `{120,0}`, each 10 apart.
  - `isBlank` true for an all-black 100×100 buffer; false with a 20×20 white square in it.
  - `sameImage` true for identical buffers; false after changing 10 % of the pixels.
- [ ] **Step 2: Run** the check → FAIL (module missing).
- [ ] **Step 3: Implement** the functions in `src/host/visionGeometry.ts`, with no Electron imports.
- [ ] **Step 4: Run** the check → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Vision: geometry and picture helpers"`.

### Task 2: Windows helper: capture, hit test, pointer input, SendInput marker

**Files:**
- Modify: `src/host/computer.ts` (the `SCRIPT` C# block and op switch; exported wrappers)
- Modify: `src/host/takeover.ts` (raw watcher C#: tagged synthetic input is the agent's)
- Test: `src/host/visionWire.check.ts`

**Interfaces:**
- Consumes: Task 1 `Pt`, `Rect`.
- Produces (exported from `computer.ts`; both platforms go through the existing `call(op, args)`):
  - `type Mark = { i: number; name: string; type: string; rect: Rect }` — `rect` window-relative, physical px.
  - `captureWindow(handle: number, o?: { max?: number; region?: Rect; marks?: boolean }): Promise<{ data: string; width: number; height: number; rect: Rect; marks: Mark[] }>` — `data` base64 JPEG quality 75, fitted to `max` (default 1280); `region` is window-relative physical px (zoom); with `marks`, the helper walks clickable controls as `read` does, **refills the control cache with the same numbering**, and returns them (TS keeps `controlNames` in sync as `readWindow` does).
  - `windowRect(handle: number): Promise<Rect | null>` — null when the window is gone or minimised.
  - `hitTest(p: Pt): Promise<{ handle: number; root: number; pid: number; own: boolean; name?: string; type?: string }>` — `root` = top-level root owner, `own` = belongs to Clowder.
  - `pointer(o: { kind: "click"; at: Pt; button: "left" | "right" | "middle"; count: 1 | 2 | 3 } | { kind: "move"; at: Pt } | { kind: "drag"; path: Pt[] } | { kind: "scroll"; at: Pt; dx: number; dy: number }): Promise<void>` — screen physical px; `dx/dy` in notches.
- New PowerShell ops: `capture`, `rect`, `hit`, `pointer`.

- [ ] **Step 1: Write the failing check** `visionWire.check.ts`: with the helper's `send` replaced through a test seam (add `setComputerSendForTests(fn)` to `computer.ts` if none exists), `captureWindow(5, { marks: true })` sends `{ op: "capture", handle: 5, max: 1280, marks: true }` and returns the parsed reply; `pointer({ kind: "drag", path })` sends `op: "pointer"` with the path unchanged; `hitTest` returns `own: true` as given.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: DPI** — replace `SetProcessDPIAware()` with `SetProcessDpiAwarenessContext((IntPtr)(-4))` (per-monitor v2), falling back to `SetProcessDPIAware()` when it returns false.
- [ ] **Step 4: SendInput** — add `SendInput` with `INPUT`/`MOUSEINPUT`; one `Mouse(flags, x, y, data)` helper sets `dwExtraInfo = 0x434C4457` and uses `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK` with coordinates normalised to the virtual screen. The existing `click` fallback moves from `SetCursorPos`+`mouse_event` to it. Drag: down at `path[0]`, one move per point 8 ms apart, up at the last. Scroll: `MOUSEEVENTF_WHEEL` / `MOUSEEVENTF_HWHEEL`, 120 per notch. `count` 2 or 3: clicks 40 ms apart.
- [ ] **Step 5: capture** — `Guard` the handle (Clowder's own windows throw, as today). Rect from `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)`. `PrintWindow(h, hdc, 2 /* PW_RENDERFULLCONTENT */)`; if the result is blank (the `isBlank` rule, in C#), bring the window front and `CopyFromScreen` the rect, then black out every part covered by a higher top-level window that isn't the target or owned by it (walk `GetWindow(GW_HWNDPREV)`). Crop to `region`, scale with `HighQualityBicubic` to fit `max`, JPEG 75, base64.
- [ ] **Step 6: hit and rect** — `hit`: `WindowFromPoint`, `GetAncestor(GA_ROOTOWNER = 3)`, pid, `own = pid == $selfPid`; `AutomationElement.FromPoint` for name/type (100-char cap as in `read`). `rect`: extended frame bounds; null if `IsIconic` or `!IsWindow`.
- [ ] **Step 7: Watcher** — in `takeover.ts`'s raw watcher C#, read `RAWMOUSE.ulExtraInformation`; non-real mouse input carrying `0x434C4457` is the agent's and emits nothing (today it may emit `u`).
- [ ] **Step 8: Run** the check → PASS; typecheck clean; the `takeover`, `staleClick` and `screenSteps` checks still pass.
- [ ] **Step 9: Manual** — a throwaway script (not committed) calls `captureWindow` on a Notepad window, writes the JPEG to `%TEMP%`, then `pointer` clicks the middle of the text area. Confirm the picture shows only Notepad and the caret moves. Put the result in the task report.
- [ ] **Step 10: Commit** — `git commit -m "Vision: Windows capture, hit test and tagged pointer input"`.

### Task 3: Mac helper: capture, hit test, pointer input, Screen Recording

**Files:**
- Create: `native/mac-computer/Sources/clowder-computer/Capture.swift`
- Modify: `native/mac-computer/Sources/clowder-computer/Serve.swift` (ops `capture`, `rect`, `hit`, `pointer`; `alive` adds `screenRecording: Bool`)
- Modify: `native/mac-computer/Sources/clowder-computer/Input.swift` (drag, move, scroll, multi-click, right/middle, all through the existing marked event path)
- Modify: `native/mac-computer/Sources/ClowderComputerCore/Geometry.swift`, `Version.swift` (bump)
- Test: `native/mac-computer/Tests/ClowderComputerCoreTests/` (new geometry cases)
- Modify: `src/host/computer.ts` (`accessTrust` returns `screenRecording`), `src/host/macHelper.ts` (`MAC_NO_SCREEN_RECORDING`)

**Interfaces:**
- Consumes: Task 2's op contract, identical JSON in and out. Rects and points are **physical pixels** on both platforms: multiply AX/CG points by the screen's `backingScaleFactor` going out, divide coming in.
- Produces: the same `captureWindow / windowRect / hitTest / pointer` behaviour on Mac; `accessTrust(): Promise<{ accessibility: boolean; inputMonitoring: boolean; screenRecording: boolean }>`; `MAC_NO_SCREEN_RECORDING = "Clowder needs Screen Recording permission to see this window."`

- [ ] **Step 1: Failing Swift tests** in Core: `pointsToPixels(rect, scale: 2)` doubles every field and `pixelsToPoints` reverses it; a Swift `fitSize` twin matches Task 1's two cases; a `dragPath` twin matches Task 1's case.
- [ ] **Step 2: Implement** the Core helpers, then `Capture.swift`: `SCShareableContent.current` → the `SCWindow` for the handle's `CGWindowID` → `SCContentFilter(desktopIndependentWindow:)` → `SCScreenshotManager.captureImage` at the window's pixel size; crop `region`, scale to fit, JPEG 0.75 via `CGImageDestination`. When `CGPreflightScreenCaptureAccess()` is false, throw `MAC_NO_SCREEN_RECORDING`'s text and, once per session, call `CGRequestScreenCaptureAccess()`. With `marks`, reuse `Walk.swift` and refill the cache `read` uses.
- [ ] **Step 3: hit** — `AXUIElementCopyElementAtPosition` on the system-wide element for name/role; the window under the point from `CGWindowListCopyWindowInfo(.optionOnScreenOnly)` (topmost containing it); `own` through the existing `isOwn` pid check; `root` = that window's owner pid's window matching the target when the point is on its sheet/popup.
- [ ] **Step 4: pointer** — CGEvent down/up per button with `mouseEventClickState` for `count`; drag = down, `leftMouseDragged` per path point 8 ms apart, up; scroll = `CGEvent(scrollWheelEvent2Source:units: .line, …)`. All marked with `eventMarker`.
- [ ] **Step 5: TS** — `accessTrust` reads `screenRecording` from `alive`; export the message constant.
- [ ] **Step 6: Verify** — `npx tsc --noEmit` clean; push the branch; the `Mac helper` workflow (`swift test` + universal build) goes green.
- [ ] **Step 7: Commit** — `git commit -m "Vision: Mac capture, hit test, pointer input and Screen Recording"`.

### Task 4: Vision executor and numbered boxes

**Files:**
- Create: `src/host/visionMarks.ts`, `src/host/vision.ts`
- Test: `src/host/visionMarks.check.ts`, `src/host/vision.check.ts`

**Interfaces:**
- Consumes: Task 1 helpers; Task 2/3 `captureWindow`, `windowRect`, `hitTest`, `pointer`, `Mark`; `computer.screenNow().target`.
- Produces:
  - `pickMarks(marks: Mark[], width: number, height: number, scale: number, max = 60): Mark[]` — keeps marks fully inside the picture, drops ones under 6×6 picture px, then the first `max` in reading order (top-to-bottom, then left-to-right).
  - `drawMarks(bgra: Uint8Array, width: number, height: number, marks: Mark[], scale: number): void` — a 2 px outline per box in one high-contrast colour, its number in a filled tag at the box's top-left using a built-in 5×7 digit font at 2×; tags clamp inside the picture.
  - `marksText(marks: Mark[]): string` — e.g. `12 Buy now (button), 13 Quantity (spinner)`; names cut at 40 chars.
  - `class Vision` built from `VisionDeps = { capture, rect, hit, pointer, target: () => number, title: (h: number) => string | undefined, decode: (jpeg: string) => { bgra: Uint8Array; width: number; height: number }, encode: (bgra: Uint8Array, width: number, height: number) => string, sleep: (ms: number) => Promise<void>, now: () => number }`. Methods return `Promise<ToolOutcome>`; every acting method takes `picture?: boolean` (default true):
    - `look(o: { plain?: boolean })`
    - `click(o: { at?: Pt; box?: number; button?: "left" | "right" | "middle"; count?: 1 | 2 | 3 })`
    - `drag(o: { from: Pt; to: Pt })`, `move(o: { at: Pt })`, `scroll(o: { at: Pt; direction: "up" | "down" | "left" | "right"; amount?: number })` (amount default 3)
    - `zoom(o: { region: Rect })` — region in picture px; returns that area at up to 1280 px; later actions still use the full picture's coordinates.
    - `at(p: Pt): Promise<{ name?: string; type?: string } | { refused: string }>` — the checks and hit test, without acting (used before approval in Task 6).
  - `defaultVision(): Vision` wired to the real helpers and Electron `nativeImage` (`createFromBuffer(...).toBitmap()`, `createFromBitmap(...).toJPEG(75)`).
- Behaviour from the spec:
  - No working window → `isError`, "Pick the window first: open it (computer_open) or focus it (computer_focus)."
  - A point action before any `look` of this window → refused, "Look at the window first (screen_look)."
  - Stale (target handle changed since the picture, or `rect` not `sameRect`) → refused with the Global Constraints text.
  - Hit test: `own` → refused; `root` differs from the target's root and the hit window's pid differs from the target's pid → refused, "That point is outside the window you're working in." A popup owned by the target, or of the same process, is allowed.
  - `box` → the centre of that mark in the latest picture; unknown box → error "There's no box N. Look again."
  - After acting: settle per Global Constraints, then return the fresh picture (boxes on unless the last `look` was `plain`), with `marksText` in the text.
  - Outcome text names the hit control when there is one: `Clicked "Buy now" (button) at 412,300 in "Shop – Chrome".`

- [ ] **Step 1: Failing checks** `visionMarks.check.ts`: `pickMarks` drops a 4×4 mark and caps 80 marks at 60; `marksText` format and 40-char cut; `drawMarks` changes pixels on a box's outline and leaves its centre unchanged; a box touching the right edge keeps its tag inside the buffer.
- [ ] **Step 2: Failing checks** `vision.check.ts` (fake deps, no Electron):
  - `look` with no target → the "Pick the window first" text.
  - `click({ at })` before any `look` → `/Look at the window first/`.
  - `rect` moved after `look` → `/moved/`; target handle changed after `look` → `/moved/` (Review Focus 5).
  - `hit` on another app's window → `/outside the window/`; on a popup whose `root` is the target's root → allowed (Review Focus 2); `own` → refused (Review Focus 3).
  - `click({ box: 12 })` calls `pointer` at the screen centre of mark 12.
  - The outcome text has the hit name.
  - Settle: captures A then B, B → returns B after two post-action captures; a capture that keeps changing stops at 1.5 s on the fake clock.
  - `drag` calls `pointer` with `dragPath` mapped to screen points, and is refused if either end is outside.
  - After `zoom`, a `click` still maps with the full picture's scale.
  - `picture: false` → outcome has no `image`.
- [ ] **Step 3: Run** both checks → FAIL.
- [ ] **Step 4: Implement** `visionMarks.ts`, then `vision.ts`.
- [ ] **Step 5: Run** → PASS; typecheck clean.
- [ ] **Step 6: Commit** — `git commit -m "Vision: executor with refusals, settling and numbered boxes"`.

### Task 5: `screen_*` tools, permission keys, and who gets them

**Files:**
- Modify: `src/host/tools.ts` (`screenTools(platform)`, added after `computerTools()` in `buildHostTools`; new optional `HostTool.prepare`)
- Modify: `src/host/protocol.ts` (`toolKeyFor`)
- Modify: `src/host/engine.ts` (`actingOnScreen(..."pointer"...)` for every acting `screen_*`)
- Create: `src/lib/vision.ts`
- Test: `src/host/tools.check.ts` (extend), `src/lib/vision.check.ts`

**Interfaces:**
- Consumes: Task 4 `defaultVision()`.
- Produces:
  - Tools: `screen_look { plain?: boolean }`, `screen_click { x?, y?, box?, button?, count?, target: string }`, `screen_drag { from: {x,y}, to: {x,y}, target: string }`, `screen_move { x, y, target: string }`, `screen_scroll { x, y, direction, amount?, target: string }`, `screen_zoom { x, y, w, h }`. `target` is required on acting tools; its description: "What you're aiming at, e.g. \"the e2 pawn\" or \"the Save button\"."
  - `toolKeyFor("screen_look") === "computer.read"`; other `screen_*` → `"computer.act"`.
  - `canSeeImages(kind: string, modelId: string): boolean` — false only for ids matching `/embed|whisper|tts|-audio|o1-mini|o3-mini|deepseek-(r1|v3|chat|reasoner)|gpt-3\.5/i`.
  - `HostTool.prepare?: (input: Record<string, unknown>) => Promise<Record<string, unknown> | ToolOutcome>` — used by Task 6.
- Tool descriptions carry spec §6: try `computer_read` first; use `screen_*` when the control list lacks the target, a click by number changed nothing, or the task is visual (game, canvas, map, slider, drawing, dragging).
- Hidden when the run's model can't see images (`canSeeImages` on the connection kind and model id the run request carries; read `RunRequest` in `src/host/protocol.ts`) or `!computer.computerSupported()`.

- [ ] **Step 1: Failing checks** — `tools.check.ts`: with `tools.computer` on and a vision model the six tools exist; with model `deepseek-reasoner` they don't; the two `toolKeyFor` cases. `src/lib/vision.check.ts`: `canSeeImages("openai", "gpt-5.2")` true, `("openrouter", "deepseek/deepseek-r1")` false, `("anthropic", "claude-haiku-5-5")` true.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the tools (`run` calls the matching `Vision` method; `describe` prints action, point and `target`), the key mapping, the `actingOnScreen` kind, and `canSeeImages`.
- [ ] **Step 4: Run** → PASS; typecheck clean.
- [ ] **Step 5: Commit** — `git commit -m "Vision: screen tools and permissions"`.

### Task 6: Real names before approval, and the risk check

**Files:**
- Modify: `src/host/engine.ts` (`guard`: run `tool.prepare` before `describe`, return its outcome unasked and audited as refused when it refuses)
- Modify: `src/host/riskJudge.ts` (`unclearCase`: `screen_click`/`screen_drag` with no hit name are unclear; the judge's view for them is text only)
- Modify: `src/lib/voiceRisk.ts` (`alwaysConfirm` sees the hit name and the `target` through `describe`)
- Test: `src/host/riskCheck.check.ts`, `src/host/voicePermit.check.ts` (extend)

**Interfaces:**
- Consumes: Task 4 `Vision.at`; Task 5 `HostTool.prepare`.
- Produces: the acting `screen_*` tools' `prepare` sets `input._at = { name?, type? }` or returns the refusal outcome. `describe` renders `"Buy now" (button), model says "the e2 pawn"` when both exist, and the model's text alone otherwise.

- [ ] **Step 1: Failing checks**:
  - `alwaysConfirm("computer.act", 'screen_click "Buy now" (button), model says "the e2 pawn"')` → the pay category.
  - In Relaxed, a `screen_click` without `_at.name` reaches the judge; the view string has the window title and the model's description and no `data:image`.
  - A `screen_click` whose `prepare` refuses shows no card and is audited as refused.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; the full check run shows no new failures (the `speechWorker` check failing here is known).
- [ ] **Step 5: Commit** — `git commit -m "Vision: real control names for approvals and the risk check"`.

### Task 7: "Allow for this task in this window"

**Files:**
- Create: `src/host/windowGrants.ts`
- Modify: `src/host/protocol.ts` (`ApprovalRequest.window?: { handle: number; title: string }`)
- Modify: `src/host/engine.ts` (`waitForUser` sets `window` for acting `screen_*`; `resolveApproval(id, ok, scope?: "window")`; `permit` consults grants; grants cleared on run end; `computer_focus`/`computer_open` to another handle call `switched`)
- Modify: `src/host/index.ts` (`host:approve` third argument), `electron/preload.cjs` (`approve(approvalId, ok, scope)`), the renderer type of `window.desktop.host.approve`
- Modify: `src/state/actions.ts` (`resolveApproval(messageId, ok, always = false, scope?: "window")`), `src/components/MessageList.tsx` (the button)
- Test: `src/host/windowGrants.check.ts`

**Interfaces:**
- Produces: `class WindowGrants { grant(runId: string, handle: number): void; allows(runId: string, handle: number): boolean; switched(runId: string, handle: number): void; clear(runId: string): void }`.
- Rules: a granted acting `screen_*` in the granted window skips the card **unless** `alwaysConfirm` gives a category or the fast check says pay/delete; then the normal card shows, without the window button. For granted actions in typed runs the fast check still runs: give `riskCheck` a `granted?: boolean` so it doesn't return early on `!o.voice`. Typing and keys are not covered by the grant. The mobile relay's approve stays `(id, ok)`.
- UI: the button sits between "Allow" and "Always allow", styled like "Always allow", text **"Allow for this task in this window"**, `title` = `Until this task ends or ${agentName} moves to another window`; shown only when `body.window` is set.

- [ ] **Step 1: Failing check** `windowGrants.check.ts`: after `grant("r", 5)`, `allows("r", 5)` true; `allows("r", 6)` false; `allows("q", 5)` false; after `switched("r", 6)`, `allows("r", 5)` false; after `clear("r")`, false.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `WindowGrants`, then the engine, IPC, preload, state and card changes.
- [ ] **Step 4: Verify** — check passes; typecheck clean; `mobileCommands`, `voicePermit`, `riskCheck` checks still pass.
- [ ] **Step 5: UI pass** — transitions.dev and impeccable review of the changed card only (the button reuses the existing style; no new motion). Fix in-scope findings.
- [ ] **Step 6: Commit** — `git commit -m "Vision: allow for this task in this window"`.

### Task 8: Claude's native computer toolset

**Files:**
- Create: `src/lib/computerToolset.ts`
- Modify: `src/lib/llm.ts` (Anthropic loop), `src/lib/pastTools.ts` (`withCalls` keeps `toolset_name` on replayed calls)
- Test: `src/lib/computerToolset.check.ts`

**Interfaces:**
- Consumes: Task 5 tool names.
- Produces:
  - `useComputerToolset(kind: string, modelId: string): boolean` — `kind === "anthropic"` and the Global Constraints regex.
  - `TOOLSET_ENTRY = { type: "computer_toolset_20260801", configs: { left_mouse_down: { enabled: false }, left_mouse_up: { enabled: false }, hold_key: { enabled: false } } }`.
  - `TOOLSET_HIDES = ["screen_look", "screen_click", "screen_drag", "screen_move", "screen_scroll", "screen_zoom"]`; with the toolset on, these aren't declared and a `screen_click_box { box: number, target: string }` tool is declared for box clicks.
  - `toolsetCall(member: string, input: Record<string, unknown>): { tool: string; input: Record<string, unknown> } | { ok: string } | { error: string }` — `screenshot → screen_look {}`; `left_click | right_click | middle_click | double_click | triple_click → screen_click` with button and count; `left_click_drag → screen_drag`; `mouse_move → screen_move`; `scroll → screen_scroll`; `zoom → screen_zoom`; `type → computer_type`; `key → computer_key`; `wait → { ok }` after sleeping at most 5 s; `cursor_position → { ok: "x,y" }` of the last point used. `target` is `"(${member} at x,y)"` since the toolset carries none.
  - `runToolsetBatch(calls: { id: string; name: string; input: unknown }[], exec: (call, picture: boolean) => Promise<{ text: string; isError: boolean; image?: ToolImage }>): Promise<ToolsetResult[]>` — in order; after a failure the rest get "Skipped because the step before it failed."; each result has `toolset_name: "computer"`; `picture` true only for screenshot, zoom and the last call.
- **Before Step 3**, read the Computer Use docs page listed in the claude-api skill's `shared/live-sources.md` (through the `web-fetch` agent) and write each member's exact input field names into the check file's header comment. The mapping must follow them, not this plan's guesses (`coordinate`, `start_coordinate`, `scroll_direction`, `scroll_amount`, `region`, `text`, `duration`). If SDK 1.13's types lack the toolset entry or `toolset_name`, cast at the boundary as `llm.ts` already does for the web tools.
- Loop: in the Anthropic loop, blocks with `toolset_name === "computer"` go through `runToolsetBatch` (sequentially, before the turn's other calls, which keep today's handling); results from both are sent in one user message as today.

- [ ] **Step 1: Failing checks**: `useComputerToolset("anthropic", "claude-opus-5-5")` true, `("anthropic", "claude-sonnet-4-6")` false, `("openrouter", "anthropic/claude-opus-5-5")` false; each member maps as recorded; an unknown member → `{ error }`; `runToolsetBatch` keeps order, skips after a failure, echoes `toolset_name`, and asks for a picture only on screenshot, zoom and the last call.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `computerToolset.ts`, then wire `llm.ts` and `pastTools.withCalls`.
- [ ] **Step 4: Run** → PASS; typecheck clean; `pastTools` and `pruneReads` checks still pass.
- [ ] **Step 5: Commit** — `git commit -m "Vision: Claude computer toolset"`.

### Task 9: Mac Screen Recording card and Chief's instructions

**Files:**
- Modify: `src/components/MacPermissionCard.tsx` and `MacPermissionCard.check.tsx` — a Screen Recording row following the Accessibility row, opening `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture`
- Modify: the This PC guidance in Chief's instructions (find it with `grep -rn "computer_read" src/lib src/host --include=*.ts | grep -v check`)
- Modify: `docs/todo.md` — a line "PC vision mode: in progress (spec docs/superpowers/specs/2026-12-19-pc-vision-mode-design.md)"

- [ ] **Step 1: Failing check** — with `screenRecording: false` the card shows the Screen Recording row; with all three true it shows nothing.
- [ ] **Step 2: Run** → FAIL; implement; run → PASS.
- [ ] **Step 3: Instructions** — add: "Use the control list first. Use the screen_ tools when the list doesn't have what you need, a click by number changed nothing, or the task is visual: a game, a canvas, a map, a slider, drawing or dragging. Always say what you're aiming at in target." When This PC is on but the model can't see images, add instead: "You can't see the screen with this model. If a task needs looking at the screen (a game, a canvas, a map), tell the user to switch to a model that can see images."
- [ ] **Step 4: UI pass** — awwwards, transitions.dev and impeccable review of the card change only.
- [ ] **Step 5: Commit** — `git commit -m "Vision: Screen Recording card and instructions"`.

### Task 10: End-to-end on Windows

**Files:** none new unless a fix is needed.

- [ ] **Step 1:** `npm run desktop` from Windows Terminal (Orca's terminal can't write userData). Use a Claude 5-family model on the Anthropic connection.
- [ ] **Step 2:** Typed chat, This PC on: "Open lichess.org in Edge and play three moves against the computer as white." Expect a card with "Allow for this task in this window" on the first move; after pressing it, moves run without cards; pieces move.
- [ ] **Step 3:** Drag the volume slider in Settings → Sound; hover a menu in Paint; scroll a map on openstreetmap.org.
- [ ] **Step 4:** While it works: move the mouse → it pauses; Esc twice → it stops; put Clowder over the target → that area is black in the picture and a click there is refused.
- [ ] **Step 5:** Repeat Step 2 with an OpenAI vision model (plain `screen_*` tools); confirm a text-only model gets no screen tools.
- [ ] **Step 6:** If a second monitor at another scale is available, one click there lands correctly.
- [ ] **Step 7:** Record results in the task report; fix failures as separate commits.
