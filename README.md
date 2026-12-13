# Clowder

**A team of AI agents that works together on your desktop.**

Clowder is a desktop app (Windows, macOS, Linux) where you build a small team of AI
agents, each with its own role, model, skills, tools and memory, and let them
collaborate. A **Chief of Staff** routes your requests to the right teammate, agents
ask each other for help through hand-offs, and everything they learn is kept for
next time.

It is **local-first**: your agents, conversations, memory and API keys live on your
computer. The only things that leave it are what you choose to send: requests to the
AI providers you connect, and agents you explicitly share with a teammate.

---

**New to the code?** Start with the [developer docs](docs/README.md): architecture,
flow diagrams, a code map and where each feature lives.

## Contents

- [Features](#features)
- [Install](#install)
- [First run](#first-run)
- [Development setup](#development-setup)
- [Accounts and sharing backend (Supabase)](#accounts-and-sharing-backend-supabase)
- [Building and releasing](#building-and-releasing)
- [Project structure](#project-structure)
- [How it works](#how-it-works)
- [Where your data lives](#where-your-data-lives)
- [Troubleshooting](#troubleshooting)

---

## Features

### A team of agents
- **Agents with roles.** Each agent has a name, look, role, standing instructions,
  model, thinking level and its own set of skills and tools. Create, duplicate,
  pause, hide, pin or delete them from the sidebar; every profile change is kept
  so it can be undone.
- **Chief of Staff.** One agent coordinates the rest: ask it anything and it hands
  the work to whoever owns it. Any agent can be made Chief of Staff.
- **Hand-offs.** Agents can ask a teammate a question (`@ask(Name): …`). The
  teammate answers in its own thread and the answer lands back on a hand-off card
  in the asker's conversation. Type `@` in the composer to pull a teammate in
  yourself. Only top-level turns may delegate, so agents can't loop.
- **Shared context.** Every agent sees a digest of what its teammates are working
  on, so the team stays in sync without you repeating yourself.
- **Threads and sub-threads.** Each agent keeps a thread tree. Branch any message
  into a sub-thread that inherits the conversation so far; open threads show as
  tabs.
- **Team view.** A live map of the team: who asked whom and how often, who is
  working right now, a feed of every hand-off with its question and answer, and a
  panel per agent showing its model, spend, workload, skills, tools, memory,
  lessons and recent work.

### Models and engines
- **AI providers:** Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Mistral,
  DeepSeek, xAI, Together, Ollama, LM Studio, or any OpenAI-compatible endpoint.
  Connecting tests the key by listing the provider's models.
- **Backup models.** If an agent's model is at its limit or down, it falls back to
  the next one you listed.
- **External coding agents.** An agent can be answered by a CLI agent instead of a
  model: Claude Code, Codex, Gemini CLI, OpenCode or Hermes, over the Agent Client
  Protocol.
- **Offline demo.** With no provider connected, agents run on a built-in demo so
  you can explore the app first.

### Tools
- **Web:** search and read pages (Claude models use Anthropic's server-side web
  tools; other providers get a page fetcher).
- **Files:** list, read and write inside a working folder you pick, globally or
  per agent. Writes ask first unless you turn that off.
- **Built-in browser** with its own or a shared session, and **computer use** on
  this PC or a cloud desktop.
- **Workspace data:** agents can query your threads, tasks and more; the Data tab
  runs SQL over the same data.
- **MCP servers** (remote over Streamable HTTP, or local commands you approve), and
  **app connections** (email, calendar and more) through Composio.
- **Connect apps from chat.** Ask an agent to connect Gmail, Google Calendar,
  GitHub or another supported app. It offers a sign-in card; click to authorize
  in your browser, then **Continue in chat**. The one-time Composio setup can
  also be completed inside the card.
  If no browser page appears, use **Open sign-in page** or **Copy sign-in link**.
- **Task status automations.** Choose **When a task changes status** in the
  automation editor, pick a destination status, and give an agent instructions.
  New matching transitions include the task details in a normal run log. Keep
  Clowder open; existing statuses and events missed while closed aren't replayed.
- Tool groups can be switched off per agent.

### Skills, commands and learning
- **Skill Burgers:** reusable know-how you give to any agent; it becomes part of how
  that agent works.
- **Teach a workflow:** turn a written walkthrough or completed conversation into
  a draft skill, review it, run a real test, and approve the result before saving.
  Schedule the tested instructions and request, or keep the skill on its own.
- **Slash commands:** per-agent `/name` shortcuts with an `{input}` placeholder.
- **Memory:** each agent keeps notes between conversations as plain Markdown files,
  with topic files and a nightly upkeep pass that files new facts and tidies them.
  Every change is versioned and can be undone.
- **Learning:** after finished tasks, routines, checks and your corrections, agents
  write short lessons and reusable playbooks, and can share them with the team.
  Requests you make again and again are spotted and can become an automation, a
  slash command or a playbook.
- **Check before done:** optionally, a second model checks each answer against the
  request before it counts.

### Getting work done
- **Automations:** give an agent a prompt and a schedule (once, hourly, daily,
  weekdays, weekly or every N minutes) or a webhook trigger. Missed runs catch up at
  the next launch.
- **Tasks and goals:** owned pieces of work with status, blockers, reviewers and
  optional approval by you.
- **Inbox:** what needs your OK, questions agents asked, new replies and hand-off
  answers, finished work, and agents shared with you.
- **Published apps:** pages and tools your agents publish.
- **Voice:** dictate messages, call mode, and replies read aloud with the system's
  own voices.

### Accounts and sharing
- **Sign in with Google.** One Clowder ID per person. Clowder only learns your name
  and email; sign-in runs in the main process and the session token never reaches
  the interface. After the first sign-in it keeps working offline.
- **Share an agent** with a teammate's Google email, from the agent's menu, its
  profile or the Team view. Pick what goes with it: past threads, memory, lessons
  and playbooks, automations and the files it wrote.
- **Secrets never travel.** API keys, app logins, MCP tokens, budget and spending
  are never included, and anything in the content that looks like a key, token or
  password is removed before upload.
- **Shared with you.** Shares appear in the Inbox. **Add to my team** gives you your
  own copy under new IDs, fitted to your setup (your models, your folders); its
  automations start switched off and nothing you change goes back to the sender.
- **Take back** a share any time before it is accepted.

### Devices and sync
- **Cloud desktops:** run the same app headless on Fly.io, Railway or your own
  server so routines and tasks keep going while your computer sleeps.
- **Postgres sync:** keep a workspace in step across your computers through your
  own Postgres database.
- **Bot API and webhooks:** programs on this computer can message agents with a key
  and start webhook automations (off until you turn it on).

### Control and safety
- **Permissions:** decide per action whether agents may act, must ask, or are
  denied; approvals show up in the Inbox.
- **Vault:** API keys are encrypted with the operating system's keychain and bound
  to the address they were entered for.
- **Audit log:** a hash-chained record of what agents did, so later edits or
  deletions are detectable.
- **Spending:** each reply shows its cost; set monthly limits per provider and
  budgets per agent (warns at 80%, stops at 100%).
- **Updates:** installed copies update themselves with release notes and a
  one-click restart.
- **Appearance:** dark, light or system theme, and an accent colour.

---

## Install

Download the latest version from the GitHub **Releases** page:

| Platform | File |
|---|---|
| Windows | `Clowder-Setup-<version>.exe` (installer) or `Clowder-<version>-x64.exe` (portable) |
| macOS | `Clowder-<version>-arm64.dmg` (Apple silicon) or `Clowder-<version>-x64.dmg` (Intel) |
| Linux | `Clowder-<version>-x86_64.AppImage` or `Clowder-<version>-amd64.deb` |

Installed copies check for updates at launch and every few hours.

> macOS builds are not signed yet. Right-click the app and choose **Open** the
> first time.

## First run

1. **Sign in with Google.** Your browser opens; pick your account and come back. If
   no browser opens, use **Copy the sign-in link** and paste it into one.
2. **Pick what you want help with** (job search, studying, running a business,
   research and writing, coding, everyday life). Clowder suggests a starter team,
   and you see exactly what will be created before anything is.
3. **Connect an AI account** (about two minutes). Until then the team runs on the
   offline demo.
4. **Finish your first task.** Choose a starter request or write your own, add the
   details the agent needs, and press **Start task**. The guide saves your request
   while you connect an AI account, follows progress in its own conversation, and
   shows the result for review. Choose **This helped** when you're happy, or
   continue in chat. You can dismiss the guide and talk to any agent directly.

---

## Development setup

### Requirements
- **Node.js 22** or newer, and npm
- **Git**
- Windows, macOS or Linux
- Optional: the **GitHub CLI** (`gh`) for releases, and the **Supabase CLI** for the
  accounts backend

### Install and run

```bash
git clone https://github.com/Elevateai-360/Clowder.git
cd Clowder
npm install

npm run desktop    # builds the main-process host, starts Vite, opens the Electron app
npm run dev        # the interface alone in a browser: http://127.0.0.1:5211
```

The browser preview (`npm run dev`) is handy for interface work, but everything
that needs the main process (encrypted keys, files, sign-in, sharing, the agent
host) only works in the desktop app. Both dev servers bind to `127.0.0.1` only.

### Useful scripts

| Script | What it does |
|---|---|
| `npm run desktop` | Build the host bundle, start Vite and open the Electron window |
| `npm run dev` | Vite dev server for the interface (port 5211) |
| `npm run typecheck` | TypeScript check, no output files |
| `npm run build` | Typecheck, build the interface into `dist/`, bundle the host |
| `npm run build:host` | Bundle `src/host` into `electron/host.cjs` only |
| `npm run preview` | Serve the built interface (port 5212) |
| `npm run package:win` | Build a Windows zip (no publishing) |
| `npm run package:win:installer` / `package:win:portable` | Windows installer or portable exe |
| `npm run release:dry` | Build release files without publishing |
| `npm run release` | Build and publish a release (see below) |

> Typecheck with `--noEmit` (as `npm run typecheck` does). Stray `.js` files next
> to `.ts` sources would shadow them in Vite.

### Environment variables (optional)

| Variable | Purpose |
|---|---|
| `TOMBOT_USER_DATA` | Use a different data folder, e.g. a throwaway test profile |
| `CLOWDER_SUPABASE_URL`, `CLOWDER_SUPABASE_KEY` | Point sign-in and sharing at another Supabase project |
| `TOMBOT_UPDATE_URL` | Test updates from a local feed (a folder with `latest.yml`, the installer and its `.blockmap`) |
| `ELECTRON_START_URL` | Load the interface from another dev server address |

---

## Accounts and sharing backend (Supabase)

Sign-in and agent sharing use a Supabase project. Everything else in Clowder works
without it.

### 1. Create the project
Create a project at [supabase.com](https://supabase.com) and note its **Project URL**
and **publishable key** (Project Settings → API).

### 2. Google sign-in
1. In **Google Cloud Console** → APIs & Services → Credentials, create an OAuth
   client of type **Web application** with this authorized redirect URI:
   ```
   https://<your-project-ref>.supabase.co/auth/v1/callback
   ```
   On the OAuth consent screen, set the app name and, while the app is in testing,
   add your testers' Google accounts as test users.
2. In Supabase → **Authentication → Sign In / Providers**: enable **Google** and
   paste the client ID and secret. Turn **Email** off; Clowder signs in with Google
   only.
3. In Supabase → **Authentication → URL Configuration → Redirect URLs**, add:
   ```
   http://127.0.0.1:53682/auth/callback
   ```
   The desktop app catches the end of sign-in on this local port.

Keep the Google client secret in the Supabase dashboard only; never commit it.

### 3. Database and storage
Apply the migration in `supabase/migrations/`. Either paste it into the Supabase
**SQL Editor** and run it, or use the CLI:

```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

It creates:
- `profiles`: one row per Google account
- `agent_shares`: shares between users, matched by the recipient's confirmed email
- `agent-snapshots`: a private storage bucket for the shared packages

Row-level security lets senders see only their own shares and recipients only
shares addressed to their confirmed email; anonymous visitors get nothing. A
trigger limits status changes: the sender can take back a pending share, and the
recipient can accept or decline it.

### 4. Point the app at it
Put the URL and publishable key in `src/host/accountConfig.ts`. Both are public by
design: the key only allows what row-level security permits.

When both are empty, the app skips sign-in (useful for development), and
`npm run release` refuses to publish.

---

## Building and releasing

1. Bump `"version"` in `package.json`.
2. Write `release-notes/<version>.md`; it is shown as "What's new" in the update
   window.
3. Run `npm run release` (needs `gh auth login` or `GH_TOKEN`).

The release script builds the Windows installer and portable exe, uploads them to
GitHub Releases (re-uploading anything that didn't make it), publishes the release,
then runs the macOS and Linux builds in CI and attaches them. Output goes to
`%LOCALAPPDATA%\tombot-release\<version>`, outside the project, so file watchers
can't lock fresh build files. `npm run release:mac` and `npm run release:linux`
retry a single platform.

macOS signing switches on automatically once the signing secrets are configured in
CI.

---

## Project structure

```
electron/
  main.cjs          Electron main process: windows, vault, files, updates, IPC
  preload.cjs       The bridge the interface uses (window.desktop)
  host.cjs          Generated from src/host (do not edit)
src/
  App.tsx, main.tsx Interface entry and the sign-in gate
  components/       Interface: sidebar, chat, Inbox, Team view, settings, sheets
  state/            App state (store.ts), actions, selectors, sharing, learning
  lib/              Shared logic: agents, providers, model calls, tools, MCP,
                    scheduling, pricing, agent packaging (agentSnapshot, agentImport)
  host/             Main-process host: agent runs, tools, permissions, audit log,
                    memory, learning, database sync, account (sign-in), sharing
  types.ts          Core types (Bot, Thread, Message, Automation, Task…)
supabase/           Accounts and sharing backend: config and migrations
scripts/            Build, release and QA scripts
release-notes/      One Markdown file per version
build/              App icons
```

---

## How it works

- **The interface can't reach the network.** The packaged app runs with a strict
  Content-Security-Policy; every request goes through the main process, which owns
  the keys. Requests carry a `vault:<id>` placeholder that the main process swaps
  for the real key, and only for the address the key was saved for.
- **The agent host runs in the main process.** It runs agent turns and tool loops,
  enforces permissions, writes the audit log, and keeps memory and learning on
  disk.
- **Sign-in** uses Supabase Auth with PKCE in the system browser. The session is
  encrypted with the OS keychain and written atomically.
- **Sharing** packs an agent into a gzipped JSON snapshot, scrubs secrets, records
  the share and uploads the package. On the receiving side the package is treated
  as untrusted: every object is rebuilt from known fields, all IDs are new, pending
  approvals and live hand-offs become plain text, external agents use this app's
  own command line, files can't leave the agent's folder, and oversized or
  malformed packages are refused.

---

## Where your data lives

In the app's data folder (`%APPDATA%\Clowder` on Windows,
`~/Library/Application Support/Clowder` on macOS, `~/.config/Clowder` on Linux):

| Path | Contents |
|---|---|
| `state.json` | Agents, chats and settings, saved atomically |
| `vault.json` | API keys, encrypted with the OS keychain |
| `account.json` | Your Clowder sign-in, encrypted |
| `memory/<agent>/` | Each agent's `MEMORY.md`, topic notes, lessons and playbooks |
| `workspace.json` | Working folders (shared and per agent) |
| `database.json` | Your Postgres sync address, encrypted (if you use sync) |
| `startup.log` | The app log |

App state (agents, threads, settings) is kept alongside these. Settings →
Import & export can back it up and restore it.

---

## Troubleshooting

- **"Clowder cannot save chats" at startup.** The app checks its data folder
  before opening a chat session. On Windows, a development Electron executable
  in a folder marked Low integrity cannot write to a normal user profile, even
  when the folder permissions grant access. Open the installed Clowder shortcut;
  keep your existing data folder and avoid weakening its permissions. Run
  `node scripts/profile-storage.check.cjs` to check the startup guard.
- **Sign-in waits forever.** If no browser opened, click **Copy the sign-in link**
  and paste it into your browser. If the browser ends up on another page, check
  that `http://127.0.0.1:53682/auth/callback` is in Supabase's Redirect URLs.
- **"Port 53682 is busy".** Another program is using the sign-in port; close it and
  try again.
- **Agents answer with a demo message.** No AI account is connected yet: open the
  model menu → **Manage AI accounts**.
- **A shared agent doesn't appear.** Shares go to the exact Google email they were
  sent to. Make sure you're signed in with that account, then click away from the
  Clowder window and back to check again.
- **Something else.** Check `startup.log` in the data folder.

## License

Clowder is open source under the [MIT License](LICENSE).
