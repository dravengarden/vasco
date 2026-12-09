// Default templates have the required kind-specific review sections. Example
// headings are kept inside HTML comments so they never become real deltas.
import {
  BUILTIN_SPEC_KINDS,
  type BuiltinSpecKind,
  type SpecConfig,
} from "../dsl/spec-contracts.ts";
import { readRepoText } from "./filesystem.ts";

const DELTA = `## Delta

<!--
Describe changes using one of:
### ADDED req-<6char>: <title>
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>

### MODIFIED req-<6char> @ sha256:<12-hex>: <title>
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>

### REMOVED req-<6char> @ sha256:<12-hex>: <title>

Choose one anchor form per Verified-by bullet.
Use vasco spec delta-init for committed baseline hashes.
-->
`;

const VERIFICATION = `## Verification

<!--
Requirement-level Verified-by: anchors belong inside each ### ADDED / ### MODIFIED
block so vasco spec audit associates them with the req-* ID.
Use this section for end-to-end/change-level checks (especially for ops changes):
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>
-->
`;

export const BUILTIN_SPEC_TEMPLATES: Readonly<Record<BuiltinSpecKind, string>> = Object.freeze({
  feature: `# {{title}}

## Goal

${DELTA}
${VERIFICATION}`,
  bug: `# {{title}}

## Symptom & Reproduction

## Root Cause

## Fix & Regression Guard

${DELTA}
${VERIFICATION}`,
  architecture: `# {{title}}

## Context

## Options & Trade-offs

## Decision & Invariants

## Migration / Compatibility

${DELTA}
${VERIFICATION}`,
  ops: `# {{title}}

## Blast Radius

## Pre-Flight Checks

## Execution / Cutover Plan

## Rollback Plan

## Post-Deploy Receipt

${VERIFICATION}`,
  other: `# {{title}}

## Background / Goal

## Done Criteria

`,
});

export interface TemplateValues {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly kind: string;
}

/** Custom template paths are repo-relative, inert Markdown and never executed. */
export function loadSpecTemplate(root: string, config: SpecConfig, values: TemplateValues): string {
  const custom = Object.hasOwn(config.kinds ?? {}, values.kind)
    ? config.kinds?.[values.kind]
    : undefined;
  let template: string | undefined;
  if (custom !== undefined) {
    template = readRepoText(root, custom.template);
    if (template === undefined)
      throw new Error(`Missing custom kind template: ${custom.template}.`);
  } else if (BUILTIN_SPEC_KINDS.is(values.kind)) template = BUILTIN_SPEC_TEMPLATES[values.kind];
  if (template === undefined) throw new Error(`Unknown spec kind: ${values.kind}.`);
  const expanded = template.replace(
    /\{\{(id|title|slug|kind)\}\}/g,
    (_, key: keyof TemplateValues) => values[key],
  );
  return expanded.endsWith("\n") ? expanded : expanded + "\n";
}

export const SPEC_README = `# Living Specs

Current system truth, organized by module:

- [Architecture](architecture/) — boundaries, protocols, and invariants
- [Domains](domains/) — domain behavior and business rules
- [UI](ui/) — interaction and presentation contracts
- [Decisions](decisions/) — durable architectural decisions
- [Active changes](changes/) — in-flight deltas

<!-- vasco:auto-index:start -->
<!-- vasco:auto-index:end -->

Closed changes are archived in Git history via Vasco-Closed trailers, not in an archive folder.

Vasco parses \`"vasco/dsl"\` imports statically; no runtime package is needed.
For whole-repo \`tsc\` or \`tsgo\` runs, exclude \`specs/\` or map \`"vasco/dsl"\` to a local DSL module.
`;
