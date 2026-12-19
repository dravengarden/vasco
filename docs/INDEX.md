---
type: docs_index
description: Documentation index for the Vasco product repository.
---

# Documentation index

## Scope

Product documentation for **Vasco** — AI-first SDD & continuous governance for repos & monorepos —
multi-language, multi-vendor AI (Codex, Claude, etc.), proven in practice on 10M+ LOC.

Vasco brings spec-driven development and continuous governance to single
repositories, monorepos, and multi-repo workspaces.

## Reading order

1. [`../README.md`](../README.md) — overview, production proof, design pillars, and CLI reference
2. [`getting-started.md`](getting-started.md) — zero-background setup and daily multi-agent workflow
3. [`ai-ts-dsl-spec.md`](ai-ts-dsl-spec.md) — TypeScript DSL guide, static AST parsing, and normative spec
4. [`plugins-and-ecosystem.md`](plugins-and-ecosystem.md) — `vasco-core`, `vasco-hooks`, `vasco-spec`, and ecosystem composition
5. [`architecture.md`](architecture.md) — module layers, Nix packaging, and consumer mirror boundary

## Guides & architecture

- [`getting-started.md`](getting-started.md) — step-by-step introduction for new users
- [`ci-integration.md`](ci-integration.md) — prebuilt standalone binaries, SHA-256 verification, and zero-Nix GitHub Actions / GitLab CI templates
- [`ai-ts-dsl-spec.md`](ai-ts-dsl-spec.md) — static TypeScript DSL guide and normative specification
- [`plugins-and-ecosystem.md`](plugins-and-ecosystem.md) — built-in plugins and extending Vasco in your stack
- [`architecture.md`](architecture.md) — layered architecture and Nix-first delivery model

## Contracts & design

- [Living Specs](../specs/README.md) — canonical normative contract tree
- [`contracts/requirements.md`](contracts/requirements.md) — core scope boundaries and invariants
- [`contracts/agent-runtimes.md`](contracts/agent-runtimes.md) — vendor-neutral multi-agent runtime support
- [`design/instance-patterns.md`](design/instance-patterns.md) — production multi-repo workspace patterns
- [`design/spec-driven-development.md`](design/spec-driven-development.md) — Vasco SDD core specification and portable integration contract

## Reference knowledge base

- [Examples](../examples/README.md) — verified repository layouts and spec lifecycle
- [Conventions index](../conventions/INDEX.md) — portable engineering guidance and knowledge evolution
- [Exemplar conventions](../conventions/exemplars.md) — discovery and safe borrowing

## Project governance

- [`../CONTRIBUTING.md`](../CONTRIBUTING.md) — contributor workflow and strict invariants
- [`../SECURITY.md`](../SECURITY.md) — threat model, startup isolation, and disclosure policy
- [`../CHANGELOG.md`](../CHANGELOG.md) — release history
