# Vasco examples

Choose the smallest layout matching your repository. These are complete,
small, product-agnostic specimens, not project generators or a new package
manager. Their specs and relevant executable gates are tested by Vasco CI.

| Example | Purpose |
|---|---|
| [Single repository (TypeScript)](single-repo-ts/AGENTS.md) | Nix dev shell, offline typechecking, lint, format, tests, Living Specs |
| [Single repository (Rust)](single-repo-rust/AGENTS.md) | Pinned Rust shell, standard-library-only crate, locked offline checks |
| [Single Git monorepo](single-git-monorepo/AGENTS.md) | One root spec tree, per-package areas and selective enforcement |
| [Multi-repository workspace](multi-repo-workspace/README.md) | Independent child repos, live cross-repo refs, and child-first closure |
| [Polyglot monorepo](polyglot-monorepo/README.md) | Unified specs and lexical anchors across five language toolchains |
| [Brownfield progressive migration](brownfield-progressive-migration/README.md) | Legacy docs, staged enforcement, aliases, decisions, and honest audit gaps |
| [Spec lifecycle](spec-lifecycle/README.md) | Living Specs, alias, ADR, and digest-bound change lifecycle |
| [CI templates (GitHub Actions & GitLab CI)](ci-templates/README.md) | Zero-Nix standalone binary download, checksum verification, range-native spec gate, and automated PR/MR `spec diff` comments |

## Use a writable copy

`vasco version --format=json` advertises the installed `paths.examples` and
`paths.conventions` when available. Copy a chosen example out of that directory
(for example, `cp -R --no-preserve=mode "$examples/single-repo-ts" ./new-repo`,
where `examples` is the reported path). A Nix store source is read-only.
If paths are absent, use a specifically named checkout or scaffold manually;
do not search arbitrary locations for exemplars.

Follow the chosen example's setup instructions. For illustrative active
drafts, set `created` to current UTC time in the new fixture before its
initial commit. Real changes should retain their actual creation time.
Initialize and commit the copy using your Git identity (for the multi-repo
layout, initialize the child repositories independently).

The shell wrappers have committed nixpkgs locks matching the version checked
by Vasco CI. Keep them in sync when updating the root nixpkgs pin. In each single-repo shell
run `nix develop -c just check`. Use an installed Vasco for
`vasco spec check --strict`; the Nix shells contain language tools, not the
Vasco CLI itself. The monorepo reuses the TypeScript toolchain. All Vasco
metadata is checked by the inert parser, not executed as application code.

Borrow generic patterns, not product behavior, private guidance, test data,
credentials, or machine-specific settings. Adapt the contracts to your
actual requirements and make every verification anchor point to a real test
or check. Preserve approvals only for the exact reviewed change, never by
copying an approval from an example.

## Optional Vasco pin in an existing Nix dev shell

Keep the owning repository's language tools and native gate; add Vasco as
one more dev-shell package. For example, a minimal `flake.nix` is:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    vasco.url = "github:OWNER/vasco/REVISION";
  };

  outputs = { nixpkgs, vasco, ... }: {
    devShells = nixpkgs.lib.genAttrs
      [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ]
      (system: {
        default = nixpkgs.legacyPackages.${system}.mkShell {
          packages = [ vasco.packages.${system}.default ];
        };
      });
  };
}
```

Replace `OWNER` and `REVISION` with the trusted public Vasco source owner
and reviewed full Git commit SHA. Keep the existing nixpkgs pin, add the
package to the existing shell rather than creating a parallel shell, and
commit the updated `flake.lock` from `nix flake lock`. Check
`nix develop -c vasco version --format=json` for the feature names
you need, such as `spec` and `doc-graph`. The wrapped package includes the
examples and conventions. The standalone executable may not.
The fixture shell wrappers above remain
independent of this optional input.

## Progressive adoption of specs

Before creating specs in a brownfield repository, inventory the current
docs with `vasco doc find --scope=docs` (feature `doc-graph`), then use
`doc outline`, `doc show` and `doc refs` to locate and preserve references.
Keep runbooks, tutorials and setup guides in docs. Migrate only contracts
and enduring decisions, checked against the code and actual tests.

Start with `requireSpec: false` for each area, using `specs: []` for areas
without Living Specs yet. Register the real spec paths as each approved
batch lands. The [single Git monorepo configuration](single-git-monorepo/specs/vasco-spec.ts)
demonstrates a stabilized service with `requireSpec: true` and an
unmigrated tool with enforcement still off. Enable it gradually as evidence
and the owning gate become reliable: it warns about multi-file or contract
changes without a matching active change, and `vasco spec check --strict`
turns warnings into failures. Run `vasco spec audit` for outstanding gaps.
The [brownfield specimen](brownfield-progressive-migration/README.md) shows
this migration with retained docs, a compatibility decision, and an audit gap.
Do not invent anchors, or enable strict enforcement repo-wide merely
because the scaffold exists.
