# Packaging and isolation

### req-b8bn2y: Wrapped distribution startup isolation

The Nix default package bundles the CLI with the pinned Bun runtime.
Its wrapper must unset `BUN_OPTIONS`, use an immutable store-owned bunfig
with no preloads and automatic installation disabled, and pass
`--no-env-file`. Repository bunfig and dotenv files must not control CLI
startup. The default package install check exercises these boundaries.

### req-prweah: Offline standalone Linux executable

The standalone package targets baseline x86-64 Linux with glibc.
Compile using the supplied unpatched Bun baseline executable,
without compile-time dotenv or bunfig autoload and without downloads
during the compile step. Do not patch the ELF interpreter into the Nix
store. The install check requires the system glibc interpreter and rejects
store references in the program headers.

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
