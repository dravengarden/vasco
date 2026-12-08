# Lattice

Multi-repo Git workspace, worktree hygiene CLI, and zero-dependency TypeScript
DSL library (`project`, `setup`, `guard`, `worktree`, `work-item`, `validate`,
`doctor`, `version` API 2) built on Bun 1.4.5. Keep this repository slim and
runtime-neutral.

- Contract: [`docs/contracts/requirements.md`](docs/contracts/requirements.md)
- AI TS DSL specification: [`docs/ai-ts-dsl-spec.md`](docs/ai-ts-dsl-spec.md)
- Gate: `nix develop -c just verify`
- Package build: `nix build .#default`
- Keep CLI API version 2 compatible (`lattice version --format=json` reports `"api_version": 2`).
- Keep `src/dsl/` strictly zero-dependency and self-contained for byte-verified
  mirroring into workspace instances.
- Never reintroduce a third-layer module package manager, runtime-specific
  policy forks, or execution-state mirrors.
