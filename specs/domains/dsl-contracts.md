# Static TypeScript DSL contracts

The public library is [src/dsl/](../../src/dsl/index.ts). Its dependency and
consumer-mirror boundary is defined in
[Packaging and isolation](../architecture/packaging-and-isolation.md).

### req-0c19w4: Strict, explicit contract types

Use named readonly interfaces and tagged unions for contract variants.
Express exclusions such as a subdir project's missing repo with
`?: never`. Keep the schema types explicit rather than obscuring errors
through type-level gymnastics. Compile the DSL under strict TypeScript,
including exact optional properties, unchecked index access checks,
verbatim modules, erasable syntax and empty ambient package types.
Do not introduce `any` or `unknown` into the DSL schema surface.

- Verified-by: `check:verify`

### req-6j0ee3: Canonical imports and one inert export

Parse contract text without importing modules or evaluating JavaScript.
Accept named type imports and exactly one unaliased value helper matching
the caller's allowlisted module path and helper name. Accept a single
`export default helper(literal)` or `export const name = helper(literal)`,
respecting a required export name when supplied. A missing helper import
must give a complete canonical import repair.

- Verified-by: `test:tests/dsl.test.ts::parses valid declarative TS contract and freezes result`
- Verified-by: `test:tests/dsl.test.ts::rejects untrusted helper module path even with matching helper name`
- Verified-by: `test:tests/dsl.test.ts::missing spec helper import offers one complete canonical repair`

### req-vyc584: Pure literal grammar

Only literal data may appear in the helper argument: objects with static
keys, arrays, strings (including uninterpolated templates), finite numbers,
booleans and null. Reject executable expressions, additional statements,
spreads, computed or duplicate keys, `__proto__`, `toJSON`, template
interpolation, and unknown or malformed string/template escape sequences so
static parsing matches JavaScript/TypeScript runtime string evaluation. Reject
compiler suppression directives in authored contract comments, including
ts-nocheck, ts-ignore and ts-expect-error.

- Verified-by: `test:tests/dsl.test.ts::rejects @ts-nocheck, @ts-ignore, @ts-expect-error, spreads, duplicate keys, and runtime expressions`
- Verified-by: `test:tests/dsl.test.ts::new shapes use exactly the same inert helper allowlist and pure literal rules`
- Verified-by: `check:verify`

### req-4k34c8: Closed JSON-compatible values and immutable definitions

Validate literal trees as plain JSON-compatible data. Reject disallowed
keys on every schema object, including nested spec metadata; reject
non-plain objects, unsafe own properties, cycles and sparse arrays.
Return recursively frozen parsed values. Typed definition factories freeze
their input; type checking and the explicit validators (not evaluation of
those factories on CLI load) enforce schema validity.

- Verified-by: `test:tests/dsl.test.ts::rejects undeclared spread keys, __proto__, toJSON, and sparse arrays`
- Verified-by: `test:tests/dsl.test.ts::deepFreeze blocks nested in-place mutation`
- Verified-by: `test:tests/dsl.test.ts::built-ins, custom kinds, frozen factories, and documented contracts`

### req-ff25cg: Single-source enums

Derive enum types, membership checks and diagnostic expected values from
one readonly literal tuple through `defineEnum`.

- Verified-by: `test:tests/dsl.test.ts::defineEnum shares single-source allowlist and expected string`

### req-vvjwdd: Workspace and project schemas

WorkspaceConfig version 1 is the sole workspace contract. It contains `name`
(lowercase kebab-case, disjoint from all keys in `projects`), `runtimes`
(unique list of `antigravity`, `claude`, `codex`, `grok`), optional `layout`
(`{ root?: string }`, clean repo-relative POSIX prefix or `"."`, defaulting to
`"."`), and `projects` (closed map keyed by lowercase kebab-case project IDs).
`defineWorkspace<const T extends WorkspaceConfig>(config: T): T` freezes and
returns its exact literal type so consumers derive `keyof typeof config.projects`
without generated index files. Remove `defineProject`, `ExternalProject`, and
`SubdirProject`.

