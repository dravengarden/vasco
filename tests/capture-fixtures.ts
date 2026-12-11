// Recapture the ordinary CLI wire and anchor fixtures from the current
// implementation after a deliberate behavior change. The persisted grammar
// fixture under tests/fixtures/spec-grammar/ is never recaptured.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cliContract,
  fixtureRoot,
  readFixture,
  withSandbox,
  type RecordedScenario,
} from "./cli-sandbox.ts";
import { captureAnchors, type AnchorCase, type Recorded } from "./spec-observations.ts";

function write(name: string, value: unknown): void {
  writeFileSync(join(fixtureRoot, name), JSON.stringify(value, null, 2) + "\n");
}

if (import.meta.main) {
  write(
    "anchor-cases.json",
    readFixture<readonly Recorded<AnchorCase>[]>("anchor-cases.json").map((input) => ({
      ...input,
      expected: captureAnchors(input),
    })),
  );
  write(
    "cli-wire.json",
    readFixture<readonly RecordedScenario[]>("cli-wire.json").map((scenario) =>
      withSandbox(scenario, (sandbox) => ({
        ...scenario,
        steps: scenario.steps.map((step) => ({
          ...step,
          expected: cliContract(sandbox.invoke(step), step, sandbox),
        })),
      })),
    ),
  );
  console.log("Recaptured anchor-cases.json and cli-wire.json in " + fixtureRoot);
}
