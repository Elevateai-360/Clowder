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
| **Service keys** | Settings → Vault → Service keys; agents use them with `call_api` (each call asks first) | `host/serviceKeys.ts`, `components/ServiceKeys.tsx` |
| **Voice** | Composer mic, call mode, read aloud | `lib/voice.ts`, `host/voice.ts`, `components/VoiceAndApi.tsx` |
| **Bot API and webhooks** | Settings → Features | `host/botapi.ts`, `state/botApiBridge.ts` |
| **Postgres sync** | Settings → Data | `host/sync.ts`, `host/db.ts`, `components/TrustPanels.tsx` |
| **Devices and cloud desktops** | Settings → Devices | `host/devices.ts`, `lib/devices.ts`, `state/cloud.ts`, `components/CloudDesktop.tsx`, `lib/cloudKit.ts` |
| **Google sign-in** | First launch; profile menu → Sign out | `host/account.ts`, `components/SignIn.tsx`, `src/main.tsx` |
| **Share an agent** | Right-click → Share agent; editor; Team view | `components/ShareAgent.tsx`, `lib/agentSnapshot.ts`, `host/share.ts` |
| **Shared with you** | Inbox | `state/sharing.ts`, `lib/agentImport.ts`, `host/share.ts`, `components/InboxPanel.tsx` |
| **Crew plan** (paid: $15 a month for 2, $7 per extra crewmate; crewmates share without limits, everyone else gets 3 free shares a month; seats set by hand until payments exist) | Settings → Plan & billing; crew invites in the Inbox; limits in the Share window | `lib/crew.ts`, `host/crew.ts`, `state/crew.ts`, `components/SettingsPanel.tsx` (`CrewSection`), `supabase/migrations/20261212090000_crew_plan.sql` |
| **Crew library** (paid crews: publish an agent once, crewmates add a copy any time; new versions show "Update available"; Update refreshes the setup and adds new lessons, keeping the crewmate's threads, memory, files, automations, name, model and own skills/commands) | Share window → Crew library; sidebar Tools or profile menu → Crew library | `host/library.ts`, `lib/library.ts`, `lib/agentImport.ts` (`planUpdate`), `state/library.ts`, `state/installAgent.ts`, `components/CrewLibrary.tsx`, `components/ShareAgent.tsx`, `supabase/migrations/20261212120000_crew_library.sql` |
| **Crew agents** (paid crews: share an agent with the crew and its setup, skills, commands, tools, lessons and playbooks stay in sync for everyone; memory, chats, model, files and personal settings stay on each computer; edits merge per field and per item, a stale edit loses to a newer one with "<name> changed this meanwhile"; a lapsed crew pauses sync; Remove just for me / Stop sharing) | Agent editor → Share with crew; sidebar Crew badge; deleting a crew agent | `host/crewAgents.ts`, `host/learning.ts`, `lib/crewSetup.ts`, `lib/agentForm.ts`, `state/crewAgentsCore.ts`, `state/crewAgents.ts`, `components/CrewAgentBits.tsx`, `supabase/migrations/20261212150000_crew_agents.sql` |
| **Crew rules** (paid crews: the captain decides who can share agents with the crew, who can change a crew agent, who can publish to the crew library, and whether crewmates may share agents outside the crew; crewmates see them read-only; enforced by the server, the app greys out what isn't allowed; the captain is never limited, lessons never are) | Settings → Plan & billing → Crew rules | `lib/crew.ts`, `state/crew.ts`, `state/crewAgentsCore.ts`, `components/SettingsPanel.tsx`, `components/CrewAgentBits.tsx`, `supabase/migrations/20261212180000_crew_rules.sql` |
| **Crew activity** (paid crews: the captain sees who joined, shared agents and with whom, changed crew agents, published to the library or changed rules and seats; recorded by the server, can't be edited or deleted, kept 400 days; crewmates are told; nothing from anyone's computer is included) | Settings → Plan & billing → Crew activity | `lib/crewActivity.ts`, `components/CrewActivity.tsx`, `host/crew.ts`, `supabase/migrations/20261212200000_crew_audit.sql` |
| **Clowder credits** (paid crews: a shared balance pays for AI with no API key; each crewmate gets their own OpenRouter key capped at their share of what's left, so nobody can overspend; prices include a 25% margin; credits come with the Crew plan ($10 a month) and are bought in Settings → Plan & billing; the captain sees each crewmate's spend this month) | AI providers → Add provider → Clowder credits; Settings → Plan & billing → Credits | `host/credits.ts`, `host/transport.ts`, `lib/crew.ts` (`CreditsStatus`), `lib/pricing.ts`, `components/ProvidersWindow.tsx`, `components/SettingsPanel.tsx` (`CrewCreditsGroup`), `supabase/functions/credits/`, `supabase/migrations/20261213090000_hosted_credits.sql` |
| **Payments** (the Crew plan is bought with Paddle: $29 for 2 seats plus $7 per extra seat, and $10 or $25 credit packs; the website's /pay/ page opens the checkout, and a webhook sets seats and adds credits; personal credits for solo users; built on branch `payments`, not live until the Paddle setup is done) | Settings → Plan & billing; Add credits | `host/billing.ts`, `host/credits.ts`, `components/SettingsPanel.tsx`, `components/PaymentWaiting.tsx`, `supabase/functions/billing/`, `supabase/functions/paddle-webhook/`, `supabase/functions/_shared/`, `supabase/migrations/20261213120000_payments.sql`; website: `/pay/`, `/pricing/`, `/terms/`, `/refunds/`, `/privacy/` |
| **Welcome / starter packs** | First run; Help → Set me up | `components/Welcome.tsx`, `lib/starterPacks.ts`, `state/onboarding.ts` |
| **Architect agent** (architecture and workflow design as a doc plus Mermaid diagrams, saved to `docs/architecture.md`) | Coding starter pack; Help → Set me up | `lib/starterPacks.ts` (`ARCHITECT`) |
| **Diagrams** (`mermaid` code blocks drawn in chat, Expand to view large; .md and .mmd files open in the Files tab) | Chat; Files tab → click a file | `components/Mermaid.tsx`, `components/Markdown.tsx`, `components/RightPanel.tsx` (`FileViewer`) |
| **Canvas** (Excalidraw window to rearrange diagrams by hand; saves as you go; agents edit it with `canvas_read` / `canvas_edit`) | Diagram → Edit on canvas; Files tab → click an `.excalidraw` file | `components/CanvasWindow.tsx`, `state/canvas.ts`, `host/canvas.ts`, `host/tools.ts`, `electron/main.cjs` (`fs:write-canvas`) |
| **Weekly design check** (Architect compares `docs/architecture.md` with the code; off by default) | Automations (Coding pack) | `lib/starterPacks.ts` (`code-design-check`) |
| **Published apps** | Profile menu → Published apps | `components/MiscPanels.tsx` |
| **Updates** | Update window; Settings → Updates | `electron/main.cjs` (updater), `lib/updates.ts` |
| **Appearance** | Settings → Appearance | `App.tsx` (theme), `styles.css` (tokens) |
| **Import and export** | Settings → Import & export | `components/SettingsPanel.tsx` |
