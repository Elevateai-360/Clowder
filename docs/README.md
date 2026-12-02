# Clowder developer docs

Start here if you're new to the codebase. These pages explain how Clowder is put
together, how the main features flow through the code, and where to make changes.

| Read | When you want to know |
|---|---|
| [Architecture](architecture.md) | The three processes, how a chat turn runs, where keys live, how state is saved and synced |
| [Flows](flows.md) | Step by step: hand-offs, approvals, automations, tasks, memory and learning, sign-in, sharing |
| [Code map](code-map.md) | What every folder and important file is for, and the IPC channel groups |
| [Features](features.md) | Each user-facing feature and the files that implement it |
| [Contributing](contributing.md) | Day-to-day workflow, conventions and gotchas |

Setup and release instructions are in the [main README](../README.md).

## The big picture

```mermaid
flowchart LR
    U(["You"]) --> R

    subgraph APP["Clowder desktop app"]
        direction LR
        R["Interface (renderer)<br/>React + Tailwind<br/>src/components, src/state"]
        P["Preload bridge<br/>electron/preload.cjs<br/>window.desktop"]
        M["Electron main<br/>electron/main.cjs<br/>windows, vault, files, updates"]
        H["Agent host (main process)<br/>src/host → electron/host.cjs<br/>runs, tools, permissions, audit,<br/>memory, sync, sign-in, sharing"]
        R <-->|IPC| P
        P <-->|IPC| M
        P <-->|IPC| H
        M --- H
    end

    H -->|"model calls (keys added here)"| AI[("AI providers")]
    H -->|"MCP / Composio"| T[("Tools and apps")]
    H <-->|"optional sync"| PG[("Your Postgres")]
    H <-->|"sign-in, shares"| SB[("Supabase")]
    H --- FS[("Disk: userData")]
```

The interface never talks to the network itself. Everything that needs a key, a
file or the internet goes through the main process.

## Words you'll see in the code

| Term | Meaning |
|---|---|
| **Bot / agent** | One AI teammate (`Bot` in `src/types.ts`). The code says *bot*, the app says *agent*. |
| **Chief of Staff** | The agent with `chief: true`; it routes work to the others. |
| **Thread** | A conversation with one agent. Sub-threads have a `parentId`. |
| **Hand-off** | One agent asking another (`@ask`). Shows as a hand-off card. |
| **Run** | One agent turn executed by the host, identified by `runId`. |
| **Host** | The main-process agent runtime in `src/host`, bundled to `electron/host.cjs`. |
| **Routine / automation** | A scheduled or webhook-triggered prompt for an agent. |
| **Skill (Skill Burger)** | Reusable instructions added to an agent's system prompt. |
| **Workplace** | Where an agent's computer work happens (`auto`, `pc`, `browser`, `off`…). |
| **Vault** | Encrypted key store in the main process; requests carry `vault:<id>` placeholders. |
| **Cloud desktop / worker** | The same app running headless on a server (`CLOWDER_WORKER=1`). |
| **Share** | A copy of an agent sent to another user's Google account. |
