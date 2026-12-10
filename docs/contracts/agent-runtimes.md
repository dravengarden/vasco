---
description: Vendor-neutral runtime support, portability boundaries, and layered safety enforcement.
---

# Agent runtimes (Vendor-neutral support)

Vasco is built to work across **any** AI coding agent or human terminal
workflow—never locking your repositories into a single vendor's plugin system
or host assumptions.

## Layered compatibility

| Agent / Runtime | Discovery & Skills | Safety enforcement |
|---|---|---|
| **Claude Code** | `CLAUDE.md` → `AGENTS.md`, `.claude-plugin/` (`vasco-core`) | `vasco guard` (Git layer) + optional `vasco-hooks` (`PreToolUse`, `SessionStart`) |
| **Codex** | `AGENTS.md`, `.codex-plugin/` (`vasco-core`) | `vasco guard` (Git layer) + optional `vasco-hooks` (`PreToolUse`, `SessionStart`) |
| **Antigravity** | `AGENTS.md`, `SKILL.md`, standard CLI / MCP | `vasco guard` (Git layer) + hosted tool policy |
| **Cursor / OpenCode / Gemini CLI** | `AGENTS.md`, `SKILL.md`, standard CLI (`--format=json`) | `vasco guard` (Git layer) + `vasco validate` |
| **Grok Build** | `AGENTS.md`, `.claude-plugin/` compatible | `vasco guard` (Git layer) + optional `vasco-hooks` |
| **Human shell & CI** | `vasco --help`, `vasco doctor`, `vasco validate` | `vasco guard` (Git layer) |

## Why this matters

- **Mix and match freely**: run Claude Code on one task, Codex on another, and
  Antigravity on a third—all inside the same multi-repo workspace with
  identical Git safety guarantees.
- **No sync hacks**: Vasco never tries to synchronize transcripts, chat goals,
  or vendor memory files across runtimes. Each agent stays native; Vasco keeps
  the underlying Git workspace and contracts clean.
