# Code map

What lives where. Paths are relative to the repo root.

```mermaid
flowchart TB
    ROOT["repo root"] --> EL["electron/<br/>main process + preload"]
    ROOT --> SRC["src/"]
    ROOT --> SUP["supabase/<br/>accounts backend"]
    ROOT --> SCR["scripts/<br/>build, release, QA"]
    ROOT --> RN["release-notes/"]
    SRC --> CO["components/<br/>the interface"]
    SRC --> STT["state/<br/>app state + behaviour"]
    SRC --> LIB["lib/<br/>shared logic"]
    SRC --> HO["host/<br/>main-process agent runtime"]
    SRC --> TY["types.ts · desktop.d.ts"]
    HO -.->|"scripts/build-host.mjs"| HC["electron/host.cjs<br/>(generated)"]
```

## `electron/`

| File | Responsibility |
|---|---|
| `main.cjs` | App lifecycle and windows; the vault (`vault.json`, safeStorage); the renderer's network proxy (`net:*`); working folders and file access (`fs:*`, `insideRoot`); dialogs; keep-awake; auto-updates; starts the host (`registerHost`) |
| `preload.cjs` | The only bridge: exposes `window.desktop` (typed in `src/desktop.d.ts`) |
| `host.cjs` | **Generated** from `src/host/index.ts`. Never edit; run `npm run build:host` |

## `src/host/` (main-process agent runtime)

| File | Responsibility |
|---|---|
| `index.ts` | `registerHost`: wires every host IPC channel and its dependencies |
| `engine.ts` | Run lifecycle and journal (`runs.json`), `guard()` permission wrapper, approvals, side completions |
| `tools.ts` | Builds the host tool set: web, files, browser, data, computer, workspace, memory/learning, MCP |
| `transport.ts` | Main-process `proxyFetch` with vault-key substitution |
| `permissions.ts` | Policy rules (`policies.json`), `check`, `setRule`, cloud allow-list |
| `audit.ts` | Hash-chained JSONL audit log, `verifyChain` |
| `protocol.ts` | Shared types, `ACP_PRESETS`, tool keys, policy evaluation |
| `sync.ts` | `state.json` cache and Postgres push/pull |
| `db.ts` | Database URL parsing and schema migrations (`clowder_*` tables) |
| `devices.ts` | Device heartbeat, job claims, shared key-value, memory-file sync |
| `memory.ts` | `MEMORY.md`, topics, history/undo, `memoryPrompt` |
| `learning.ts` | Lessons and playbooks, team sharing, `learningPrompt` |
| `mcpLocal.ts` | Local (stdio) MCP servers: approval, registry search, import scan |
| `composio.ts` | App connections and the Composio MCP endpoint |
| `browser.ts` | The agents' built-in Chromium view |
| `computer.ts` | Windows UI Automation bridge for computer use |
| `acp.ts` | External CLI agents over the Agent Client Protocol |
| `botapi.ts` | Local HTTP Bot API and webhooks |
| `voice.ts` | Speech-to-text (Whisper) |
| `account.ts` | Google sign-in through Supabase (PKCE, local callback, encrypted session) |
| `accountConfig.ts` | The Supabase project URL and publishable key (public) |
| `share.ts` | Packing, uploading, downloading and writing shared agents |

## `src/lib/` (shared by the interface and the host)

| File | Responsibility |
|---|---|
| `agents.ts` | System prompt, conversation turns, `@ask` / `@tell` / `@mention` parsing, demo replies |
| `llm.ts` | `streamChat` for Anthropic, OpenAI-compatible and demo; the tool loop (max 30 rounds) |
| `tools.ts` | Renderer tool set and the `ClientTool` types |
| `mcp.ts` | Streamable HTTP MCP client |
| `transport.ts` | Renderer `proxyFetch` over IPC (`net:*`) |
| `vault.ts` | Key placeholders (`vault:<id>`) and browser-preview key storage |
| `providers.ts` | Provider presets, model references, `protocolFor` |
| `pricing.ts` · `usage.ts` | Prices, cost per reply, spend windows |
| `devices.ts` | `shouldRunHere`, `claimJob` |
| `schedule.ts` | Schedule parsing and next run times |
| `tasks.ts` | Task briefs, `STATUS:` and review parsing |
| `recall.ts` | Past-work search and repeat finder |
| `workspaceData.ts` | SQL view of the workspace (Data tab, `query_workspace`) |
| `notify.ts` | Notification feed |
| `voice.ts` | Text-to-speech and dictation in the page |
| `agentSnapshot.ts` | Builds a shareable agent; secret scrubbing |
| `agentImport.ts` | Turns a received package into a new agent (untrusted input) |
| `cloudKit.ts` | Files for setting up a cloud desktop |
| `starterPacks.ts` | Onboarding packs |
| `updates.ts` | Update state |

