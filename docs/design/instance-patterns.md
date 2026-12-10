---
description: Reusable patterns for operating multi-repository workspaces with parallel agents.
---

# Production workspace patterns

Lessons learned from running Vasco in production across multi-million-line
multi-repository engineering workspaces.

| Production challenge | Reusable Vasco pattern | Owner |
|---|---|---|
| Separating fleet config from per-repo commands | Registry records project identity; execution delegates to the owning repository's own gate | Core discovery + `verify-change` skill |
| Keeping clean checkouts safe during parallel agent runs | Discover via clean primary checkouts; mutate and verify strictly inside isolated Git worktrees | `vasco guard` + `vasco worktree` |
| Keeping personal or shared tooling outside private repos | External projects remain independent Git clones registered declaratively in `project-defs/` | Workspace config + project registry |
| Preventing external state collisions (ports, DBs, caches) | Git worktree isolation does not isolate databases or ports; pair Vasco with project-level dev shells | Project Nix dev shell / env tooling |
| Integrating safely under high concurrency | Fetch fresh refs and surface dirty checkouts visibly; never silently stash or force-push | Git guards + owner merge workflow |
| Different push and deployment policies per repo | Never infer push/deploy authorization from registration alone | Owning repository `AGENTS.md` |

## Keeping Vasco slim across instances

Workspace instances extend Vasco by composing with it—never by forking core:

- Pin Vasco via Nix Flakes (`flake.lock`) and mirror `src/dsl/` when authoring
  domain-specific TypeScript contracts (machine inventories, service catalogs,
  resource registries).
- Keep host-specific credentials, browser profiles, deployment pipelines, and
  business conventions inside the consuming workspace repository.
- Extract a pattern upstream into Vasco only when independent workspaces share
  a concrete interface and deterministic verification gate.