Each project entry is discriminated by `source` (`"clone" | "inline"` via
`defineEnum`), requires a trimmed single-line `description` (1–120 chars, no
control characters), and optionally declares clean repo-relative `path`, unique
clean `tags`, and flat primitive `meta` (`Record<string, string | number | boolean>`
with finite numbers). `"clone"` projects require a credential-free Git `repo`
URL (local paths only when enabled by the validator caller) and accept optional
`defaultBranch` (clean branch name without whitespace, `refs/` prefix or leading
`-`; defaults to `"main"`). `"inline"` projects forbid `repo` and
`defaultBranch` with `?: never`. Keep the workspace schema closed and separate
from SpecConfig.

- Verified-by: `test:tests/dsl.test.ts::validateWorkspaceConfig rejects collision with registered project IDs`
- Verified-by: `test:tests/dsl.test.ts::nested objects are closed and path, ID, timestamp, receipt and array invariants hold`
- Verified-by: `check:verify`

### req-2750y0: Independent repository spec configuration

SpecConfig version 1 optionally declares public/private visibility, area
maps, kind registrations and positive integer bloat thresholds. Areas
declare unique repo-relative source globs and Living Spec paths or
directory prefixes, plus optional requireSpec. Kinds register Markdown
templates and optional approval/delta requirements; built-in kinds are
feature, bug, architecture, ops and other. Area targets and templates must
not refer to active change or archive paths.

- Optional `docRules?: { allowHostPaths?: string[] }` in defineSpecConfig accepts only
  a closed inert literal object with an optional unique array of nonempty clean repo-relative
  POSIX globs, using the same grammar/matching as area source globs. Reject invalid shapes,
  absolute/traversal paths and unknown keys. Omitted/empty rules grant no exemption;
  never materialize defaults in existing parsed or emitted configs. Keep version 1 and the
  zero-dependency DSL boundary.

- Verified-by: `test:tests/dsl.test.ts::built-ins, custom kinds, frozen factories, and documented contracts`
- Verified-by: `test:tests/dsl.test.ts::nested objects are closed and path, ID, timestamp, receipt and array invariants hold`
- Verified-by: `test:tests/dsl.test.ts::docRules is optional, inert, closed and uses unique clean area globs`

### req-hhgamt: Closed change metadata and receipt shapes

SpecChange version 1 contains an ID matching the package directory, a
nonblank single-line title, a recognized kind, unique areas, unique Living
Spec Markdown targets and a valid UTC creation timestamp. Optional unique
refs identify local or project-qualified changes or ADRs. Do not persist
derived workflow state. An approval records a full SHA-256 digest, Git
blob OID, UTC timestamp and nonblank single-line identity; amendments
record a reason, timestamp and prior digest, only after an approval.

- Verified-by: `test:tests/dsl.test.ts::nested objects are closed and path, ID, timestamp, receipt and array invariants hold`
- Verified-by: `check:verify`

### req-p3hewb: Discoverable schema documentation

Document exported contract interfaces and readonly properties (except
never exclusions) with their meaning, format or path base, and applicable
prohibitions. Document where definition factories are used and include
a minimal valid @example. The JSDoc lint checks comment presence and
factory examples; semantic correctness remains an authoring obligation.

- Verified-by: `test:tests/dsl.test.ts::jsdoc-lint passes on src/dsl/contracts.ts and catches missing docs/examples`
- Verified-by: `test:tests/dsl.test.ts::built-ins, custom kinds, frozen factories, and documented contracts`

### req-p3wbb1: Repository path containment

Require clean relative POSIX paths for contract files: no empty, dot or
parent segments, absolute paths, backslashes or NUL bytes. A contained
regular-file check refuses symlink endpoints and follows ancestry
hop-by-hop, rejecting any escape even if the final target returns inside
the root. Only callers explicitly opting into the final Nix result-link
exception may resolve those links into the Nix store.

- Verified-by: `test:tests/dsl.test.ts::rejects bounce-back symlink chains and external symlinks`

### req-a4khac: Registry parity

Check that discovered manifest keys and registered keys have exact one-to-one
parity. Report missing and orphan registrations, and identity mismatches
when expected imported object identities are supplied.

