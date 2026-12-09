// Product/CI index gate, including source snapshots where Git is absent.
// The CLI's index sub-check and this gate use the same navigation rules.
import { realpathSync } from "node:fs";
import process from "node:process";
import { gitReadOut } from "../core/git.ts";
import {
  formatAdvisoriesText,
  formatDiagnosticsText,
  hasDiagnosticErrors,
} from "../dsl/diagnostics.ts";
import {
  checkDocIndex,
  checkDocLinks,
  docTextReader,
  loadDocDirectory,
  loadDocSnapshot,
} from "./index.ts";

if (import.meta.main) {
  try {
    const cwd = process.cwd();
    const gitRoot = await gitReadOut(cwd, ["rev-parse", "--show-toplevel"]).catch(() => null);
    const root = realpathSync(gitRoot ?? cwd);
    const snapshot = gitRoot ? await loadDocSnapshot(root) : loadDocDirectory(root);
    const result = checkDocIndex(
      snapshot.graph,
      checkDocLinks(snapshot.graph, docTextReader(root, snapshot)),
    );
    const diagnostics = [...snapshot.diagnostics, ...result.diagnostics];
    if (diagnostics.length > 0) process.stderr.write(formatDiagnosticsText(diagnostics) + "\n");
    if (result.advisories.length > 0)
      process.stderr.write(
        "Advisories (non-blocking):\n" + formatAdvisoriesText(result.advisories) + "\n",
      );
    process.exitCode = hasDiagnosticErrors(diagnostics) ? 1 : 0;
  } catch {
    process.stderr.write("docs-index-check: could not inspect the documentation tree.\n");
    process.exitCode = 1;
  }
}
