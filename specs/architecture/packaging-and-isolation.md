# Packaging and isolation

### req-b8bn2y: Wrapped distribution startup isolation

The Nix default package bundles the CLI with the pinned Bun runtime.
Its wrapper must unset `BUN_OPTIONS`, use an immutable store-owned bunfig
with no preloads and automatic installation disabled, and pass
`--no-env-file`. Repository bunfig and dotenv files must not control CLI
startup. The default package install check exercises these boundaries.

### req-prweah: Offline cross-platform standalone executables

Expose offline standalone package outputs for Linux (`standalone-linux-x64` /
default alias `standalone`, and `standalone-linux-arm64`) and macOS
(`standalone-darwin-arm64` and `standalone-darwin-x64`).
Compile each target using its pinned unpatched Bun release archive with
`--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig` and without
downloads during the compile step. Do not patch ELF interpreters into the Nix
store. Install checks must verify target architecture headers (system glibc
interpreters with zero `/nix/store/` references on Linux; 64-bit Mach-O
architecture headers on macOS) and run a smoke check on matching hosts.
Publish all four executables with `SHA256SUMS.txt` on tagged releases alongside
zero-Nix GitHub Actions and GitLab CI templates under `examples/ci-templates/`.

### req-p2v2xv: Consumer mirror boundary

Consumers can pin Vasco in their flake lock and copy the self-contained
`src/dsl/` and portable plugin trees into their own repositories.
Keep the DSL suitable for byte-for-byte consumer-side parity checks;
neither the mirror nor inert contract loading may depend on downloading
a helper from a package registry. Instance-specific schemas and policy
remain in the consuming repository.

### req-hrk10x: Knowledge-base discovery

The wrapped distribution includes `examples/` and `conventions/` beside
the bundled script in `share/vasco/`. The standalone binary need not
include them. Advertise the `examples` feature and the knowledge-base `paths`
in version JSON only when both directories are available at the
distribution's discovery location, independent of cwd or pinned-source
environment hints.

- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/examples.test.ts::bundle discovery requires both sibling directories and ignores env/cwd decoys`

### req-3xyj7n: Portable packaged knowledge base

Keep examples and conventions as plain-text reference material and regular
directories/files, never symlinks or special files. Relative Markdown links
and images must resolve to regular files within their own tree in a copied
distribution. Do not include private identifiers, environment names or
host-specific paths in guidance. Check the source repo and the packaged
knowledge base with the conventions gate.

- Verified-by: `test:tests/examples.test.ts::knowledge-base integrity gate detects broken/escaping links and private material`
- Verified-by: `check:conventions-check`
