# Features and where they live

Each user-facing feature, how you reach it in the app, and the files to open when
you need to change it.

| Feature | In the app | Main code |
|---|---|---|
| **Agents** (create, edit, pause, duplicate, hide, delete) | Sidebar, right-click an agent, Edit Profile | `components/AgentEditor.tsx`, `ContextMenu.tsx`, `state/actions.ts` (`createBot`, `updateBot`, `removeBot`) |
| **Profile history / undo** | Agent editor → history | `state/actions.ts` (`PROFILE_FIELDS`, `botHistory`), `components/AgentExtras.tsx` |
| **Chief of Staff** | Right-click → Make Chief of Staff | `state/actions.ts` (`setChief`), `lib/agents.ts` (prompt), `state/workspaceActions.ts` |
| **Threads and sub-threads** | Sidebar thread tree, branch a message | `components/ThreadTree.tsx`, `state/actions.ts` (`newThread`) |
| **Hand-offs, @mentions, @tell** | Type `@` in the composer; cards in chat | `lib/agents.ts` (parsing), `state/actions.ts` (`startAsks`, `reportToParent`, `deliverTell`) |
| **Message queue and steering** | Composer while an agent is busy | `components/Composer.tsx`, `state/actions.ts` (`enqueue`, `dispatchNext`, `stopThread`) |
| **Team view** | Profile menu → Team map, sidebar | `components/TeamMap.tsx` |
| **AI providers and models** | Model menu → Manage AI accounts | `components/ProvidersWindow.tsx`, `ModelPicker.tsx`, `lib/providers.ts`, `lib/llm.ts` |
| **ChatGPT plan (Sign in with ChatGPT)** | Manage AI accounts → ChatGPT plan | `host/chatgpt.ts` (sign-in, tokens), `lib/llm.ts` (`streamResponses`), `components/ProvidersWindow.tsx` (`ChatGPTConnect`, `ChatGPTAccount`), `state/actions.ts` (`runRoutine` consent check) |
| **Backup models** | Agent editor | `state/actions.ts` (`runAgent`), `components/AgentExtras.tsx` |
| **Thinking level** | Agent editor | `lib/llm.ts`, `types.ts` (`ThinkingLevel`) |
| **External CLI agents** (get Clowder's tools as the MCP server "clowder") | Agent editor → runs on | `host/acp.ts`, `host/mcpBridge.ts`, `host/protocol.ts` (`ACP_PRESETS`) |
| **Offline demo** | Default with no provider | `lib/agents.ts` (`demoReply`), `lib/llm.ts` (`streamDemo`) |
| **Web tools** | Automatic for agents | `host/tools.ts`, `lib/tools.ts` |
| **Files and working folders** | Files tab, agent editor → folder | `electron/main.cjs` (`fs:*`, `insideRoot`), `host/tools.ts`, `components/RightPanel.tsx` |
| **Built-in browser** | Browser tab | `host/browser.ts`, `components/RightPanel.tsx` |
| **Computer use** | Screen tab, workplace = This PC | `host/computer.ts` |
| **Data tab / workspace data** | Data tab (SQL) | `lib/workspaceData.ts` |
| **MCP servers** | Apps → MCP | `lib/mcp.ts` (remote), `host/mcpLocal.ts` (local), `components/McpPlugins.tsx` |
| **App connections** | Apps | `host/composio.ts`, `components/AppsPanel.tsx` |
| **Skill Burgers** | Profile menu → Skill Burgers | `components/SkillsPanel.tsx`, `lib/agents.ts` (prompt) |
| **Slash commands** | Agent editor; type `/` | `state/actions.ts` (`expandCommand`) |
| **Memory** | Agent editor → Memory | `host/memory.ts`, `components/AgentExtras.tsx` (`MemorySection`) |
| **Lessons, playbooks, repeats** | Agent editor → Learn from finished work | `host/learning.ts`, `state/learning.ts`, `lib/recall.ts`, `components/LearnedSection.tsx` |
| **Check before done** | Agent editor | `state/actions.ts` (`checkBeforeDone`) |
| **Automations** | Sidebar → Automations | `components/AutomationsPanel.tsx`, `AutomationEditor.tsx`, `lib/schedule.ts`, `state/actions.ts` (`startScheduler`, `runRoutine`) |
| **Tasks and goals** | Sidebar → Tasks | `components/TasksPage.tsx`, `TaskDialogs.tsx`, `state/tasks.ts`, `lib/tasks.ts` |
| **Inbox** | Sidebar → Inbox | `components/InboxPanel.tsx`, `state/selectors.ts` |
| **Approvals and permissions** | Approval cards; Settings → Permissions | `host/engine.ts` (`guard`), `host/permissions.ts`, `components/TrustPanels.tsx` |
| **Audit log** | Settings → Audit log | `host/audit.ts`, `components/TrustPanels.tsx` |
| **Spending and budgets** | Settings → Spending; agent budget | `lib/pricing.ts`, `lib/usage.ts`, `components/SpendDashboard.tsx` |
| **Vault** | Settings → Vault | `electron/main.cjs`, `lib/vault.ts` |
| **Voice** | Composer mic, call mode, read aloud | `lib/voice.ts`, `host/voice.ts`, `components/VoiceAndApi.tsx` |
| **Bot API and webhooks** | Settings → Features | `host/botapi.ts`, `state/botApiBridge.ts` |
| **Postgres sync** | Settings → Data | `host/sync.ts`, `host/db.ts`, `components/TrustPanels.tsx` |
| **Devices and cloud desktops** | Settings → Devices | `host/devices.ts`, `lib/devices.ts`, `state/cloud.ts`, `components/CloudDesktop.tsx`, `lib/cloudKit.ts` |
| **Google sign-in** | First launch; profile menu → Sign out | `host/account.ts`, `components/SignIn.tsx`, `src/main.tsx` |
| **Share an agent** | Right-click → Share agent; editor; Team view | `components/ShareAgent.tsx`, `lib/agentSnapshot.ts`, `host/share.ts` |
| **Shared with you** | Inbox | `state/sharing.ts`, `lib/agentImport.ts`, `host/share.ts`, `components/InboxPanel.tsx` |
| **Welcome / starter packs** | First run; Help → Set me up | `components/Welcome.tsx`, `lib/starterPacks.ts`, `state/onboarding.ts` |
| **Architect agent** (architecture and workflow design as a doc plus Mermaid diagrams, saved to `docs/architecture.md`) | Coding starter pack; Help → Set me up | `lib/starterPacks.ts` (`ARCHITECT`) |
| **Diagrams** (`mermaid` code blocks drawn in chat, Expand to view large; .md and .mmd files open in the Files tab) | Chat; Files tab → click a file | `components/Mermaid.tsx`, `components/Markdown.tsx`, `components/RightPanel.tsx` (`FileViewer`) |
| **Canvas** (Excalidraw window to rearrange diagrams by hand; saves as you go; agents edit it with `canvas_read` / `canvas_edit`) | Diagram → Edit on canvas; Files tab → click an `.excalidraw` file | `components/CanvasWindow.tsx`, `state/canvas.ts`, `host/canvas.ts`, `host/tools.ts`, `electron/main.cjs` (`fs:write-canvas`) |
| **Weekly design check** (Architect compares `docs/architecture.md` with the code; off by default) | Automations (Coding pack) | `lib/starterPacks.ts` (`code-design-check`) |
| **Published apps** | Profile menu → Published apps | `components/MiscPanels.tsx` |
| **Updates** | Update window; Settings → Updates | `electron/main.cjs` (updater), `lib/updates.ts` |
| **Appearance** | Settings → Appearance | `App.tsx` (theme), `styles.css` (tokens) |
| **Import and export** | Settings → Import & export | `components/SettingsPanel.tsx` |
