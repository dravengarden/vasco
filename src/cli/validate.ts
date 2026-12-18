// Shared read-only workspace validation for validate and unified check.
import { buildWorkspaceContext, checkManagedGitignore } from "../core/context.ts";
import { loadWorkspace, type LoadedWorkspace } from "../core/root.ts";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";

export async function validateWorkspace(
  explicitRoot?: string,
  typecheck = false,
): Promise<{ loaded: LoadedWorkspace; diagnostics: readonly Diagnostic[] }> {
  const loaded = loadWorkspace(explicitRoot);
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];

  if (loaded.diagnostics.length === 0) {
    diagnostics.push(...(await checkManagedGitignore(loaded)));
    const ctx = await buildWorkspaceContext(loaded);
    for (const diag of ctx.diagnostics) {
      if (!diagnostics.includes(diag)) {
        diagnostics.push(diag);
      }
    }
    for (const proj of ctx.projects) {
      if (proj.source === "inline" && proj.reason === "inline_contains_git") {
        diagnostics.push(
          createDiagnostic({
            code: "INLINE_PROJECT_CONTAINS_GIT",
            file: proj.canonicalPath,
            field: `projects.${proj.id}`,
            message: `Inline project \`${proj.id}\` at \`${proj.canonicalPath}\` contains a nested \`.git\` entry.`,
            fix: `Remove the nested \`.git\` directory or declare \`${proj.id}\` with \`source: "clone"\`.`,
          }),
        );
      }
    }
  } else {
    diagnostics.push(
      createDiagnostic({
        code: "SKIPPED_DEPENDENT_CHECK",
        file: ".",
        message: "Skipped dependent workspace checks due to config parse errors.",
        fix: "Fix the reported workspace/project errors above and re-run `vasco validate`.",
      }),
    );
  }

  if (typecheck) {
    const tsgo = Bun.spawn(["tsgo", "--noEmit"], {
      cwd: loaded.root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await tsgo.exited;
    if (code !== 0) {
      diagnostics.push(
        createDiagnostic({
          code: "TSGO_TYPECHECK_FAILED",
          file: "tsconfig.json",
          message: "`tsgo --noEmit` reported TypeScript type errors.",
          fix: "Run `tsgo --noEmit` in the workspace root and resolve the reported type errors.",
        }),
      );
    }
  }

  return { loaded, diagnostics };
}
