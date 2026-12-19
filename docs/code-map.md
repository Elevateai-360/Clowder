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
| `voice-worker.cjs` | **Generated** from `src/host/voice/worker.ts` (same build step, gitignored). Runs in a utility process; loads `sherpa-onnx-node` (external, unpacked from the asar) |
| `voice-capture.html` · `voice-capture.js` · `voice-worklet.js` | Hidden "Hey Chief" mic window: captures 16 kHz mono, cuts 100 ms frames and sends them to the main process over a MessagePort |
| `voice-capture-preload.cjs` | Preload for the capture window (hands over the audio port) |

## `src/host/` (main-process agent runtime)

| File | Responsibility |
|---|---|
| `index.ts` | `registerHost`: wires every host IPC channel and its dependencies |
| `engine.ts` | Run lifecycle and journal (`runs.json`), `guard()` permission wrapper, approvals, side completions |
| `tools.ts` | Builds the host tool set: web, files, browser, data, computer, workspace, memory/learning, MCP |
| `transport.ts` | Main-process `proxyFetch` with vault-key substitution (`vault:credits` goes through `credits.ts`) |
| `serviceKeys.ts` | Service keys: metadata in `service-keys.json`, values in the vault (`svc-<id>`, bound to one origin); the `call_api` tool adds the key header as a `vault:` placeholder and hides any echoed key |
| `credits.ts` | Clowder credits: fetches this user's OpenRouter key from the `credits` function, keeps it in memory only, retries once after a refusal, `status` for the Credits card |
| `billing.ts` | Payments: asks the `billing` function for a checkout link, a seat change, the Manage billing (Paddle portal) link and recovery of missed payments; opens the website's /pay/ page |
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
| `computer.ts` | Windows UI Automation bridge for computer use; refuses a click or typing into a control renamed or removed since the read |
| `blockedCommands.ts` | Commands never run whatever the permissions (wipe, shut down, boot settings, downloaded code); checked for `cloud_bash` and coding agents |
| `takeover.ts` | Take over and resume for This PC: input watcher (raw-input key watch that tells real keys from the agent's and notices Esc twice, plus the GetLastInputInfo poll; no hooks, never reads which key), the wait before each screen action, `takeover.json` settings |
| `screenLease.ts` | One agent on This PC at a time: the queue (Chief's voice first, 60 s idle hand-over) and the guard step that shows the wait in the thread |
| `escStop.ts` | Esc pressed twice: stop every run using This PC and tell the page |
| `takeoverOverlay.ts` | The always-on-top, never-focused banner shown while an agent waits (Resume now / Stay paused / Stop) |
| `acp.ts` | External CLI agents over the Agent Client Protocol |
| `botapi.ts` | Local HTTP Bot API and webhooks |
| `voice.ts` | Speech-to-text (Whisper) |
| `voiceListen.ts` | "Hey Chief" listening: settings, model download, mute, capture window and voice-worker utility process; bundled models from `resources/voice-models` |
| `voice/models.ts` | Pinned Parakeet download with checksums, progress and cancel |
| `voice/pipeline.ts` | Pure "Hey Chief" request pipeline (wake, silence, speech-to-text) over pluggable engines |
| `voice/sherpaEngines.ts` | Real engines on sherpa-onnx-node: keyword spotter, Silero VAD, Parakeet |
| `voice/worker.ts` | Utility-process entry for the voice engine (source of `electron/voice-worker.cjs`) |
| `account.ts` | Google sign-in through Supabase (PKCE, local callback, encrypted session) |
| `accountConfig.ts` | The Supabase project URL and publishable key (public) |
| `share.ts` | Packing, uploading, downloading and writing shared agents; retries failed-upload cleanups |
| `crew.ts` | Crew plan calls: `my_plan`, create, invite, respond, remove, leave, delete, `setRules` (crew rules), `activity` (crew activity log) |
| `library.ts` | Crew library: list, publish (begin → upload → finish), open, add, merge lessons, remove |
| `crewAgents.ts` | Crew agents: create, edit, stop, and `poll` (sends and pulls lessons and playbooks, returns changed agents; ok / paused / none / signedOut) |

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
| `voiceListen.ts` | "Hey Chief" types shared by the host and the page (settings, status, heard requests) |
| `voiceConversation.ts` | Pure "Hey Chief" conversation rules: repeat-back, yes/no answers, stop, follow-ups, spoken approvals, the voice prompt section |
| `voiceRisk.ts` | "Hey Chief" action sorting (send, delete, pay, post, share, settings, command, click) and which ask in Relaxed / Strict (`asksInMode`) |
| `agentSnapshot.ts` | Builds a shareable agent; secret scrubbing |
| `agentImport.ts` | Turns a received package into a new agent (untrusted input) |
| `crew.ts` | Crew plan types, `FREE_SHARES`, prices (`crewPrice`), crew rules (`CrewRules`, `effectiveRules`, `can*` checks, `CREW_RULE_LABELS`), `CrewEvent` |
| `library.ts` | Crew library card status (`libraryStatus`, `updatesAvailable`) |
| `crewActivity.ts` | Crew activity: one sentence per event (`describeEvent`) |
| `crewSetup.ts` | Crew agents: a bot as shared paths (`toPaths`, `diffPaths`) and applying a crewmate's changes (`applyRow`) |
| `agentForm.ts` | The agent editor saves only the fields that were changed in it (`changedFields`) |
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
| `sharing.ts` | Shares received: polling, accept, decline; follows account changes |
| `crew.ts` | The signed-in user's plan and crew (`useCrewPlan`) and crew actions, including `setCrewRules` |
| `library.ts` | The crew library (`useLibrary`), publish, add, update, remove |
| `crewAgentsCore.ts` | Crew agents sync: polling, sending edits, pause and break, relink and dedupe (state injected, testable) |
| `crewAgents.ts` | Wires crew agents sync to the app: share, stop sharing, remove just for me |
| `installAgent.ts` | Adds a planned agent (shared with you or from the crew library): folder, files, welcome thread |
| `cloud.ts` | Cloud desktop worker loop |
| `botApiBridge.ts` | Interface side of the Bot API and webhooks |
| `voiceBridge.ts` | "Hey Chief" in the page: sends what was said to the Chief's voice thread, reads replies and approval cards aloud, opens the follow-up window |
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
| Settings | `SettingsPanel`, `TrustPanels` (database, permissions, audit), `SpendDashboard`, `CloudDesktop`, `VoiceAndApi`, `VoiceSection` (Listen for "Hey Chief" card), `ListeningDot` (listening indicator and mute menu), `CrewActivity` (crew activity log), `PaymentWaiting` (waits for a payment to land) |
| Accounts | `SignIn` (`AccountGate`, sign-in screen), `ShareAgent`, `CrewLibrary` |
| First run and misc | `Welcome`, `MiscPanels` (Published apps, Help), `Sheet` (dialog shell), `WindowFrameBar` |

## IPC channel groups

**Registered in `electron/main.cjs`**

| Channels | For |
|---|---|
| `window:*` | Window frame controls |
| `vault:set/remove/list/status` | Keys, encrypted and bound to an origin |
| `serviceKeys:list/add/remove` | Service keys for `call_api`; names and addresses only, the value is write-only |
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
| `crew:*` | Crew plan |
| `library:*` | Crew library |
| `crewAgents:*` | Crew agents |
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
| `migrations/*.sql` | `profiles`, `agent_shares`, the `agent-snapshots` bucket, row-level security; Crew plan (`crews`, `crew_members`, `crew_invites`, `share_sends`, the free-share limit); Crew library (`crew_library`, the `crew-library` bucket); Crew agents (`crew_agents`, `crew_agent_learned`, `crew_changes`); crew rules (`crews.rules`, `set_crew_rules`); crew activity (`crew_events`, filled by triggers, read with `crew_activity`); Clowder credits (`crew_credit_grants`, `private.crew_credit_keys`, service-only `credits_*` functions, `private.add_crew_credits`); Payments (Paddle customers, subscriptions, transactions and events, personal credits) in `20261213120000_payments.sql` |
| `functions/credits/` | Edge Function: hands each crewmate an OpenRouter key capped at their share of the crew's credits and reports balances. `logic.ts` holds the rules (tested by `logic.check.ts`), `index.ts` wires it to OpenRouter and the database. Secrets: `OPENROUTER_PROVISIONING_KEY`, optional `CREDITS_MARKUP` |
| `functions/billing/` | Edge Function, actions `checkout`, `seats`, `portal` (the Paddle customer portal, where the plan is canceled) and `status` (recovers payments the webhook missed), using Paddle. Secrets: `PADDLE_ENV`, `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_PRICE_PLAN`, `PADDLE_PRICE_SEAT`, `PADDLE_PRICE_PACK_10`, `PADDLE_PRICE_PACK_25` |
| `functions/paddle-webhook/` | Edge Function: checks Paddle's signature (`PADDLE_WEBHOOK_SECRET`), then sets seats, adds credits and handles refunds from transaction, subscription and adjustment events |
| `functions/_shared/` | Code shared by the functions: `paddle.ts` (Paddle API), `openrouter.ts`, `supabase.ts`, `apply.ts` (event rules) and `apply_db.ts` (writes them to the database) |
| `tests/*.sql` | pgTAP tests (`supabase test db`) |
