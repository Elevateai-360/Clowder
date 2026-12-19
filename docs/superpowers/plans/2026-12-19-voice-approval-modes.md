# Voice approvals by Relaxed / Strict Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Voice runs ask before acting according to the Relaxed / Strict setting: Relaxed only before paying or deleting, Strict also before sending, posting, sharing and account settings; Strict stops repeating every request back.

**Architecture:** The classifier `alwaysConfirm` (src/lib/voiceRisk.ts) is unchanged; a new pure filter `asksInMode` decides whether its category asks in the current mode, and `permit()` in src/host/engine.ts applies it using the host's voice setting `repeatBack`. The conversation rules (src/lib/voiceConversation.ts) stop the Strict repeat-back and change the Chief's voice prompt lines. Settings copy follows.

**Tech Stack:** TypeScript, Electron host, React page. Checks are `*.check.ts(x)` files bundled with esbuild and run in Node.

**Spec:** docs/superpowers/specs/2026-12-19-voice-approval-modes-design.md

## Global Constraints

- Voice runs only (`run.voice` set). Typed and scheduled runs: no behaviour change.
- Relaxed asks: `pay`, `delete`. Strict asks: `pay`, `delete`, `send`, `post`, `share`, `settings`, `click`. `command` asks in neither.
- "No access" still denies; a Permissions "deny" still wins; blocked commands still refused (untouched code paths).
- A doubtful wake (wake phrase not clearly heard) is still repeated back in both modes.
- Mode source on the host: `voiceListenSettings().repeatBack` (`"relaxed" | "strict"`; host default `"relaxed"`).
- Typecheck with `npx tsc -p tsconfig.json --noEmit` only; never an emitting tsc.
- Run a check: `npx esbuild <file> --bundle --platform=node --outfile=node_modules/.cache/<name>.cjs && node node_modules/.cache/<name>.cjs` (JSX checks: follow the command in their header comment).
- Repo files are LF.

## Review Focus

1. A Strict voice run on an Enter press in a mail window: still goes through the risk judge then a card (category `send`), not silently run. Pinned in Task 1.
2. A Relaxed voice run clicking a "Delete" button or calling a `delete_file` tool: still asks. Pinned in Task 1.
3. A Relaxed voice run sending an email (Composio GMAIL_SEND_EMAIL): runs with no card. Pinned in Task 1.
4. A Strict request heard with a doubtful wake: still repeated back, only "yes" goes on. Pinned in Task 2.
5. A Strict follow-up after the Chief's question ("make it to Priya") acts directly without a repeat-back. Pinned in Task 2.

---

### Task 1: Ask by mode in voice runs

**Files:**
- Modify: `src/lib/voiceRisk.ts` (add export after `alwaysConfirm`)
- Modify: `src/host/engine.ts:309-311` (`permit()`)
- Test: `src/lib/voiceRisk.check.ts` (append)

**Interfaces:**
- Produces: `export function asksInMode(category: ConfirmCategory | null, mode: RepeatBack): boolean` in `src/lib/voiceRisk.ts` (`RepeatBack` from `./voiceListen`).

- [ ] **Step 1: Append the failing checks to `src/lib/voiceRisk.check.ts`** (merge the import into the existing import line)

```ts
for (const c of ["pay", "delete"] as const) {
  assert.equal(asksInMode(c, "relaxed"), true, `relaxed asks ${c}`);
  assert.equal(asksInMode(c, "strict"), true, `strict asks ${c}`);
}
for (const c of ["send", "post", "share", "settings", "click"] as const) {
  assert.equal(asksInMode(c, "relaxed"), false, `relaxed runs ${c}`);
  assert.equal(asksInMode(c, "strict"), true, `strict asks ${c}`);
}
assert.equal(asksInMode("command", "relaxed"), false);
assert.equal(asksInMode("command", "strict"), false);
assert.equal(asksInMode(null, "strict"), false);
// review focus 1-3: the classifier's answer, filtered by mode
const sendMail = alwaysConfirm("mcp.composio", "mcp_composio_X Apps · COMPOSIO_MULTI_EXECUTE_TOOL", '{"tools":[{"tool_slug":"GMAIL_SEND_EMAIL"}]}');
assert.equal(asksInMode(sendMail, "relaxed"), false);
assert.equal(asksInMode(sendMail, "strict"), true);
assert.equal(asksInMode(alwaysConfirm("computer.act", 'computer_key enter in "Inbox - Mail"', undefined), "strict"), true);
assert.equal(asksInMode(alwaysConfirm("computer.act", 'computer_click control [4] "Delete"', undefined), "relaxed"), true);
assert.equal(asksInMode(alwaysConfirm("mcp.files", "mcp_files_delete_file Files · delete_file", "{}"), "relaxed"), true);
```

- [ ] **Step 2: Run it; expect a failure that `asksInMode` is not exported**

- [ ] **Step 3: Implement `asksInMode` in `src/lib/voiceRisk.ts`** with two `ReadonlySet<ConfirmCategory>` constants (Relaxed: pay, delete; Strict: pay, delete, send, post, share, settings, click). Update the file's top comment to say the list is filtered by Relaxed / Strict.

- [ ] **Step 4: Wire it in `permit()`** (`src/host/engine.ts`): replace
  `const forced = run.voice ? alwaysConfirm(key, what, preview) : null;` with a version that keeps the category only when `asksInMode(category, voiceListenSettings().repeatBack)` is true, else `null`. Update the comment above it to name the modes. Nothing else in `permit()` changes.

