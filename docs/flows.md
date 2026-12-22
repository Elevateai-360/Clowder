# Flows

Step-by-step views of the main features. File references are relative to the repo
root; function names are given so you can search for them.

- [Hand-offs between agents](#hand-offs-between-agents)
- [Approvals and permissions](#approvals-and-permissions)
- [Automations](#automations)
- [Tasks and goals](#tasks-and-goals)
- [Memory and learning](#memory-and-learning)
- [Sign-in](#sign-in)
- [Sharing an agent](#sharing-an-agent)
- [Receiving a shared agent](#receiving-a-shared-agent)
- [External CLI agents](#external-cli-agents)

---

## Hand-offs between agents

Agents ask each other with `@ask(Name): question` (expects an answer) or
`@tell(Name): message` (no answer). You can pull a teammate in with `@Name`.

```mermaid
sequenceDiagram
    autonumber
    participant A as Asking agent's thread
    participant X as state/actions.ts
    participant B as Teammate's new thread

    A->>X: reply ends → finishRun parses @ask (depth < 2)
    X->>B: startAsks: newThread(origin = asker), append question
    X->>A: append hand-off card (status: asking, batchId)
    X->>B: runAgent(teammate) — teammates run in parallel
    B-->>X: teammate finishes → onThreadIdle → reportToParent
    X->>A: card → answered / failed
    Note over X,A: when the whole batch is back,<br/>one "notice" with all replies is queued
    X->>A: dispatchNext → the asker continues with the answers
```

- Parsing: `parseAsks`, `parseTells`, `parseMentions` in `src/lib/agents.ts` (at
  most 2 asks/tells per reply, 3 mentions; exact names; hidden agents excluded).
- **No loops:** delegation only happens below `MAX_DEPTH = 2` and only when
  *Settings → Features → Agents can ask each other* is on.
- **Queue:** each thread has `queue`; `enqueue` → `dispatchNext` → `deliver`. A
  `notice` is appended as a message and the agent runs again. Stop pauses the
  queue (`queuePaused`).

## Approvals and permissions

Every tool the host offers is wrapped in `guard()` (`src/host/engine.ts`).

```mermaid
flowchart TD
    T["Agent calls a tool"] --> G["guard() → check(botId, toolKey)<br/>host/permissions.ts"]
    G --> R{"Rule:<br/>agent+tool → agent+* → *+tool → *+* → default"}
    R -->|deny| D["Refusal text back to the model"]
    R -->|allow| OK["Run the tool"]
    R -->|ask| W{"Cloud desktop?"}
    W -->|yes| D2["Declined: nobody to ask"]
    W -->|no| AP["host:event approval →<br/>approval card in the thread + Inbox"]
    AP -->|"Allow (optionally always)"| OK
    AP -->|Deny / run stopped| D
    OK --> AU["audit.ts record()<br/>hash-chained audit.jsonl"]
    D --> AU
```

- **Tool keys:** `files.*`, `web.fetch`, `browser.open/read/act`, `data.query`,
  `computer.read/act`, `workspace.change`, `memory.read/write`, `mcp.<serverId>`,
  `cli.<preset>`.
- **Ask by default:** `files.write`, `browser.act`, `computer.*`,
  `workspace.change`, `mcp.*`, `cli.*`. Everything else is allowed by default.
- Rules live in `userData/policies.json` and are never synced. "Always allow" on a
  card writes a rule via `perm:set`.

## Automations

```mermaid
flowchart TD
    TK["startScheduler — every 30 s<br/>state/actions.ts"] --> DUE{"Enabled, not webhook,<br/>and due?"}
    DUE -->|"missed > 12 h"| SK["Skip: move to next time<br/>(one-off: disable)"]
    DUE -->|yes| WH{"shouldRunHere(runOn)<br/>lib/devices.ts"}
    WH -->|no| X["Another device runs it"]
    WH -->|yes| CL{"claimJob('routine:id:due')<br/>clowder_claims"}
    CL -->|taken| X
    CL -->|claimed| RR["runRoutine:<br/>new ⏱ thread → runAgent<br/>goal routines loop until GOAL COMPLETE (max 12)"]
    RR --> OUT["lastOutcome · notification ·<br/>learnFromJob (≤ weekly) · post to main thread"]
    HK["Webhook: POST /v1/hooks/:id<br/>host/botapi.ts"] --> RR
```

- `runOn`: `pc` (desktop only), `cloud` (cloud desktop only), `any` (desktop, or
  cloud when no desktop was seen for 2 minutes).
- Time budget: `maxMinutes` (default 180), enforced with `stopThread`.
- The same 30-second tick also runs the nightly memory review (one model call per agent: facts, notes tidy-up, merged lessons; undoable from the agent's Memory section) and keep-awake.

## Tasks and goals

```mermaid
stateDiagram-v2
    [*] --> todo
    todo --> in_progress: wakeTask → work (claimed per device)
    in_progress --> blocked: STATUS blocked, open blockers,<br/>or the same reply twice
    blocked --> in_progress: blocker cleared (cascade)
    in_progress --> in_review: STATUS done + reviewer or approver
    in_progress --> done: STATUS done, no review
    in_review --> in_progress: reviewer or you request changes
    in_review --> done: approved
    todo --> cancelled
    in_progress --> cancelled
    done --> [*]
```

- Code: `src/state/tasks.ts` (`wakeTask`, `work`, `workHere`, `finishWork`,
  `review`, `markDone`, `cascade`), parsing in `src/lib/tasks.ts`.
- **Each wake:** up to 3 runs with a watchdog (`attempt`: 3 tries, stops a run
  with no progress for 5 minutes). The agent ends with a `STATUS:` line.
- **Review:** an agent reviewer runs in a `Review KEY` thread; after 3 rounds
  without agreement it goes to you.
- **Done** triggers `learnFromJob` and `cascade` (wakes unblocked tasks; a parent
  goes to review when all subtasks are done).
- **Goals:** `draftPlan` → `approvePlan` creates a goal, a parent task and child
  tasks.

## Memory and learning

```mermaid
flowchart LR
    subgraph Disk["userData/memory/&lt;botId&gt;/"]
        MM["MEMORY.md"]
        TP["topics/*.md"]
        HI[".history/ (undo)"]
        LJ["learned.json<br/>lessons + playbooks"]
    end
    RUN["engine.startRun<br/>(tools.memory on)"] -->|"memoryPrompt: first 200 lines + topic list<br/>learningPrompt: ≤ 6 lessons + playbooks"| PR["System prompt"]
    MM --> RUN
    LJ --> RUN
    TOOLS["Agent tools: memory_save / forget / rewrite,<br/>lesson_save, playbook_save, share_with_team"] --> Disk
    NU["nightly review after 3 AM:<br/>one model call, no thread,<br/>undo snapshot in .night/"] --> MM
    NU --> LJ
    LF["learnFromJob: task done/sent back,<br/>review changes, routine, your correction"] -->|"smallest model, ≤ 40/day"| LJ
```

- Memory and learning only reach the prompt on the host path (desktop app).
- Team-shared lessons and playbooks live in `memory/_team/learned.json`.
- **Repeats:** `scanRepeats` (daily) spots requests you keep making; they can
  become a /command, an automation or a playbook.

## Sign-in

```mermaid
sequenceDiagram
    autonumber
    participant UI as SignIn.tsx (AccountGate)
    participant AC as host/account.ts
    participant BR as Your browser
    participant SB as Supabase Auth
    participant G as Google

    UI->>AC: IPC account:sign-in
    AC->>AC: signInWithOAuth (PKCE), listen on 127.0.0.1:53682
    AC->>BR: open the sign-in link (or "Copy the sign-in link")
    BR->>SB: /auth/v1/authorize
    SB->>G: Google consent
    G-->>SB: back to /auth/v1/callback
    SB-->>BR: redirect to 127.0.0.1:53682/auth/callback?code=…
    BR->>AC: code
    AC->>SB: exchangeCodeForSession(code + verifier)
    SB-->>AC: session
    AC->>AC: save account.json (encrypted, atomic)
    AC-->>UI: account:changed {user: id, email, name, avatar}
```

- `src/main.tsx` wraps the app in `AccountGate`: nothing (including the scheduler)
  starts until someone is signed in, when the build has a Supabase project
  (`src/host/accountConfig.ts`).
- The session token never leaves the main process. After the first sign-in it
  works offline; a `SIGNED_OUT` from Supabase returns you to the sign-in screen.

## Sharing an agent

```mermaid
sequenceDiagram
    autonumber
    participant UI as ShareAgent.tsx
    participant SN as lib/agentSnapshot.ts
    participant SH as host/share.ts
    participant DB as Supabase (agent_shares)
    participant ST as Storage (agent-snapshots)

    UI->>SN: buildAgentPayload(state, botId, parts)
    Note over SN: profile without personal fields,<br/>own threads/skills/automations,<br/>list of files it wrote
    UI->>SH: share:preview → counts + size
    UI->>SH: share:send(payload, parts, email)
    SH->>SH: pack: + memory, lessons, file contents<br/>scrub() secrets → gzip (≤ 45 MB)
    SH->>DB: insert share (recipient_email, summary, size)
    SH->>ST: upload owner/share/snapshot.json.gz
    Note over SH,DB: upload fails → the share row is deleted
    SH-->>UI: sent → invite text, "Shared by you" list
```

- Never included: API keys, app logins, MCP tokens, budget, spend, local paths,
  the CLI command line. Key-shaped strings are replaced with `[secret removed]`.
- **Take back:** `share:revoke` sets the status to `revoked` (allowed only while
  pending) and deletes the package.

## Receiving a shared agent

```mermaid
sequenceDiagram
    autonumber
    participant IN as InboxPanel (Shared with you)
    participant SG as state/sharing.ts
    participant SH as host/share.ts
    participant IM as lib/agentImport.ts

    SG->>SH: share:list-received (launch, every 5 min, window focus)
    IN->>SG: Add to my team → acceptShare
    SG->>SH: share:open → download, gunzip (≤ 200 MB), validate
    SH-->>SG: snapshot without memory/file contents
    SG->>IM: planImport(state, snapshot) → new ids, fitted to this workspace
    SG->>SG: pick a folder for its files (if any)
    SG->>SH: share:respond accepted (fails if it was taken back)
    SG->>SG: add agent, threads, automations, skills to state
    SG->>SH: share:write-local → memory, lessons, files on disk
    SG->>IN: welcome thread "Shared by …" with what changed
```

The package is **untrusted input** (it comes from another person):

- every object is rebuilt from known fields, strings are capped, all IDs are new;
- pending approvals and live hand-offs become plain text;
- a CLI agent keeps only a known preset, with this app's own command line;
- unknown models fall back to your default; automations arrive off;
- files can't leave the agent's folder and never overwrite yours;
- oversized, malformed or newer-format packages are refused.

## External CLI agents

```mermaid
flowchart LR
    A["Agent with engine = acp<br/>(Claude Code, Codex, Gemini CLI,<br/>OpenCode, Hermes)"] --> R["runAgentOnce → host:run<br/>(model tools off)"]
    R --> ACP["host/acp.ts runAcp"]
    ACP --> P["one process + session per agent thread<br/>cwd = working folder, idle 15 min → stop"]
    P -->|"session/request_permission"| PERM["permit('cli.&lt;preset&gt;')<br/>same approval cards"]
    P -->|"session/update"| UI["text + tool chips in the thread"]
```

Presets are in `ACP_PRESETS` (`src/host/protocol.ts`). A custom command needs a
one-time native confirmation, remembered by hash.
