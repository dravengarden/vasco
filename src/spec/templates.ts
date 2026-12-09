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
### MODIFIED req-<6char> @ sha256:<12-hex>: <title>
### REMOVED req-<6char> @ sha256:<12-hex>: <title>
Use vasco spec delta-init for committed baseline hashes.
-->
`;

const VERIFICATION = `## Verification

<!-- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note> -->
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