- [ ] **Step 5: Run voiceRisk, voicePermit and tools checks, then typecheck**

Expected: `src/lib/voiceRisk.check.ts` passes with the new lines; `src/host/voicePermit.check.ts` and `src/host/tools.check.ts` pass unchanged; `npx tsc -p tsconfig.json --noEmit` clean.

- [ ] **Step 6: Commit**

```bash
git add src/lib/voiceRisk.ts src/lib/voiceRisk.check.ts src/host/engine.ts
git commit -m "Voice approvals: Relaxed asks only before paying or deleting, Strict also before sending, posting, sharing and settings"
```

### Task 2: Strict starts at once; the Chief's voice prompt per mode

**Files:**
- Modify: `src/lib/voiceConversation.ts` (`begin()`, `voicePromptSection()`)
- Test: `src/lib/voiceConversation.check.ts` (lines ~60, ~201, ~221, ~226-227 change)

**Interfaces:**
- Consumes: nothing new. `nextStep`, `voicePromptSection(stage, busyWith, mode)` keep their signatures.

- [ ] **Step 1: Update the checks to the new rules**
  - Line ~60: Strict + `wakeConfirmed: true` + not follow-up → actions `[{ kind: "send", text: "draft an email", stage: "act", fresh: true }]`, state `{ awaiting: "none" }`.
  - Lines ~201 and ~221: read the `heard` helper's default `wakeConfirmed`. Confirmed → expect `stage: "act", fresh: true`; unconfirmed → expect `stage: "restate"` with state `{ awaiting: "confirm", doubt: true }`.
  - Lines ~62-68 (`awaiting: "confirm"` states) stay: a doubtful repeat-back is still answered the same way.
  - Line ~70 stays (review focus 5: Strict follow-up acts directly).
  - Add (review focus 4): `nextStep(INITIAL, { kind: "heard", text: "pay the invoice", followUp: false, mode: "strict", wakeConfirmed: false })` → actions `[{ kind: "send", text: "pay the invoice", stage: "restate" }]`, state `{ awaiting: "confirm", doubt: true }`.
  - Lines ~226-227 become:
    ```ts
    assert.doesNotMatch(voicePromptSection("act", [], "strict"), /always confirm before sending|The user said yes/);
    assert.match(voicePromptSection("act", [], "strict"), /Start at once/);
    assert.match(voicePromptSection("act", [], "strict"), /paying, deleting, sending, posting, sharing or changing settings/);
    assert.match(voicePromptSection("act", [], "strict"), /important is unclear/);
    assert.match(voicePromptSection("act", [], "relaxed"), /only before paying for or deleting/);
    assert.doesNotMatch(voicePromptSection("act", [], "relaxed"), /sent, deleted, paid for, posted or shared/);
    ```

- [ ] **Step 2: Run; expect failures on the changed lines**

- [ ] **Step 3: Change `begin()`**: start at once (`stage: "act", fresh: true`, state `{ awaiting: "none" }`) whenever `wakeConfirmed`, in either mode; otherwise the doubtful repeat-back (`awaiting: "confirm", doubt: true`, `stage: "restate"`) in either mode. Update its comment.

- [ ] **Step 4: Change `voicePromptSection()`**: one first line for both modes (the Relaxed wording; drop the Strict-only "always confirm before sending…"). The `act` stage line per mode, exact copy:
  - Relaxed: `"Start at once, then reply in one or two sentences. Don't ask permission in words: the app itself asks the user only before paying for or deleting anything; everything else, just do. Ask one short question only when you really can't tell what the user meant, such as which Sam."`
  - Strict: `"Start at once, then reply in one or two sentences. Don't ask permission in words: the app itself asks the user before paying, deleting, sending, posting, sharing or changing settings. Ask one short question first when anything important is unclear, such as who it goes to, which one, or how much; don't ask about small things."`
  Remove the old final `else` branch ("The user said yes or asked a follow-up…"); the `restate`, `report` and busy branches are unchanged.

- [ ] **Step 5: Run voiceConversation, voiceWork and voiceTiming checks; typecheck.** Expected: all pass, tsc clean.

- [ ] **Step 6: Commit**

```bash
git add src/lib/voiceConversation.ts src/lib/voiceConversation.check.ts
git commit -m "Voice: Strict starts at once and asks only when something important is unclear"
```

### Task 3: Settings copy

**Files:**
- Modify: `src/components/VoiceSection.tsx:523-526`
- Test: `src/components/voiceSection.check.tsx` (~155, ~209)

- [ ] **Step 1: Update the checks**: line ~155 expects `Relaxed asks only before paying or deleting. Strict also asks before sending, posting, sharing or changing settings.`; line ~209's ordering check uses the new heading `When to ask first`; add `assert.ok(!html.includes("repeats your request"))`.

- [ ] **Step 2: Run; expect failure.**

- [ ] **Step 3: Change the block**: heading and `Choice` label → `When to ask first`; the two description lines become the one line above.

- [ ] **Step 4: Run voiceSection check; typecheck.** Expected: pass, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add src/components/VoiceSection.tsx src/components/voiceSection.check.tsx
git commit -m "Voice settings: say what Relaxed and Strict ask about"
```
