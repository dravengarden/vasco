# TypeScript repository

- Enter the pinned development shell with `nix develop`.
- Run `just check` (format, lint, strict typecheck, tests); use `just fmt` to format.
- Read [specs/README.md](specs/README.md) before changing behavior. With Vasco
  installed, also run `vasco spec check --strict`.
- Keep application and test dependencies at zero; specs are checked by Vasco,
  not imported by application code.
