# Agent runtimes (Vendor-neutral support)

Lattice is built to work across **any** AI coding agent or human terminal
workflow—never locking your repositories into a single vendor's plugin system
or host assumptions.

## Layered compatibility

| Agent / Runtime | Discovery & Skills | Safety enforcement |
|---|---|---|
| **Claude Code** | `CLAUDE.md` → `AGENTS.md`, `.claude-plugin/` (`lattice-core`) | `lattice guard` (Git layer) + optional `lattice-hooks` (`PreToolUse`, `SessionStart`) |
| **Codex** | `AGENTS.md`, `.codex-plugin/` (`lattice-core`) | `lattice guard` (Git layer) + optional `lattice-hooks` (`PreToolUse`, `SessionStart`) |
| **Antigravity** | `AGENTS.md`, `SKILL.md`, standard CLI / MCP | `lattice guard` (Git layer) + hosted tool policy |
| **Cursor / OpenCode / Gemini CLI** | `AGENTS.md`, `SKILL.md`, standard CLI (`--format=json`) | `lattice guard` (Git layer) + `lattice validate` |
| **Grok Build** | `AGENTS.md`, `.claude-plugin/` compatible | `lattice guard` (Git layer) + optional `lattice-hooks` |
| **Human shell & CI** | `lattice --help`, `lattice doctor`, `lattice validate` | `lattice guard` (Git layer) |

## Why this matters

- **Mix and match freely**: run Claude Code on one task, Codex on another, and
  Antigravity on a third—all inside the same multi-repo workspace with
  identical Git safety guarantees.
- **No sync hacks**: Lattice never tries to synchronize transcripts, chat goals,
  or vendor memory files across runtimes. Each agent stays native; Lattice keeps
  the underlying Git workspace and contracts clean.
