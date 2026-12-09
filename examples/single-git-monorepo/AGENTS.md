# Single Git monorepo

This repository has one Git root and one [specs/](specs/README.md) entry point.
Use the toolchain from the built-in TypeScript example shell
(or provision the same tools: Bun, oxfmt, oxlint, tsgo, and just).

- Run `just check` at the root; both packages are formatted, linted and typechecked.
- Service A requires a spec for multi-file or contract changes. Tool B is an
  intentional opt-out, not a separate repository or a nested spec tree.
- Run `vasco spec check --strict` with an installed Vasco from the root.
