# Architecture

Clowder is an Electron app with three parts that talk over IPC:

| Part | Code | Runs in | Job |
|---|---|---|---|
| **Interface** | `src/` (React, Tailwind, Vite) | Renderer | Everything you see; app state; deciding what to run |
| **Electron main** | `electron/main.cjs` | Main process | Windows, the vault, files, network proxy, updates |
| **Agent host** | `src/host/` → bundled to `electron/host.cjs` | Main process | Agent runs, tools, permissions, audit log, memory, sync, devices, sign-in, sharing |
| **Bridge** | `electron/preload.cjs` | Preload | Exposes `window.desktop` to the interface; nothing else crosses over |

`src/lib/` is shared: the interface imports it, and the host bundle includes the
same files (with `./transport` swapped for the main-process version by
`scripts/build-host.mjs`).

```mermaid
flowchart TB
    subgraph Renderer["Renderer (no network, no keys)"]
        C["components/<br/>Composer, MessageList, Inbox,<br/>TeamMap, Settings…"]
        S["state/<br/>store.ts (state + persist)<br/>actions.ts (runs, hand-offs, routines)<br/>tasks.ts, sharing.ts, learning.ts"]
        L1["lib/ (shared)<br/>agents.ts prompts · llm.ts model calls<br/>tools.ts · mcp.ts · pricing.ts"]
        C --> S --> L1
    end

    subgraph Bridge["electron/preload.cjs"]
        WD["window.desktop<br/>host · vault · files · account · share<br/>state · device · memory · learning…"]
    end

    subgraph Main["Main process"]
        MC["electron/main.cjs<br/>vault.json · net proxy · fs · dialogs · updater"]
        subgraph Host["src/host (electron/host.cjs)"]
            E["engine.ts<br/>runs, guard, approvals"]
            T["tools.ts<br/>web · files · browser · computer<br/>data · memory · MCP"]
            PM["permissions.ts + audit.ts"]
            SY["sync.ts · devices.ts · db.ts"]
            ME["memory.ts · learning.ts"]
            AC["account.ts · share.ts"]
            AX["acp.ts · mcpLocal.ts · composio.ts<br/>browser.ts · computer.ts · botapi.ts"]
        end
    end

    S <-->|"IPC via window.desktop"| WD
    WD <--> MC
    WD <--> Host
    E --> T --> PM
```

## How a chat turn runs

You type in the Composer; the interface decides **where** the turn runs:

- **Desktop app with a real provider or a CLI agent:** in the host (main process).
  This is the normal path: it has tools, memory, permissions and the vault.
- **Browser preview, or the offline demo provider:** in the renderer, with no file
  tools, no approvals and no memory.

The rule lives in `runAgentOnce` (`src/state/actions.ts`):
`window.desktop?.host && (engine || protocol !== "demo")`.

```mermaid
sequenceDiagram
    autonumber
    actor U as You
    participant C as Composer
    participant A as state/actions.ts
    participant H as host/engine.ts
    participant L as lib/llm.ts
    participant P as AI provider

    U->>C: type a message
    C->>A: sendUserMessage(text)
    Note over A: /commands expanded.<br/>Busy agent: queue it (Thread.queue)
    A->>A: dispatchUser → parseMentions
    alt @mentions a teammate
        A->>A: startAsks (see Flows → hand-offs)
    else normal message
        A->>A: runAgent → runAgentOnce<br/>buildSystemPrompt + buildTurns<br/>budget / spend-limit checks
        A->>H: IPC host:run (RunRequest with runId)
        H->>H: add memoryPrompt + learningPrompt<br/>buildHostTools, wrap each in guard()
        H->>L: streamChat(...)
        loop up to 30 tool rounds
            L->>P: request (key added by the transport)
            P-->>L: streamed text / tool calls
            L->>H: tool call → guard → permission → audit → run
        end
        H-->>A: host:event text · tool · approval · done (with seq)
        A->>A: wireHost: batch text every 40 ms,<br/>finishRun: usage + cost, parse @ask / @tell
        A-->>C: message updates in the thread
    end
```

Details worth knowing:

- **Backup models:** `runAgent` retries with each of `bot.backupModels` on rate
  limits or outages.
- **After a reply** (top level only): check-before-done, reply suggestions, read
  aloud, and learning from your corrections.
- **Reloads don't lose runs:** the host journals runs to `userData/runs.json`;
  `reattachRuns` (called from `App.tsx`) replays them via `host:attach`.
- **Stop** sends `host:cancel`; queued messages wait until you resume.

## Keys and the vault

API keys never reach the interface. They're stored encrypted in the main process
and swapped into requests on the way out, **only** for the address they were
saved for.

```mermaid
flowchart LR
    A["Request built anywhere<br/>Authorization: Bearer vault:openai-1"] --> B{Which transport?}
    B -->|host bundle| C["src/host/transport.ts<br/>proxyFetch"]
    B -->|renderer on desktop| D["src/lib/transport.ts<br/>IPC net:start"]
    B -->|browser preview| E["plain fetch<br/>keys from localStorage"]
    C --> F["main.cjs secretFor(id, url)"]
    D --> F
    F --> G{"Key saved for<br/>this origin?"}
    G -->|yes| H["Send with the real key<br/>(no redirects with secrets)"]
    G -->|no| I["Refused + audit event"]
```

The database URL and the Clowder sign-in are kept **outside** the vault (encrypted
in `database.json` and `account.json`), because vault entries can be substituted
into request headers.

## Saving and sync

```mermaid
flowchart LR
    ST["store.ts setState"] -->|"persist(), 400 ms debounce"| SV["IPC state:save"]
    SV --> SJ[("userData/state.json<br/>atomic write")]
    SJ --> TK["sync.ts tick every 5 s"]
    TK -->|"push changed rows<br/>(content hash)"| PG[("Postgres<br/>clowder_* tables")]
    PG -->|"pull newer rows,<br/>last writer wins"| TK
    TK -->|"IPC state:remote"| AR["store.ts applyRemote"]
```

- The browser preview saves to `localStorage` instead.
- **Synced:** agents, threads, messages (not while streaming), automations, usage,
  and settings rows (connections, prefs, apps, MCP servers, skills, tasks, goals…).
- **Never synced:** keys, `workingFolder`, permission rules.
- **Delete guard:** more than 25 deletions at once wait for confirmation
  (`db:confirm-deletes`).
- **Devices:** each device heartbeats into `clowder_devices`; work is claimed in
  `clowder_claims` so a routine or task runs on exactly one device.

## Security boundaries

| Boundary | How |
|---|---|
| Interface can't reach the network | Strict CSP in the packaged app (`vite.config.ts`); all requests go through main |
| Keys stay in main | Vault + `vault:<id>` placeholders, bound to one origin |
| Agent actions are gated | `guard()` → `permissions.ts` (allow / ask / deny) → audit log |
| Audit log can't be quietly edited | Hash-chained JSONL (`audit.ts`) |
| Files stay in their folder | `insideRoot` in `main.cjs` checks every path |
| Sign-in token stays in main | `account.ts`; the page only sees name, email, picture |
| Shared agents are untrusted input | `agentImport.ts` rebuilds everything; see [Flows → receiving](flows.md#receiving-a-shared-agent) |