## `src/state/` (app state and behaviour)

| File | Responsibility |
|---|---|
| `store.ts` | The app state, `persist`, `applyRemote`, `useApp` hook |
| `actions.ts` | Messaging, runs, hand-offs, the queue, approvals, routines, upkeep, agent create/update/delete |
| `tasks.ts` | Task, goal and plan lifecycle |
| `learning.ts` | `learnFromJob`, recall answers, repeats |
| `sharing.ts` | Shares received: polling, accept, decline |
| `cloud.ts` | Cloud desktop worker loop |
| `botApiBridge.ts` | Interface side of the Bot API and webhooks |
| `workspaceActions.ts` | Workspace changes made by the Chief of Staff |
| `onboarding.ts` | Applies the welcome flow's choices |
| `selectors.ts` | Inbox selectors (`useInbox`) |

## `src/components/` (the interface)

| Area | Components |
|---|---|
| Chat | `MessageList` (messages, tool chips, hand-off and approval cards), `Composer` (input, queue), `ChatHeader`, `ThreadTree`, `ThreadMenu`, `Markdown` |
| Sidebar and menus | `Sidebar`, `ContextMenu` (agent right-click), `ProfileMenu` |
| Side panel | `RightPanel` (Screen, Browser, Data, Files tabs), `InboxPanel` |
| Agents | `AgentEditor`, `AgentExtras` (memory, folder, backup models), `LearnedSection`, `CatAvatar` |
| Team | `TeamMap` (Team view) |
| Work | `TasksPage`, `TaskDialogs`, `AutomationsPanel`, `AutomationEditor`, `AutomationCalendar` |
| Models and tools | `ProvidersWindow`, `ModelPicker`, `AppsPanel`, `McpPlugins`, `SkillsPanel` |
| Settings | `SettingsPanel`, `TrustPanels` (database, permissions, audit), `SpendDashboard`, `CloudDesktop`, `VoiceAndApi` |
| Accounts | `SignIn` (`AccountGate`, sign-in screen), `ShareAgent` |
| First run and misc | `Welcome`, `MiscPanels` (Published apps, Help), `Sheet` (dialog shell), `WindowFrameBar` |

## IPC channel groups

**Registered in `electron/main.cjs`**

| Channels | For |
|---|---|
| `window:*` | Window frame controls |
| `vault:set/remove/list/status` | Keys, encrypted and bound to an origin |
| `net:start/abort` (+ `net:chunk/end/error`) | The renderer's network proxy |
| `dialog:pick-folder(-for)`, `folder:clear-for`, `fs:root/list/read`, `shell:open-path` | Working folders and files |
| `cloud:save-kit` | Cloud desktop setup files |
| `power:keep-awake` | Keep the computer awake for routines |
| `updates:*` | Auto-updates |

**Registered in `src/host/index.ts`**

| Channels | For |
|---|---|
| `host:run/attach/ack/cancel/approve/runs/complete/tool-sizes` (+ `host:event`) | Agent runs |
| `perm:list/set` | Permission rules |
| `audit:list/verify/path` | Audit log |
| `db:status/configure/disconnect/sync/confirm-deletes` | Postgres sync |
| `state:load/save/flush` (+ `state:remote`) | Local cache and sync |
| `device:*` | Devices and job claims |
| `account:*` (+ `account:changed`) | Sign-in |
| `share:*` | Sharing agents |
| `mcp:add/test/remove/registry/import-scan` | Local MCP servers |
| `apps:*` | Composio app connections |
| `browser:*` | Built-in browser |
| `memory:info/set/undo/open` | Memory files |
| `learning:view/add/remove/edit/share` | Lessons and playbooks |
| `voice:transcribe` | Speech-to-text |
| `botapi:*` (+ `botapi:ask/hook`, `botapi:answer`) | Bot API and webhooks |
| `notify:show` (+ `notify:open`) | System notifications |
| `data:query`/`data:answer`, `workspace:act`/`workspace:answer`, `recall:search`/`recall:answer` | Requests from the host that the interface answers |

## `supabase/`

| Path | Responsibility |
|---|---|
| `config.toml` | Local Supabase config (Google-only sign-in, redirect URLs) |
| `migrations/*.sql` | `profiles`, `agent_shares`, the `agent-snapshots` bucket, row-level security |
