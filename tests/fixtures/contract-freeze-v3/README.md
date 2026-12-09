# API v3 contract freeze

Captured from the unchanged implementation at
`458b799883b0cf523981bcfe30696b9c4d419eb9` using Bun 1.4.5.
These observations describe the baseline, including quirks; they do not
prescribe improvements to it.

- `markdown.json`: literal Markdown, complete scanner and parser observations,
  canonical hashes from strings and UTF-8 bytes, and parsed change-package
  states and delta blocks. Includes BOM, CRLF, trailing whitespace, nested
  headings, literal blocks, inline formatting, aliases, invalid syntax and
  governance mutations.
- `anchors.json`: actual resolutions of explicit test, story, check and manual
  identities, diagnostic ordering and relocation fixes. A resolved outcome
  means no diagnostic for that identity. In particular, Rust module aliases,
  JS/TS suite nesting and skips, and Go test functions and subtests reflect
  the existing lexical resolver, not a test runner's inventory.
- `cli.json`: ordered, isolated invocation cases for all existing commands and
  subcommands, including help, argument errors, operation errors and successful
  operations. Each step freezes the exact exit code, deserialized JSON or
  stdout text, and stderr text (including absence).
- `wire.json`: independent consumer inputs and complete JSON responses for
  version, live spec index and stdin bundle evaluation, including error
  envelopes, a full-source index, and a specs-only bundle with missing test
  anchors but populated index and status.

The CLI tests run a separate process from outside the fixture checkout. Git
commits use fixed identities, dates and SHA-1 objects. No network, external
services, user configuration or existing repositories are needed. `$ROOT` in
argv denotes the disposable repository; `$TMP` and `$SOURCE` in observations
replace the temporary and source directories. The only other normalization is
of the newly minted change ID/digest/timestamps (after checking their formats),
the doctor toolchain availability (checked against the actual PATH), the
unset compatibility environment values without historical key names, and the
last table-column ruler when its width depends on a temporary absolute path.

The tests compare current results against the stored observations, and the
wire tests additionally decode and check fields and types without importing
production response types. Normal test runs never regenerate fixtures.
`SHA256SUMS` freezes the exact bytes and inventory of every file here except
the manifest itself. The integrity test reads files directly, without Git.

To reproduce the capture, copy these fixtures and the capture/support helpers
into a checkout of the pinned base, leaving its implementation unchanged.
Run:

```sh
nix develop -c bun run tests/capture-contract-freeze-v3.ts <empty-output-dir>
```

The capture helper refuses other implementation revisions and writes only
new files to the supplied directory. Compare its observations to the
committed JSON; do not refresh the golden files or their manifest to make a
changed implementation pass.
