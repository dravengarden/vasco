// Compile-time negative tests verified by `tsgo --noEmit`.
// Every `@ts-expect-error` proves invalid contract shapes fail at typecheck time.

import {
  defineProject,
  defineWorkItem,
  defineWorkspace,
  type Project,
  type WorkItem,
} from "../src/dsl/contracts.ts";

import { defineSpecConfig, defineSpecChange, type SpecChange } from "../src/dsl/index.ts";

// Valid workspace
export const validWorkspace = defineWorkspace({
  version: 1,
  name: "columbus",
  runtimes: ["antigravity", "claude", "codex", "grok"],
});

// Invalid workspace version
export const badWorkspaceVersion = defineWorkspace({
  // @ts-expect-error version must be literal 1
  version: 2,
  name: "columbus",
  runtimes: ["codex"],
});

// Invalid workspace runtime
export const badWorkspaceRuntime = defineWorkspace({
  version: 1,
  name: "columbus",
  // @ts-expect-error unknown runtime identifier
  runtimes: ["vscode"],
});

// Valid external and subdir projects
export const validExternal: Project = defineProject({
  kind: "external",
  repo: "git@github.com:dravengarden/vasco.git",
  defaultBranch: "main",
});

export const validSubdir: Project = defineProject({
  kind: "subdir",
});

// Subdir project forbids `repo`
// @ts-expect-error subdir project cannot declare repo
export const badSubdirWithRepo = defineProject({
  kind: "subdir",
  repo: "git@github.com:dravengarden/vasco.git",
});

// External project requires `repo` and `defaultBranch`
// @ts-expect-error external project requires repo and defaultBranch
export const badExternalMissingFields = defineProject({
  kind: "external",
});

// Compile-time ProjectId binding for WorkItem
type SampleProjectId = "matrix" | "vasco";

export const validWorkItem: WorkItem<SampleProjectId> = defineWorkItem<SampleProjectId>({
  version: 3,
  id: "vasco-ts-rewrite",
  title: "Rewrite Vasco in TypeScript",
  projects: ["vasco", "matrix"],
  recipe: "design",
  created: "2026-12-02T03:00:00Z",
});

export const badWorkItemProject = defineWorkItem<SampleProjectId>({
  version: 3,
  id: "bad-project-ref",
  title: "Unknown project ref must fail tsgo",
  // @ts-expect-error "unknown-repo" is not assignable to SampleProjectId
  projects: ["unknown-repo"],
  created: "2026-12-02T03:00:00Z",
});

// Spec contracts are separate from the root API v2 workspace manifest.

export const validSpecConfig = defineSpecConfig({
  version: 1,
  visibility: "private",
  areas: { ui: { paths: ["web/**"], specs: ["specs/ui/"], requireSpec: true } },
  kinds: { experiment: { template: "docs/experiment.md", requireApproval: false } },
  bloatLimits: { maxLines: 300, maxReqs: 25 },
});

export const validSpecChange: SpecChange = defineSpecChange({
  version: 1,
  id: "chg-ab12cd",
  title: "Add UI",
  kind: "feature",
  areas: ["ui"],
  targets: ["specs/ui/settings.md"],
  created: "2026-12-09T03:00:00Z",
});
export const validCustomKind = defineSpecChange({ ...validSpecChange, kind: "experiment" });
export const invalidSpecVersion = defineSpecConfig({
  // @ts-expect-error spec config version must be 1
  version: 2,
});
export const invalidSpecVisibility = defineSpecConfig({
  version: 1,
  // @ts-expect-error only public/private are allowed
  visibility: "internal",
});
export const invalidSpecArea = defineSpecConfig({
  version: 1,
  // @ts-expect-error areas require both paths and specs
  areas: { ui: { paths: ["src/ui/**"] } },
});
export const invalidSpecKind = defineSpecConfig({
  version: 1,
  kinds: {
    // @ts-expect-error custom kinds need a template
    experiment: { requireApproval: false },
  },
});
export const invalidSpecLimit = defineSpecConfig({
  version: 1,
  // @ts-expect-error limit must be a number
  bloatLimits: { maxReqs: "25" },
});
export const invalidSpecState = defineSpecChange({
  ...validSpecChange,
  // @ts-expect-error state is derived, never persisted
  status: "Approved",
});
export const invalidSpecReceipt = defineSpecChange({
  ...validSpecChange,
  // @ts-expect-error approval receipt needs a blob and human identity
  approved: { digest: "sha256:...", at: "2026-12-09T03:00:00Z" },
});
export const invalidSpecAmendment = defineSpecChange({
  ...validSpecChange,
  // @ts-expect-error amendments must log the prior digest
  amendments: [{ reason: "Clarify", at: "2026-12-09T04:00:00Z" }],
});
export const invalidWorkspaceSpecField = defineWorkspace({
  version: 1,
  name: "columbus",
  runtimes: ["codex"],
  // @ts-expect-error API v2 WorkspaceConfig stays closed and has no spec field
  spec: validSpecConfig,
});
