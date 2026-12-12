# Contributing to Vasco

Thank you for contributing to Vasco. Vasco is intentionally slim, strict, and
zero-dependency.

## Core invariants

1. **Zero `node_modules` dependencies**: Runtime code under `src/` and
   `plugins/vasco-hooks/hooks/` uses only Bun/Node built-in modules (`node:*`).
2. **Strict TypeScript everywhere**: `strict`, `exactOptionalPropertyTypes`,
   `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`,
   `"types": []`, zero `any`, zero `unknown`.
3. **Never execute untrusted workspace configs**: All workspace manifests
   (`vasco.config.ts`, `project.ts`) must be parsed through
   `src/dsl/inert-parser.ts`—never `import()`ed at CLI runtime.
4. **Pure POSIX Git guards**: Hooks installed into `.git/hooks/` by
   `vasco guard install` must remain self-contained `#!/bin/sh` scripts with no
   runtime dependency on `vasco`, `bun`, or `python3`.
5. **Complete documentation indexes**: Every Markdown page under `docs/` must
   be reachable from [`docs/INDEX.md`](docs/INDEX.md) (`just docs-index-check`).
   Packaged conventions use their own [index](conventions/INDEX.md) and
   integrity gate (`just conventions-check`).

## Development workflow

Enter the pinned Nix dev shell (provides Bun 1.4.5, `tsgo`, `oxlint`, `oxfmt`,
`just`, and `git`):

```bash
nix develop -c just doctor
nix develop -c just verify
```

Before opening a pull request or merging:

- Format with `nix develop -c just fmt`
- Pass `nix develop -c just verify` (formatting, `oxlint`, skills check, `tsgo`,
  `bun test`, docs index check, self-check, conventions check, and site check)
- Verify packaging with `nix build .#default` and `nix build .#standalone`
- Follow [Conventional Commits](conventions/commits.md) (`feat(dsl): ...`,
  `fix(hooks): ...`, `docs: ...`)

## Self-hosted specifications

The [Living Specs](specs/README.md) are the canonical product contracts.
Use the checkout's own CLI through `scripts/vasco-dev.sh` in the pinned dev
shell, not a globally installed Vasco that may have different behavior:

```bash
nix develop -c bash scripts/vasco-dev.sh spec context src/cli/check.ts
nix develop -c bash scripts/vasco-dev.sh spec status --format=json
nix develop -c just self-check
nix develop -c bash scripts/check-self.sh --base origin/main
```

The self-check runs the unified repository check with specs required; the
range form also checks the historical Living Spec write barrier. CI runs
both the full verification gate and the range gate (against the PR merge
commit's first parent or the previous push commit).

Follow the [spec-driven development workflow](docs/design/spec-driven-development.md).
For a behavior or architecture change, create a draft with `spec new`, stamp
existing requirement baselines with `spec delta-init`, and obtain explicit
user approval of the canonical digest before implementation. Commit the
approved package as a checkpoint, verify the implementation, and integrate
and close it with `spec close`. Keep the checkpoint and closing commits.

Every non-merge commit that touches a protected Living Spec (and every
nontrivial merge resolution touching one) must carry an appropriate
[spec trailer](conventions/commits.md):

- `Vasco-Sync: req-a1b2c3` for a right-sized direct contract sync. Use six
  lowercase Crockford Base32 symbols (excluding i, l, o, u) after the prefix.
  Separate multiple IDs with commas. Update the named requirements in the
  same commit and retain approval for larger behavior changes.
- `Vasco-Closed: chg-<6char>` when integrating a change and deleting its
  package; the complete, currently approved (when required) package must
  remain in that commit's first parent. Use the trailer emitted by close.
- `Vasco-Editorial: <reason>` for a non-normative edit with a concrete reason,
  not to authorize changed requirements.

Put these in the final contiguous trailer paragraph of the commit message
with any `Co-Authored-By:` or other trailers, separated from the body by a
blank line but with no blank line between trailers. Git's trailer parser
does not treat a mention in prose as authorization.

**Do not squash-merge.** Merge with history preserved (a merge commit or a
fast-forward), so the write barrier and Git-backed archive can verify each
commit and retrieve the closing commit's first-parent checkpoint.

## Adding or changing contracts

Any exported contract interface, field, or `define*` factory in `src/dsl/` must
include concise JSDoc (with `@example` on factories). `tests/dsl.test.ts` runs
`lintContractJsdoc` automatically and fails on missing documentation.
