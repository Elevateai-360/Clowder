# This PC on Mac Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents can use the user's other windows on a Mac (list, read, click, type, keys, open apps) with the takeover pause and Esc-twice stop, through a Swift helper shipped in the Mac app.

**Architecture:** A Swift program `clowder-computer` (in `native/mac-computer/`) answers the same line-by-line JSON commands as the Windows PowerShell helper (`serve` mode) and prints the same one-letter lines as the Windows watcher (`watch` mode). Pure logic lives in a `ClowderComputerCore` library with `swift test` tests. On the TypeScript side, `computer.ts` and `takeover.ts` launch the binary on `darwin` instead of PowerShell; Mac key names and Mac wording come from two small pure modules. A permission card in the This PC panel asks for Accessibility.

**Tech Stack:** Swift 5.9+ (Swift Package Manager, AppKit, ApplicationServices; no third-party packages), TypeScript, Electron 38 main process, React page. TS checks are `*.check.ts` run with `bash .superpowers/all.sh <basenames>`. Swift is built and tested on GitHub's `macos-15` runners (the developer is on Windows).

**Spec:** `docs/superpowers/specs/2026-12-19-mac-this-pc-design.md`

## Global Constraints

- One required permission: **Accessibility**. No Screen Recording, no Automation prompts. Input Monitoring only if Task 5 proves Esc needs it.
- Same tool names, inputs and answer shapes as Windows, except **`computer_media` is not offered on Mac** and the helper has no `media` / `media-do` ops.
- Clowder's own windows (owner pid = the pid passed to the helper, or that process's bundle id via `NSRunningApplication(processIdentifier:)`) are never listed, read, focused, clicked or typed into.
- `read`: at most **220** controls, names and values cut to **100** characters, finishes inside the **40 s** limit `computer.ts` gives it. Control types use the Windows names (role map in Task 2).
- Every event the helper posts carries `eventSourceUserData = 0x434C4F57` ("CLOW"). The watcher reports such events as `u`.
- "ctrl" is Control on Mac, never turned into Command. Mac adds `cmd`/`command` and `option`/`opt`.
- Mac wording: "Applications folder", "macOS", "this Mac" (Windows keeps "Start menu", "Windows", "this PC").
- Minimum macOS **12** (Electron 38's floor). Universal binary **arm64 + x86_64**.
- Binary at `Contents/Resources/bin/clowder-computer` when packaged; `native/mac-computer/.build/release/clowder-computer` in development.
- Windows and Linux behaviour and builds unchanged. Every existing check still passes on Windows.
- All files touched are LF. Typecheck with `npx tsc -p tsconfig.json --noEmit` (never an emitting `tsc`).

## Review Focus

1. **The window closes or changes between read and act** (a dialog closes, a tab switches): `click`/`type` fail with "gone since the last read" / "changed since the last read … Nothing was clicked", never act on whatever is there now. (Task 2 `RecheckTests`.)
2. **The user grants Accessibility while a run is going, or revokes it mid-run**: the next tool call works (or fails with the permission message) without restarting Clowder or the helper. (Task 3: trust checked per op; Task 9 checklist.)
3. **Typing emoji, accents, CJK and line breaks**: types as themselves via Unicode events; `\n` becomes Return. (Task 2 `TypingTests`; Task 9 checklist.)
4. **An app with hundreds of controls (Safari, Chrome, Mail)**: `read` stops at 220 and inside its time budget instead of timing out. (Task 2 `WalkBudgetTests`; Task 5 timing.)
5. **Clowder is in front when the agent types:** the agent brings its own window forward first (as on Windows); keys never land in Clowder. (Task 3 guard; Task 9 checklist.)

---

### Task 1: Swift package and CI loop

**Files:**
- Create: `native/mac-computer/Package.swift`
- Create: `native/mac-computer/Sources/ClowderComputerCore/Version.swift`
- Create: `native/mac-computer/Sources/clowder-computer/main.swift`
- Create: `native/mac-computer/Tests/ClowderComputerCoreTests/VersionTests.swift`
- Create: `.github/workflows/mac-helper.yml`
- Modify: `.gitignore` (add `native/mac-computer/.build/`)

**Interfaces:**
- Produces: package with library target `ClowderComputerCore`, executable target `clowder-computer`, test target `ClowderComputerCoreTests`; `public let helperProtocolVersion = 1`. `main.swift` dispatches on `CommandLine.arguments[1]`: `"serve"`, `"watch"`, `"--version"` (prints `1`); anything else prints usage to stderr and exits 2.
- Produces: workflow `mac-helper.yml` (on push/PR touching `native/**` or the workflow, and `workflow_dispatch`) that runs `swift test` and `swift build -c release --arch arm64 --arch x86_64`, copies the binary from `.build/apple/Products/Release/clowder-computer` to `.build/release/clowder-computer`, checks `lipo -info` lists both archs, and uploads it as artifact `clowder-computer`.

- [ ] **Step 1:** Write `VersionTests.testProtocolVersionIsOne` (`XCTAssertEqual(helperProtocolVersion, 1)`).
- [ ] **Step 2:** Write `Package.swift` (`swift-tools-version:5.9`, `platforms: [.macOS(.v12)]`), the three targets, and `main.swift` dispatch with `serve`/`watch` as stubs that print `{"ok":false,"error":"not yet"}` and exit.
- [ ] **Step 3:** Write `mac-helper.yml` (runs-on `macos-15`, `working-directory: native/mac-computer`).
- [ ] **Step 4:** Push the branch, then run `gh workflow run mac-helper.yml --ref <branch>` and `gh run watch`. Expected: tests pass, `lipo -info` prints `x86_64 arm64`, artifact uploaded.
- [ ] **Step 5:** Commit: `git add native/mac-computer .github/workflows/mac-helper.yml .gitignore && git commit -m "Mac This PC: Swift helper package and CI"`.

### Task 2: Pure helper logic (roles, re-check, keys, apps, typing, walk budget)

**Files:**
- Create: `native/mac-computer/Sources/ClowderComputerCore/{Roles,Recheck,Keys,Apps,Walk,Typing}.swift`
- Test: `native/mac-computer/Tests/ClowderComputerCoreTests/{RolesTests,RecheckTests,KeysTests,AppsTests,WalkBudgetTests,TypingTests}.swift`

**Interfaces:**
- Produces: `public func controlType(role: String, parentRole: String?) -> String?` (nil = not kept). Map: AXButton→Button, AXTextField→Edit, AXTextArea→Edit, AXCheckBox→CheckBox, AXRadioButton→RadioButton (TabItem when `parentRole == "AXTabGroup"`), AXPopUpButton→ComboBox, AXComboBox→ComboBox, AXMenuItem→MenuItem, AXLink→Hyperlink, AXRow→ListItem, AXCell→DataItem, AXStaticText→Text, AXWebArea→Document, AXSlider→Slider, AXMenuButton→SplitButton; everything else nil.
- Produces: `public struct Seen: Equatable { public let type: String; public let name: String }` and `public func recheck(index: Int, was: Seen?, now: Seen?, did: String) -> String?` returning the Windows error text exactly (nil = fine). Gone (`now == nil`): `"Control [\(index)] is gone since the last read: the window changed. Nothing was \(did). Read the window again (computer_read) and pick from the new list."` Changed (`was != nil && now != was`): `"Control [\(index)] changed since the last read: it was \(shown(was)), now it's \(shown(now)). Nothing was \(did). Read the window again (computer_read) and check it's still the one you want."` where `shown` is `Type 'name'`, or `Type` when the name is empty.
- Produces: `public struct KeyPress: Equatable { public let code: UInt16; public let flags: UInt64 }`, `public enum KeyError: Error, Equatable { case unknown(String) }`, `public func keyPress(mods: [String], key: String) throws -> KeyPress`. Mods: `cmd`→`CGEventFlags.maskCommand`, `ctrl`→`.maskControl`, `option`→`.maskAlternate`, `shift`→`.maskShift`. Keys: enter/return 36, tab 48, esc 53, backspace 51, delete 117, up 126, down 125, left 123, right 124, home 115, end 119, pageup 116, pagedown 121, space 49, f1–f12 = 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111; single letters and digits by the US ANSI `kVK_ANSI_*` codes.
- Produces: `public let appFolders: [String]` (`/Applications`, `/Applications/Utilities`, `/System/Applications`, `/System/Applications/Utilities`, `~/Applications` expanded) and `public func isLaunchableApp(path: String) -> Bool` (ends in `.app`, name not starting with `.`, not inside another `.app`).
- Produces: `public struct WalkBudget { public init(maxControls: Int = 220, maxNodes: Int = 5000, deadline: TimeInterval = 20, now: @escaping () -> TimeInterval = { Date().timeIntervalSince1970 }); public mutating func visit() -> Bool; public mutating func keep() -> Bool }` (`visit` false once nodes or time run out; `keep` false after 220) and `public func cut(_ s: String, _ n: Int = 100) -> String` (by `Character`, never splits a grapheme).
- Produces: `public enum TypingPiece: Equatable { case text(String); case returnKey }` and `public func typingEvents(_ text: String) -> [TypingPiece]`: `\r\n` → `\n`, split on `\n` into `.returnKey`; text pieces at most 20 UTF-16 units (the Unicode keyboard-event limit), never splitting a grapheme.

- [ ] **Step 1:** Write the tests. `RolesTests`: every row of the map; radio in tab group → TabItem; `AXGroup` → nil. `RecheckTests`: same → nil; now nil → gone text with `did: "clicked"`; `Button 'Save'` → `Button 'Delete all'` → changed text. `KeysTests`: (`["cmd"]`, `"s"`) → code 1, flags `.maskCommand`; `ctrl` stays `.maskControl`; `f5` → 96; `"hyper"` throws `.unknown("hyper")`. `AppsTests`: `/Applications/Safari.app` true; `/Applications/Foo.app/Contents/Bar.app` false; `/Applications/.Hidden.app` false. `WalkBudgetTests`: 221st `keep` false; `visit` false after 5000; `visit` false after the deadline with an injected clock. `TypingTests`: `"a\r\nb"` → `[.text("a"), .returnKey, .text("b")]`; 50 × `"👍🏽"` → every piece ≤ 20 UTF-16 units and joined equal to the input; `cut` of 120 `"é"` → 100 characters.
- [ ] **Step 2:** Run via Task 1's workflow (push, `gh run watch`). Expected: FAIL, symbols not defined.
- [ ] **Step 3:** Implement the six files to the signatures above.
- [ ] **Step 4:** Run the workflow. Expected: all `swift test` pass.
- [ ] **Step 5:** Commit: `"Mac This PC: helper roles, re-check, keys, apps, typing"`.

### Task 3: `serve` mode (Accessibility actions)

**Files:**
- Create: `native/mac-computer/Sources/clowder-computer/{Serve,Windows,Input}.swift`
- Modify: `native/mac-computer/Sources/clowder-computer/main.swift`
- Create: `scripts/mac-helper-smoke.mjs`
- Modify: `.github/workflows/mac-helper.yml` (run the smoke script after the build)

**Interfaces:**
- Consumes: everything from Task 2.
- Produces, one JSON object per line: `{id, op, ...}` in; `{id, ok: true, ...}` or `{id, ok: false, error}` out.
  - `trust {prompt?: bool}` → `{accessibility, inputMonitoring}` from `AXIsProcessTrustedWithOptions` (prompt option when `prompt`) and `CGPreflightListenEventAccess()`. `CGRequestListenEventAccess()` is called on `prompt` only if Task 5 says it's needed.
  - Every other op, when Accessibility isn't granted: `ok:false`, error `"Clowder doesn't have Accessibility permission yet; the user has been asked to allow it in System Settings. Nothing was done."` Checked on every op, so granting or revoking mid-run applies on the next call.
  - `windows` → `{windows: [{handle, title, app}]}`: `.regular` running apps except Clowder, their `AXWindows`; skip empty titles; minimised gets `" (minimised)"`; `handle` from `_AXUIElementGetWindow` (declared with `@_silgen_name`).
  - `alive {handle}` → `{open, title}`.
  - `read {handle}` → `{title, items: [{i, type, name, value}]}` using `controlType`, `WalkBudget`, `cut`; skips `AXHidden` and zero-size elements; stores element + `Seen` per index; sets the target window.
  - `focus {handle}` → `{title}`: unminimise, activate the app, `AXRaise` and set `AXMain`, then poll 8 × 50 ms that it is the focused window of the frontmost app. Failure text: `"macOS didn't let Clowder bring '<title>' to the front. Ask the user to click on that window once, then try again. Clicking controls still works without it."`
  - `click {index}` → `{what}`: `recheck(did: "clicked")`, then `AXPress`, else set `AXSelected`, else a marked mouse click at the centre; sleep 250 ms.
  - `type {text?, key?: {mods, key}, index?}` → `{into}`: `recheck(did: "typed")` when indexed and focus that control; bring the target to front (Windows texts with "macOS"); refuse with `"Clowder is in front. Focus the window you want first (computer_focus)."`; check the target is still in front just before sending; `text` as `typingEvents`, `key` as `keyPress`; all events marked.
  - `forget` → `{}`; `apps` → `{apps: [{name, id: bundleId}]}`; `launch {app}` → `{}` only for an id in `apps`, via `NSWorkspace.shared.openApplication(at:configuration:)` with no arguments, else `"That app isn't in the Applications folder. Nothing was opened."`
  - Unknown op (including `media`, `media-do`) → `"unknown op"`.
- Produces: `node scripts/mac-helper-smoke.mjs <binary>`: spawns `serve <its own pid>`, sends `trust`, `windows`, `{op:"nope"}`, exits 0 when each answer has the right `id` and shape (on CI `accessibility` is false and `windows` returns the permission error).

- [ ] **Step 1:** Write `scripts/mac-helper-smoke.mjs` with those three assertions and add it to `mac-helper.yml`.
- [ ] **Step 2:** Run the workflow. Expected: FAIL (stub answers).
- [ ] **Step 3:** Implement `Serve.swift` (line loop, one flushed line per answer), `Windows.swift` (list, lookup by handle, read walk, own-window guard), `Input.swift` (marked CGEvents, front checks).
- [ ] **Step 4:** Run the workflow. Expected: unit tests and smoke pass.
- [ ] **Step 5:** Commit: `"Mac This PC: serve mode"`.

### Task 4: `watch` mode (takeover and Esc twice)

**Files:**
- Create: `native/mac-computer/Sources/ClowderComputerCore/WatchLines.swift`
- Create: `native/mac-computer/Sources/clowder-computer/Watch.swift`
- Test: `native/mac-computer/Tests/ClowderComputerCoreTests/WatchLinesTests.swift`

**Interfaces:**
- Produces: `public enum InputKind: Equatable { case keyDown(isEsc: Bool, isRepeat: Bool); case keyUp(isEsc: Bool); case click; case move }` and `public struct WatchLines { public init(now: @escaping () -> TimeInterval); public mutating func raw(_ k: InputKind, marked: Bool, clowderFront: Bool, pointerOverClowder: Bool) -> String?; public mutating func poll(pointerMoved: Bool, idleReset: Bool) -> String? }`. Rules copy the Windows watcher (`takeover.ts` ~lines 400–463): marked key or click → `u`; real key down with Clowder not in front → `k`; Esc down → `e` once until its key up (repeats ignored); real click not over Clowder → `c`; real move not over Clowder → `m`; poll: moved → `m`, idle reset → `i`. Each kind at most once per 250 ms; `e` is not rate-limited.
- Produces: `clowder-computer watch <pid> raw|poll`: prints `ready raw` / `ready poll`. Raw uses `NSEvent.addGlobalMonitorForEvents` on an `NSApplication` run loop with `.accessory` policy (no Dock icon). If raw can't start, prints `fallback`, then `ready poll`, and carries on in poll mode in the same process. Poll checks `NSEvent.mouseLocation` and `CGEventSource.secondsSinceLastEventType` every 200 ms. Exits when stdin closes or the parent pid is gone.

- [ ] **Step 1:** Write `WatchLinesTests`: marked key down → `u`; real key down with Clowder in front → nil; Esc down, Esc repeat, Esc up, Esc down → `e`, nil, nil, `e`; two moves 100 ms apart → `m`, nil; poll moved → `m`; poll idle reset → `i`.
- [ ] **Step 2:** Run the workflow. Expected: FAIL.
- [ ] **Step 3:** Implement `WatchLines.swift` and `Watch.swift`; add to the smoke script: `watch <pid> poll` prints `ready poll` within 2 s.
- [ ] **Step 4:** Run the workflow. Expected: PASS.
- [ ] **Step 5:** Commit: `"Mac This PC: watch mode"`.

### Task 5: Early real-Mac check (gate before the permission card)

**Files:**
- Create: `docs/mac-this-pc-early-check.md` (plain steps for the tester)
- Modify: `docs/superpowers/specs/2026-12-19-mac-this-pc-design.md` (record the result in section 5)

- [ ] **Step 1:** Write the tester steps: download the `clowder-computer` artifact from the workflow run, `xattr -d com.apple.quarantine clowder-computer`, `chmod +x`, give Terminal Accessibility in System Settings, run `./clowder-computer watch 1 raw`, switch to Safari, press Esc twice, move the mouse; then `./clowder-computer serve 1`, paste `{"id":1,"op":"windows"}` and `{"id":2,"op":"read","handle":<a Safari handle>}`. They send back the Terminal output. Note in the doc: when testing from Terminal or `npm run desktop`, the permission belongs to Terminal, not Clowder.
- [ ] **Step 2:** Decide from the output: `e` lines appear with Accessibility alone → Input Monitoring **not** needed; no `e` but `m` works → it **is** needed. Also confirm the Safari `read` takes under 10 s and returns ≤ 220 items.
- [ ] **Step 3:** Record the result in the spec. Only if needed: turn on `CGRequestListenEventAccess()` in `trust {prompt}` (Task 3) and set `needInput` true for Task 8.
- [ ] **Step 4:** Commit: `"Mac This PC: early check result"`.

### Task 6: Mac keys and Mac wording (pure TS)

**Files:**
- Create: `src/host/macKeys.ts`, `src/host/pcWords.ts`
- Test: `src/host/macKeys.check.ts`, `src/host/pcWords.check.ts`
- Modify: `src/host/openApp.ts` (error texts use the words; `src/host/openApp.check.ts` stays green unchanged)

**Interfaces:**
- Produces: `export interface MacKey { mods: ("cmd" | "ctrl" | "option" | "shift")[]; key: string }` and `export function macKeyCombo(combo: string): MacKey`. Same key names as `KEY_NAMES` in `computer.ts`, plus `cmd`/`command`/`⌘`, `option`/`opt`/`alt` (all → `option`), `ctrl`/`control`. `key` is the lower-case name (`"enter"`, `"f5"`, `"s"`). Unknown → `Error('Unknown key "<combo>". Use names like enter, tab, esc, cmd+s, cmd+a, f5.')`.
- Produces: `export interface PcWords { appSource: string; os: string; machine: string }` and `export function pcWords(platform: NodeJS.Platform = process.platform): PcWords` → darwin `{ appSource: "Applications folder", os: "macOS", machine: "this Mac" }`, otherwise `{ appSource: "Start menu", os: "Windows", machine: "this PC" }`.
- Changes: `pickApp(apps, asked, words: PcWords = pcWords())` uses `words.appSource` wherever it said "Start menu".

- [ ] **Step 1:** Write `macKeys.check.ts`: `cmd+s` → `{mods:["cmd"], key:"s"}`; `ctrl+c` → mods `["ctrl"]`; `alt+left` → `{mods:["option"], key:"left"}`; `Enter` → `{mods:[], key:"enter"}`; `hyper+x` throws /Unknown key/. Write `pcWords.check.ts`: both platforms' exact strings; `pickApp(apps, "Photoshop", pcWords("darwin"))` throws /isn't in the Applications folder/.
- [ ] **Step 2:** Run: `bash .superpowers/all.sh macKeys pcWords`. Expected: FAIL.
- [ ] **Step 3:** Implement both modules and the `pickApp` parameter.
- [ ] **Step 4:** Run: `bash .superpowers/all.sh macKeys pcWords openApp`. Expected: `checks: 3 passed, 0 failed`.
- [ ] **Step 5:** Commit: `"Mac This PC: Mac key names and wording"`.

### Task 7: Wire `computer.ts`, `tools.ts` and `takeover.ts` to the helper

**Files:**
- Create: `src/host/macHelper.ts`
- Modify: `src/host/computer.ts` (`computerSupported`, `start`, `typeText`, `pressKey`, texts, new `accessTrust`)
- Modify: `src/host/tools.ts:360-425,683`
- Modify: `src/host/takeover.ts:606-660`
- Test: `src/host/macHelper.check.ts`; add cases to `src/host/tools.check.ts`

**Interfaces:**
- Consumes: `macKeyCombo`, `pcWords` (Task 6); helper ops (Task 3); watch lines (Task 4).
- Produces: `export function computerSupported(platform: NodeJS.Platform = process.platform): boolean` (true for `win32` and `darwin`).
- Produces (`macHelper.ts`): `export function macHelperPath(o: { packaged: boolean; resourcesPath: string; appRoot: string }): string` → packaged `<resourcesPath>/bin/clowder-computer`, dev `<appRoot>/native/mac-computer/.build/release/clowder-computer`; and `export const MAC_HELPER_MISSING = "The Mac helper isn't built. Run npm run mac-helper, then restart Clowder."` (the error when the file doesn't exist).
- Produces (`computer.ts`): `export async function accessTrust(prompt = false): Promise<{ accessibility: boolean; inputMonitoring: boolean }>`; on Windows resolves `{ accessibility: true, inputMonitoring: true }` without a call. The first time in a session a call fails with the permission error, `computer.ts` calls `accessTrust(true)` once so macOS shows its own prompt.
- Produces (`tools.ts`): `computerTools(platform: NodeJS.Platform = process.platform)`. On darwin: no `computer_media`; `computer_key` description uses `cmd+s`; `computer_click` description adds "To pause or play a video or music, read its window and click its own Pause or Play button."; "Start menu", "Windows" and "this PC" come from `pcWords(platform)`.
- Behaviour on darwin: `start()` spawns `macHelperPath(...)` with `["serve", String(process.pid)]`; `typeText` sends `{ text: chunk, index }` instead of SendKeys text (same chunking and takeover stop); `pressKey` sends `{ key: macKeyCombo(combo) }`. `takeover.ts`: `touchTakeover`/`watchForVoice` run on darwin; `startWatcher` spawns `macHelperPath(...)` with `["watch", String(process.pid), mode]` and feeds its lines to the unchanged `watcherSession`.

- [ ] **Step 1:** Write `macHelper.check.ts` (both paths). Add to `tools.check.ts`: `computerTools("darwin")` has no `computer_media`, `computer_key` description contains `cmd+s`, `computer_open` description contains "Applications folder"; `computerTools("win32")` unchanged from today; `computerSupported("darwin") === true`, `computerSupported("linux") === false`.
- [ ] **Step 2:** Run: `bash .superpowers/all.sh macHelper tools`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run: `bash .superpowers/all.sh` (all checks) and `npx tsc -p tsconfig.json --noEmit`. Expected: all pass, no type errors.
- [ ] **Step 5:** Commit: `"Mac This PC: run the Swift helper on Mac"`.

### Task 8: Permission card and This PC on Mac in the page

**Files:**
- Modify: `src/host/index.ts:750-753` (IPC `computer:trust-get`, `computer:trust-open`)
- Modify: `electron/preload.cjs:~314`, `src/desktop.d.ts:~299` (`computerTrust?: { get(): Promise<{ accessibility: boolean; inputMonitoring: boolean }>; open(which: "accessibility" | "input"): Promise<void> }`)
- Create: `src/components/MacPermissionCard.tsx`
- Modify: `src/components/RightPanel.tsx:158` (split the gate) and the This PC section that renders `TakeoverSetting` (card above it on Mac)
- Test: `src/components/MacPermissionCard.check.tsx`

**Interfaces:**
- Consumes: `accessTrust` (Task 7); `needInput` result from Task 5.
- Produces: `computer:trust-open` calls `shell.openExternal` with only `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` (`"accessibility"`) or `…?Privacy_ListenEvent` (`"input"`).
- Produces: `export function MacPermissionCard(props: { trust: { accessibility: boolean; inputMonitoring: boolean } | null; needInput: boolean; onOpen: (which: "accessibility" | "input") => void })`, which renders nothing when everything needed is granted or `trust` is null. Exact copy: title "Allow Clowder to use your other apps"; body "Clowder reads other apps' buttons and fields as text to click and type for you. No screenshots are taken."; button "Open System Settings"; note "After an update, macOS may ask again: switch Clowder off and on in the list." Second card, only when `needInput` and not granted: title "Allow Esc twice to stop agents"; body "So pressing Esc twice in any app stops what an agent is doing."; same button and note.
- The parent polls `computerTrust.get()` every 2 s while a card is showing and hides it once granted. Existing button styles; the card's appear/disappear uses a transitions.dev panel-reveal recipe.
- RightPanel gate: `pc` enabled on `win32` and `darwin`; `private` only on `win32`.

- [ ] **Step 1:** Write `MacPermissionCard.check.tsx` (render to static markup): not granted → exact title, body, note; granted → empty; `needInput` false → no second card; `needInput` true and input not granted → second title present.
- [ ] **Step 2:** Run: `bash .superpowers/all.sh MacPermissionCard`. Expected: FAIL.
- [ ] **Step 3:** Implement the IPC, preload, types, card and gate split.
- [ ] **Step 4:** Run: `bash .superpowers/all.sh` and the typecheck. Expected: all pass.
- [ ] **Step 5:** Commit: `"Mac This PC: permission card and This PC on Mac"`.

### Task 9: Ship the helper in the Mac app

**Files:**
- Modify: `.github/workflows/mac.yml` (before "Typecheck and build": `swift test`, universal build, `lipo` check, copy to `build/mac-bin/clowder-computer`; after packaging: the helper exists in both apps)
- Modify: `package.json` `build.mac` (`extraResources: [{ "from": "build/mac-bin", "to": "bin" }]`, `binaries: ["Contents/Resources/bin/clowder-computer"]`) and `scripts` (`"mac-helper": "node scripts/mac-helper.mjs"`)
- Create: `scripts/mac-helper.mjs` (on darwin: `swift build -c release` in `native/mac-computer`; elsewhere prints "Mac only, skipped" and exits 0)
- Modify: `scripts/desktop.mjs` (on darwin, run the helper build first when the binary is missing)
- Modify: `.gitignore` (`build/mac-bin/`)
- Create: `docs/mac-this-pc-test.md` (tester checklist)

- [ ] **Step 1:** Make the changes above. The post-package check is `test -x out/mac-arm64/Clowder.app/Contents/Resources/bin/clowder-computer && test -x out/mac/Clowder.app/Contents/Resources/bin/clowder-computer`.
- [ ] **Step 2:** Write `docs/mac-this-pc-test.md`: the spec's section 8 checklist as numbered plain steps with what should happen, plus revoke Accessibility mid-run (next action fails with the permission message, re-grant works without restart), type "Café 👍🏽 日本" + new line + "next line" into TextEdit, and click Clowder then ask the agent to type (nothing typed).
- [ ] **Step 3:** Run `npm run mac-helper` on Windows → "Mac only, skipped", exit 0. Push and run `gh workflow run mac.yml -f version=<package.json version> --ref <branch>`, then `gh run watch`. Expected: green, helper present in both apps.
- [ ] **Step 4:** Commit: `"Mac This PC: ship the helper in the Mac app"`.
- [ ] **Step 5:** Send the tester the CI-built app and `docs/mac-this-pc-test.md`; fix what comes back before release.
