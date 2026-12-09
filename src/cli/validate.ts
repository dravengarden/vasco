// Shared read-only workspace validation for validate and unified check.
import { checkProjectIndexParity } from "../core/projects.ts";
import { loadWorkspace, type LoadedWorkspace } from "../core/root.ts";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";

export async function validateWorkspace(
  explicitRoot?: string,
  typecheck = false,
): Promise<{ loaded: LoadedWorkspace; diagnostics: readonly Diagnostic[] }> {
  const loaded = loadWorkspace(explicitRoot);
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];

  if (loaded.diagnostics.length === 0) {
    diagnostics.push(...checkProjectIndexParity(loaded));
  } else {
    diagnostics.push(
      createDiagnostic({
        code: "SKIPPED_DEPENDENT_CHECK",
        file: ".",
        message: "Skipped dependent index parity check due to workspace parse errors.",
        fix: "Fix the reported workspace/project manifest errors above and re-run `vasco validate`.",
      }),
    );
  }

  if (typecheck && loaded.format === "ts") {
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
