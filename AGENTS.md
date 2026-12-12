# Vasco

Multi-repo Git workspace, worktree hygiene CLI, and zero-dependency TypeScript
DSL library (`project`, `setup`, `guard`, `worktree`, `spec`, `validate`,
`check`, `fix`, `doc`, `schema`, `doctor`, `version`) built on Bun
1.4.5. Keep this repository slim and runtime-neutral.

- Canonical normative contracts: [`specs/`](specs/README.md), adopted incrementally.
- Contract: [`specs/architecture/product-scope.md`](specs/architecture/product-scope.md)
- AI TS DSL specification: [`docs/ai-ts-dsl-spec.md`](docs/ai-ts-dsl-spec.md)
- Gate: `nix develop -c just verify`
- Source CLI: `scripts/vasco-dev.sh`; self-hosted spec and doc gate:
  `nix develop -c just self-check`
- Package build: `nix build .#default`
- Pin Vasco by revision and check feature names in `vasco version --format=json`.
- Keep `src/dsl/` strictly zero-dependency and self-contained for byte-verified
  mirroring into workspace instances.
- Keep [conventions/](conventions/) and [examples/](examples/README.md) generic,
  self-contained, and verified by CI; no private reference material.
- Never reintroduce a third-layer module package manager, runtime-specific
  policy forks, or execution-state mirrors.
