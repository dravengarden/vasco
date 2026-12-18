// Compile-time negative tests verified by `tsgo --noEmit`.
// Every `@ts-expect-error` proves invalid contract shapes fail at typecheck time.

import { defineWorkspace, type Project } from "../src/dsl/contracts.ts";
import { defineSpecConfig, defineSpecChange, type SpecChange } from "../src/dsl/index.ts";

// Valid workspace with literal project keys preserved by generic `defineWorkspace<const T>`
export const validWorkspace = defineWorkspace({
  version: 1,
  name: "acme",
  runtimes: ["antigravity", "claude", "codex", "grok"],
  layout: { root: "." },
  projects: {
    app: {
      source: "clone",
      repo: "git@github.com:org/app.git",
      defaultBranch: "main",
      description: "Primary web application.",
      tags: ["domain:web"],
      meta: { tier: 1, public: false },
    },
    infra: {
      source: "inline",
      description: "Workspace-owned infrastructure definitions.",
      tags: ["domain:infra"],
    },
  },
});

// Verify literal key preservation (not widened to `string`)
type DerivedProjectId = keyof typeof validWorkspace.projects;
export const validDerivedId: DerivedProjectId = "app";
// @ts-expect-error unknown project ID must fail compile-time keyof check
export const invalidDerivedId: DerivedProjectId = "nonexistent";

// Invalid workspace version (single current contract: version must be 1)
export const badWorkspaceVersion = defineWorkspace({
  // @ts-expect-error version must be literal 1
  version: 2,
  name: "acme",
  runtimes: ["codex"],
  projects: {},
});

// Invalid workspace runtime
export const badWorkspaceRuntime = defineWorkspace({
  version: 1,
  name: "acme",
  // @ts-expect-error unknown runtime identifier
  runtimes: ["vscode"],
  projects: {},
});

// Valid clone and inline projects
export const validClone: Project = {
  source: "clone",
  repo: "git@github.com:org/vasco.git",
  description: "Workspace CLI repository.",
};

export const validInline: Project = {
  source: "inline",
  description: "In-repo infrastructure directory.",
};

// Inline project forbids `repo`
// @ts-expect-error inline project cannot declare repo
export const badInlineWithRepo: Project = {
  source: "inline",
  description: "Invalid inline with repo.",
  repo: "git@github.com:org/vasco.git",
};

// Clone project requires `repo` and `description`
// @ts-expect-error clone project requires repo and description
export const badCloneMissingFields: Project = {
  source: "clone",
};

// Spec contracts are separate from the root workspace manifest.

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
  name: "acme",
  runtimes: ["codex"],
  projects: {},
  // @ts-expect-error WorkspaceConfig stays closed and has no spec field
  spec: validSpecConfig,
});
