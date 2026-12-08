// Compile-time negative tests verified by `tsgo --noEmit`.
// Every `@ts-expect-error` proves invalid contract shapes fail at typecheck time.

import {
  defineProject,
  defineWorkItem,
  defineWorkspace,
  type Project,
  type WorkItem,
} from "../src/dsl/contracts.ts";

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
  repo: "git@github.com:dravengarden/lattice.git",
  defaultBranch: "main",
});

export const validSubdir: Project = defineProject({
  kind: "subdir",
});

// Subdir project forbids `repo`
// @ts-expect-error subdir project cannot declare repo
export const badSubdirWithRepo = defineProject({
  kind: "subdir",
  repo: "git@github.com:dravengarden/lattice.git",
});

// External project requires `repo` and `defaultBranch`
// @ts-expect-error external project requires repo and defaultBranch
export const badExternalMissingFields = defineProject({
  kind: "external",
});

// Compile-time ProjectId binding for WorkItem
type SampleProjectId = "matrix" | "lattice";

export const validWorkItem: WorkItem<SampleProjectId> = defineWorkItem<SampleProjectId>({
  version: 3,
  id: "lattice-ts-rewrite",
  title: "Rewrite Lattice in TypeScript",
  projects: ["lattice", "matrix"],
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
