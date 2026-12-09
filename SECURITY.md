# Security Policy

Vasco operates at the host-state and multi-repository boundary for AI coding
agents. Its security model is fail-closed by default.

## Threat model and guarantees

### 1. Zero-eval contract parsing (`src/dsl/inert-parser.ts`)
Reading a repository's `vasco.config.ts`, `project-defs/*/project.ts`, or
`specs/vasco-spec.ts` or change metadata `specs/changes/*/spec.ts` never executes JavaScript or TypeScript. The
inert lexer/parser accepts only an allowlisted `define*` helper import and a
pure literal object tree, rejecting function calls, template interpolations,
spread operators, duplicate keys, and `@ts-nocheck` / `@ts-ignore` /
`@ts-expect-error` directives.

### 2. Startup isolation against untrusted directories
When `vasco` runs inside an untrusted repository, ambient `.env`,
`bunfig.toml` (`preload`), and `BUN_OPTIONS` must never hijack execution:
- `packages.default` strips `BUN_OPTIONS` and passes an immutable Nix-store
  `bunfig.toml` (`preload = []`, `[install] auto = "disable"`) plus
  `--no-env-file`.
- `packages.standalone` compiles with `--no-compile-autoload-dotenv` and
  `--no-compile-autoload-bunfig`.
- `installCheckPhase` runs a live hostile-preload regression test on every Nix
  build.
- Optional knowledge-base paths are discovered only beside the bundle or
  source checkout, never via checkout configuration or an environment fallback.

### 3. Filesystem containment (`src/dsl/fs-guard.ts`)
- Paths must be clean relative POSIX paths without `..`, backslashes, or NUL
  bytes.
- `resolveInRepoNoBounce` resolves symlinks hop-by-hop so bounce-back chains
  (`/repo/a -> /etc -> /repo/b`) are rejected.
- `plugins/vasco-hooks/hooks/pre-tool-use-worktree.ts` follows dangling
  symlinks so an external symlink targeting a not-yet-created file inside a
  stable checkout cannot bypass the fence.

### 4. Secret redaction in diagnostics (`src/dsl/diagnostics.ts`)
Validation diagnostics automatically redact sensitive field names (`token`,
`secret`, `password`, `key`, `cookie`, `auth`), URL `userinfo`, bearer tokens,
PEM blocks, and terminal control sequences before printing text or JSON.

### 5. Defense in depth for Git mutations
- **Git layer (`vasco guard install`)**: Pure POSIX `/bin/sh` `pre-commit`,
  `reference-transaction`, and `pre-push` hooks enforce primary-checkout
  protection, block `refs/stash`, and guard default branches regardless of
  which agent or shell invokes Git.
- **Agent hook layer (`vasco hook pre-tool-use`)**: Fail-closed `PreToolUse`
  guardrail (`|| exit 2`) blocks destructive Git commands, inline Git aliases,
  direct managed-NixOS switches, and edits targeting stable primaries.

## Reporting a vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.
Report privately via GitHub Security Advisories on
`https://github.com/dravengarden/vasco/security/advisories/new` or contact the
maintainer directly.