- Verified-by: `test:tests/dsl.test.ts::verifyRegistryParity catches missing, orphan, and non-identical entries`

### req-cwhb3r: Allowlisted artifact emission

Validate every destination before writing: exact allowlist membership,
clean repo-relative path, no .git component, duplicate destination,
symlink or non-regular endpoint. Compare deterministic content without
writing in check mode. Recheck ancestry before publishing each changed
artifact using a sibling temporary file, fsync and atomic rename. Leave
unchanged content alone.

- Verified-by: `test:tests/dsl.test.ts::emitArtifacts enforces allowlist, pure read-only --check, and atomic write`

### req-12fv6s: Structured, redacted diagnostics

Return stable diagnostic codes, severity, file/field context, explanatory
messages and concrete fixes, with expected values and useful unambiguous
suggestions when available. Collect independent schema issues rather than
stop at the first invalid field; inert syntax failure may stop parsing.
Use the same sanitized diagnostic record in text and JSON: bound lengths,
escape control characters, redact sensitive got values, suppress sensitive
suggestions and redact supported credential/token patterns and URL userinfo.

- Verified-by: `test:tests/dsl.test.ts::redacts sensitive fields, URL userinfo, bearer tokens, and control chars in text & JSON`
- Verified-by: `test:tests/dsl.test.ts::didYouMean suggests unambiguous close matches and skips ties`
- Verified-by: `test:tests/dsl.test.ts::nested objects are closed and path, ID, timestamp, receipt and array invariants hold`

### req-r7c4k2: Inert ratchet manifest and baseline contracts

Optional repository-root `vasco.ratchets.ts` declares improvement ratchets
through `defineRatchets` in `src/dsl/ratchet-contracts.ts` (re-exported from
`vasco/dsl`), parsed solely by `parseInertTsContract` with pure literal
grammar, closed objects, frozen factories and full JSDoc with `@example`.

- **RatchetConfig (version 1):** requires `baseline` (clean repo-relative POSIX
  JSON path outside `.git` and `specs/changes/`) and a non-empty `ratchets` map
  keyed by lowercase kebab-case identifiers (`/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/`).
- **RatchetDefinition:** requires `direction` (`"lower"` or `"higher"`, derived
  via `defineEnum`), optional non-empty single-line `description`, and a closed
  `source` union:
  - Built-in: `{ kind: "builtin", metric }` for `"spec.unverified_requirements"`,
    `"spec.bloat_findings"`, `"spec.max_lines"` or `"doc.broken_links"`, or
    `{ kind: "builtin", metric: "file.lines", paths }` with unique non-empty
    clean repo-relative POSIX globs using area-glob grammar.
  - External: `{ kind: "external", resultFile, metric }` with a clean
    repo-relative POSIX path outside `.git` and a non-empty single-line key.
- **Baseline file:** closed JSON `{ version: 1, baselines, transitions? }` at
  `config.baseline`. `baselines` maps every declared ratchet ID 1-to-1 to a
  finite JSON number (rejecting missing or orphan entries, `NaN`, `Infinity`
  and `-0`).
- **Transition record:** closed object `{ ratchet, action, oldBound, newBound,
  oldDefinitionDigest, newDefinitionDigest, transitionDigest, reason, at, by }`,
  with `action` in `"relax" | "redefine" | "remove"`. `newBound` and
  `newDefinitionDigest` are `null` iff `action === "remove"`. `reason` and `by`
  are non-empty single-line strings; `at` is RFC 3339 UTC.
- **Canonical digests:** compute `definitionDigest` as
  `sha256("vasco-ratchet-def-v1\0" + canonicalJson({ id, direction, source }))`
  (sorted `paths`, excluding `description`), and `transitionDigest` as
  `sha256("vasco-ratchet-transition-v1\0" + canonicalJson({ ratchet, action,
  oldBound, newBound, oldDefinitionDigest, newDefinitionDigest }))`.

- Verified-by: `test:tests/dsl.test.ts::ratchet contracts enforce closed inert shapes, parity and canonical digests`
