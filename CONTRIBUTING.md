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
5. **Complete documentation index**: Every new Markdown page must be indexed in
   [`docs/INDEX.md`](docs/INDEX.md) (`just docs-index-check`).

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

## Adding or changing contracts

Any exported contract interface, field, or `define*` factory in `src/dsl/` must
include concise JSDoc (with `@example` on factories). `tests/dsl.test.ts` runs
`lintContractJsdoc` automatically and fails on missing documentation.
