import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import {
  RATCHET_MANIFEST_PATH,
  ratchetDefinitionDigest,
  ratchetTransitionDigest,
  type RatchetConfig,
} from "../src/dsl/index.ts";
import {
  approveRatchet,
  checkRatchets,
  loadCommitSnapshot,
  loadStagedSnapshot,
  RatchetSnapshotError,
} from "../src/ratchet/index.ts";
import { record, withSandbox } from "./cli-sandbox.ts";

function runGitSync(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      PATH: process.env["PATH"],
      LC_ALL: "C",
      TZ: "UTC",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Ratchet Tester",
      GIT_AUTHOR_EMAIL: "tester@example.invalid",
      GIT_COMMITTER_NAME: "Ratchet Tester",
      GIT_COMMITTER_EMAIL: "tester@example.invalid",
      GIT_AUTHOR_DATE: "2026-12-14T12:00:00Z",
      GIT_COMMITTER_DATE: "2026-12-14T12:00:00Z",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
  }
  return res.stdout.toString().trim();
}

function withTempRepo<T>(
  objectFormat: "sha1" | "sha256",
  run: (root: string, git: (...args: string[]) => string) => Promise<T>,
): Promise<T> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `vasco-ratchet-${objectFormat}-`)));
  const git = (...args: string[]) => runGitSync(dir, ...args);
  git("init", "-b", "main", `--object-format=${objectFormat}`, "--template=");
  git("config", "user.name", "Ratchet Tester");
  git("config", "user.email", "tester@example.invalid");
  return run(dir, git).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

function writeFiles(root: string, files: Readonly<Record<string, string | Uint8Array>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function countGitObjects(root: string): number {
  const objectsDir = join(root, ".git", "objects");
  let count = 0;
  for (const entry of readdirSync(objectsDir, { withFileTypes: true })) {
    if (entry.name.length === 2 && /^[0-9a-f]{2}$/.test(entry.name) && entry.isDirectory()) {
      count += readdirSync(join(objectsDir, entry.name)).length;
    }
  }
  return count;
}

function renderManifest(config: RatchetConfig): string {
  return `import { defineRatchets } from "vasco/dsl";\n\nexport default defineRatchets(${JSON.stringify(config, null, 2)});\n`;
}

describe("deterministic monotonic ratchets", () => {
  test("staged snapshot tree OID matches git write-tree read-only and ignores untracked files", async () => {
    for (const objectFormat of ["sha1", "sha256"] as const) {
      await withTempRepo(objectFormat, async (root, git) => {
        // Empty index matches git write-tree read-only.
        const emptyBefore = countGitObjects(root);
        const emptySnap = await loadStagedSnapshot(root);
        expect(countGitObjects(root)).toBe(emptyBefore);
        expect(existsSync(join(root, ".git", "index.lock"))).toBe(false);
        expect(emptySnap.treeOid).toBe(git("write-tree"));

        // Unborn branch fails cleanly in commit mode.
        let unbornError: unknown;
        try {
          await loadCommitSnapshot(root, "HEAD");
        } catch (err) {
          unbornError = err;
        }
        expect(unbornError instanceof RatchetSnapshotError).toBe(true);
        expect((unbornError as RatchetSnapshotError).diagnostic.code).toBe("RATCHET_UNBORN_HEAD");

        // Exercise nested directories, Git tree sort order (`a-b` < `a.c` < `a/` < `a0`),
        // executable mode (100755), symlink (120000), untracked files, and unstaged edits.
        writeFiles(root, {
          "a-b": "dash\n",
          "a.c": "dot\n",
          "a/nested/file.txt": "nested\n",
          a0: "zero\n",
          "bin/run.sh": "#!/bin/sh\necho hi\n",
          "untracked.txt": "should never affect staged tree\n",
        });
        chmodSync(join(root, "bin/run.sh"), 0o755);
        symlinkSync("a-b", join(root, "link-to-ab"));

        git("add", "a-b", "a.c", "a/nested/file.txt", "a0", "bin/run.sh", "link-to-ab");
        // Unstaged working-tree edit after staging must not alter staged snapshot.
        writeFiles(root, { "a-b": "modified unstaged\n" });

        const objectsBefore = countGitObjects(root);
        const staged = await loadStagedSnapshot(root);
        const objectsAfter = countGitObjects(root);
        expect(objectsAfter).toBe(objectsBefore);
        expect(existsSync(join(root, ".git", "index.lock"))).toBe(false);

        const expectedTree = git("write-tree");
        expect(staged.treeOid).toBe(expectedTree);
        expect(staged.entries.has("untracked.txt")).toBe(false);

        // Commit snapshot matches HEAD^{tree}.
        git("commit", "-m", "initial");
        const committed = await loadCommitSnapshot(root, "HEAD");
        expect(committed.treeOid).toBe(git("rev-parse", "HEAD^{tree}"));
        expect(committed.treeOid).toBe(expectedTree);

        // Unmerged conflict stages fail closed with RATCHET_STAGED_CONFLICT.
        git("checkout", "-b", "branch-b");
        writeFiles(root, { "a-b": "branch b\n" });
        git("add", "a-b");
        git("commit", "-m", "branch b");
        git("checkout", "main");
        writeFiles(root, { "a-b": "branch main\n" });
        git("add", "a-b");
        git("commit", "-m", "branch main");
        const mergeRes = Bun.spawnSync(["git", "merge", "branch-b"], {
          cwd: root,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(mergeRes.exitCode).not.toBe(0);

        let conflictErr: unknown;
        try {
          await loadStagedSnapshot(root);
        } catch (err) {
          conflictErr = err;
        }
        expect(conflictErr instanceof RatchetSnapshotError).toBe(true);
        expect((conflictErr as RatchetSnapshotError).diagnostic.code).toBe(
          "RATCHET_STAGED_CONFLICT",
        );
      });
    }
  });

  test("built-in metrics evaluate snapshot blobs and external results require matching tree OID", async () => {
    await withTempRepo("sha1", async (root, git) => {
      const config: RatchetConfig = {
        version: 1,
        baseline: "ratchets.baseline.json",
        ratchets: {
          "unverified-reqs": {
            direction: "lower",
            source: { kind: "builtin", metric: "spec.unverified_requirements" },
          },
          "bloat-findings": {
            direction: "lower",
            source: { kind: "builtin", metric: "spec.bloat_findings" },
          },
          "max-spec-lines": {
            direction: "lower",
            source: { kind: "builtin", metric: "spec.max_lines" },
          },
          "broken-links": {
            direction: "lower",
            source: { kind: "builtin", metric: "doc.broken_links" },
          },
          "src-lines": {
            direction: "lower",
            source: { kind: "builtin", metric: "file.lines", paths: ["src/**/*.ts"] },
          },
          "empty-glob-lines": {
            direction: "lower",
            source: { kind: "builtin", metric: "file.lines", paths: ["nonexistent/**"] },
          },
          "ext-score": {
            direction: "higher",
            source: { kind: "external", resultFile: ".ratchets/ext.json", metric: "score" },
          },
        },
      };

      writeFiles(root, {
        [RATCHET_MANIFEST_PATH]: renderManifest(config),
        "ratchets.baseline.json":
          JSON.stringify(
            {
              version: 1,
              baselines: {
                "unverified-reqs": 1,
                "bloat-findings": 1,
                "max-spec-lines": 20,
                "broken-links": 2,
                "src-lines": 5,
                "empty-glob-lines": 0,
                "ext-score": 80,
              },
            },
            null,
            2,
          ) + "\n",
        "specs/vasco-spec.ts":
          'import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig({ version: 1, bloatLimits: { maxLines: 5, maxReqs: 10 } });\n',
        "specs/domains/sample.md": [
          "# Sample",
          "",
          "### req-ab12cd: Verified",
          "Body.",
          "- Verified-by: `check:verify`",
          "",
          "### req-ef34gh: Unverified",
          "Missing anchor.",
          "",
        ].join("\n"),
        "docs/guide.md": [
          "---",
          "description: Guide",
          "---",
          "# Guide",
          "[missing](missing.md)",
          "[bad-frag](guide.md#does-not-exist)",
          "",
        ].join("\n"),
        "src/a.ts": "export const a = 1;\nexport const b = 2;\n",
        "src/sub/b.ts": "export const c = 3;\n",
      });
      git("add", "-A");
      git("commit", "-m", "initial ratchets");
      const commitTree = git("rev-parse", "HEAD^{tree}");

      // Unstaged edits and untracked files must be completely ignored by commit snapshot!
      writeFiles(root, {
        "src/a.ts": "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10\n",
        "src/untracked.ts": "u1\nu2\nu3\nu4\nu5\nu6\n",
      });

      // 1. Missing external result fails closed with RATCHET_RESULT_MISSING.
      const missingRes = await checkRatchets(root, { snapshot: "commit" });
      expect(missingRes.ok).toBe(false);
      expect(missingRes.diagnostics.some((d) => d.code === "RATCHET_RESULT_MISSING")).toBe(true);

      // Verify all built-in measurements from commit blobs (ignoring unstaged/untracked).
      const byId = new Map(missingRes.results.map((r) => [r.id, r.measured]));
      expect(byId.get("unverified-reqs")).toBe(1);
      expect(byId.get("bloat-findings")).toBe(1);
      expect(byId.get("max-spec-lines")).toBe(8);
      expect(byId.get("broken-links")).toBe(2);
      expect(byId.get("src-lines")).toBe(3);
      expect(byId.get("empty-glob-lines")).toBe(0);

      // 2. Wrong tree OID fails closed with RATCHET_RESULT_TREE_MISMATCH.
      writeFiles(root, {
        ".ratchets/ext.json": JSON.stringify({
          version: 1,
          tree: "0".repeat(40),
          metrics: { score: 90 },
        }),
      });
      const mismatchRes = await checkRatchets(root, { snapshot: "commit" });
      expect(mismatchRes.ok).toBe(false);
      expect(mismatchRes.diagnostics.some((d) => d.code === "RATCHET_RESULT_TREE_MISMATCH")).toBe(
        true,
      );

      // 3. Malformed JSON / missing key / symlink escape fail with RATCHET_RESULT_INVALID.
      writeFiles(root, { ".ratchets/ext.json": "{ not json" });
      const badJsonRes = await checkRatchets(root, { snapshot: "commit" });
      expect(badJsonRes.diagnostics.some((d) => d.code === "RATCHET_RESULT_INVALID")).toBe(true);

      writeFiles(root, {
        ".ratchets/ext.json": JSON.stringify({
          version: 1,
          tree: commitTree,
          metrics: { other: 1 },
        }),
      });
      const missingKeyRes = await checkRatchets(root, { snapshot: "commit" });
      expect(missingKeyRes.diagnostics.some((d) => d.code === "RATCHET_RESULT_INVALID")).toBe(true);

      rmSync(join(root, ".ratchets/ext.json"));
      symlinkSync("/etc/hosts", join(root, ".ratchets/ext.json"));
      const symlinkRes = await checkRatchets(root, { snapshot: "commit" });
      expect(symlinkRes.diagnostics.some((d) => d.code === "RATCHET_RESULT_INVALID")).toBe(true);
      rmSync(join(root, ".ratchets/ext.json"));

      // 4. Matching tree OID passes!
      writeFiles(root, {
        ".ratchets/ext.json": JSON.stringify({
          version: 1,
          tree: commitTree,
          metrics: { score: 85 },
        }),
      });
      const okRes = await checkRatchets(root, { snapshot: "commit" });
      expect(okRes.ok).toBe(true);
      expect(okRes.diagnostics).toEqual([]);

      // 5. Non-UTF-8 matched blob in file.lines fails closed.
      writeFiles(root, { "src/bad.ts": new Uint8Array([0xff, 0xfe, 0x00, 0x80]) });
      git("add", "src/bad.ts");
      const binaryRes = await checkRatchets(root, { snapshot: "staged" });
      expect(binaryRes.ok).toBe(false);
      expect(binaryRes.diagnostics.some((d) => d.code === "RATCHET_NON_UTF8_FILE")).toBe(true);
    });
  });

  test("tightening is ungoverned while relax, redefine and remove require a same-commit transition approval", async () => {
    await withTempRepo("sha1", async (root, git) => {
      const baseConfig: RatchetConfig = {
        version: 1,
        baseline: "ratchets.baseline.json",
        ratchets: {
          "src-lines": {
            direction: "lower",
            description: "Original description",
            source: { kind: "builtin", metric: "file.lines", paths: ["src/**/*.ts"] },
          },
          "doc-lines": {
            direction: "higher",
            source: { kind: "builtin", metric: "file.lines", paths: ["docs/**/*.md"] },
          },
          "drop-me": {
            direction: "lower",
            source: { kind: "builtin", metric: "doc.broken_links" },
          },
        },
      };

      writeFiles(root, {
        [RATCHET_MANIFEST_PATH]: renderManifest(baseConfig),
        "ratchets.baseline.json":
          JSON.stringify(
            {
              version: 1,
              baselines: { "src-lines": 10, "doc-lines": 2, "drop-me": 0 },
            },
            null,
            2,
          ) + "\n",
        "src/app.ts": "a\nb\nc\n",
        "docs/readme.md": "# Doc\nline2\nline3\n",
      });
      git("add", "-A");
      git("commit", "-m", "base");
      const baseOid = git("rev-parse", "HEAD");

      // 1. Tightening + adding a new ratchet + description-only edit are ungoverned.
      const tightenedConfig: RatchetConfig = {
        version: 1,
        baseline: "ratchets.baseline.json",
        ratchets: {
          ...baseConfig.ratchets,
          "src-lines": {
            ...baseConfig.ratchets["src-lines"]!,
            description: "Clarified description only",
          },
          "new-ratchet": {
            direction: "lower",
            source: { kind: "builtin", metric: "spec.max_lines" },
          },
        },
      };
      writeFiles(root, {
        [RATCHET_MANIFEST_PATH]: renderManifest(tightenedConfig),
        "ratchets.baseline.json":
          JSON.stringify(
            {
              version: 1,
              baselines: { "src-lines": 5, "doc-lines": 3, "drop-me": 0, "new-ratchet": 100 },
            },
            null,
            2,
          ) + "\n",
      });
      git("add", "-A");
      git("commit", "-m", "tighten and add");
      const tightenCheck = await checkRatchets(root, { snapshot: "commit", base: baseOid });
      expect(tightenCheck.ok).toBe(true);
      expect(tightenCheck.pendingTransitions).toEqual([]);

      // 2. Relax (`src-lines` 5->12), redefine (`doc-lines` narrows scope), remove (`drop-me`)
      //    WITHOUT approvals must fail with RATCHET_TRANSITION_APPROVAL_REQUIRED.
      const tightenOid = git("rev-parse", "HEAD");
      const governedConfig: RatchetConfig = {
        version: 1,
        baseline: "ratchets.baseline.json",
        ratchets: {
          "src-lines": tightenedConfig.ratchets["src-lines"]!,
          "doc-lines": {
            direction: "higher",
            source: { kind: "builtin", metric: "file.lines", paths: ["docs/readme.md"] },
          },
          "new-ratchet": tightenedConfig.ratchets["new-ratchet"]!,
        },
      };
      writeFiles(root, {
        [RATCHET_MANIFEST_PATH]: renderManifest(governedConfig),
        "ratchets.baseline.json":
          JSON.stringify(
            {
              version: 1,
              baselines: { "src-lines": 12, "doc-lines": 2, "new-ratchet": 100 },
            },
            null,
            2,
          ) + "\n",
      });
      git("add", "-A");
      const unapprovedStaged = await checkRatchets(root, { snapshot: "staged", base: tightenOid });
      expect(unapprovedStaged.ok).toBe(false);
      expect(unapprovedStaged.pendingTransitions.map((t) => [t.ratchet, t.action])).toEqual([
        ["doc-lines", "redefine"],
        ["drop-me", "remove"],
        ["src-lines", "relax"],
      ]);
      expect(
        unapprovedStaged.diagnostics.filter(
          (d) => d.code === "RATCHET_TRANSITION_APPROVAL_REQUIRED",
        ).length,
      ).toBe(3);

      // 3. Commit unapproved change in commit 1, then add approval records in commit 2:
      //    base..HEAD same-commit verification MUST FAIL!
      git("commit", "-m", "unapproved governed change");
      for (const pending of unapprovedStaged.pendingTransitions) {
        await approveRatchet(root, pending.ratchet, {
          digest: pending.transitionDigest,
          reason: `Approved ${pending.action}`,
          base: tightenOid,
          snapshot: "commit",
        });
      }
      git("add", "ratchets.baseline.json");
      git("commit", "-m", "late approval in second commit");
      const splitCheck = await checkRatchets(root, { snapshot: "commit", base: tightenOid });
      expect(splitCheck.ok).toBe(false);
      expect(
        splitCheck.diagnostics.some((d) => d.code === "RATCHET_TRANSITION_APPROVAL_REQUIRED"),
      ).toBe(true);

      // 4. Reset and put the governed change + matching approvals in the SAME commit: PASSES!
      git("reset", "--hard", tightenOid);
      writeFiles(root, {
        [RATCHET_MANIFEST_PATH]: renderManifest(governedConfig),
        "ratchets.baseline.json":
          JSON.stringify(
            {
              version: 1,
              baselines: { "src-lines": 12, "doc-lines": 2, "new-ratchet": 100 },
            },
            null,
            2,
          ) + "\n",
      });
      git("add", "-A");
      for (const pending of unapprovedStaged.pendingTransitions) {
        await approveRatchet(root, pending.ratchet, {
          digest: pending.transitionDigest,
          reason: `Same-commit ${pending.action}`,
          base: tightenOid,
          snapshot: "staged",
        });
      }
      git("add", "ratchets.baseline.json");
      git("commit", "-m", "same-commit approved governed transitions");
      const sameCommitCheck = await checkRatchets(root, { snapshot: "commit", base: tightenOid });
      expect(sameCommitCheck.ok).toBe(true);
      expect(sameCommitCheck.pendingTransitions).toEqual([]);
      expect(sameCommitCheck.diagnostics).toEqual([]);
    });
  });

  test("base comparison catches regressions, manifest deletion and replayed transition records", async () => {
    await withTempRepo("sha1", async (root, git) => {
      // Unconfigured repo emits zero diagnostics.
      writeFiles(root, { "README.md": "# Plain repo\n" });
      git("add", "-A");
      git("commit", "-m", "plain");
      const unconfigured = await checkRatchets(root, { snapshot: "commit" });
      expect(unconfigured.ok).toBe(true);
      expect(unconfigured.configured).toBe(false);
      expect(unconfigured.diagnostics).toEqual([]);

      const config: RatchetConfig = {
        version: 1,
        baseline: "ratchets.baseline.json",
        ratchets: {
          "src-lines": {
            direction: "lower",
            source: { kind: "builtin", metric: "file.lines", paths: ["src/**/*.ts"] },
          },
          "doc-lines": {
            direction: "higher",
            source: { kind: "builtin", metric: "file.lines", paths: ["docs/**/*.md"] },
          },
        },
      };
      const srcDefDigest = ratchetDefinitionDigest("src-lines", config.ratchets["src-lines"]!);
      const replayDigest = ratchetTransitionDigest({
        ratchet: "src-lines",
        action: "relax",
        oldBound: 5,
        newBound: 8,
        oldDefinitionDigest: srcDefDigest,
        newDefinitionDigest: srcDefDigest,
      });

      // Seed base with an old historical 5 -> 8 relax record (later tightened back to 5).
      writeFiles(root, {
        [RATCHET_MANIFEST_PATH]: renderManifest(config),
        "ratchets.baseline.json":
          JSON.stringify(
            {
              version: 1,
              baselines: { "src-lines": 5, "doc-lines": 3 },
              transitions: [
                {
                  ratchet: "src-lines",
                  action: "relax",
                  oldBound: 5,
                  newBound: 8,
                  oldDefinitionDigest: srcDefDigest,
                  newDefinitionDigest: srcDefDigest,
                  transitionDigest: replayDigest,
                  reason: "Historical relax already spent",
                  at: "2026-12-01T00:00:00Z",
                  by: "Ratchet Tester <tester@example.invalid>",
                },
              ],
            },
            null,
            2,
          ) + "\n",
        "src/a.ts": "1\n2\n3\n4\n5\n",
        "docs/a.md": "1\n2\n3\n",
      });
      git("add", "-A");
      git("commit", "-m", "base with historical transition");
      const baseOid = git("rev-parse", "HEAD");

      // 1. Regression on both lower and higher ratchets emits RATCHET_REGRESSION.
      writeFiles(root, {
        "src/a.ts": "1\n2\n3\n4\n5\n6\n",
        "docs/a.md": "1\n",
      });
      git("add", "-A");
      const regressed = await checkRatchets(root, { snapshot: "staged", base: baseOid });
      expect(regressed.ok).toBe(false);
      expect(regressed.diagnostics.filter((d) => d.code === "RATCHET_REGRESSION").length).toBe(2);

      // 2. Attempting to replay the old 5 -> 8 record without adding a new record MUST FAIL!
      git("reset", "--hard", baseOid);
      const parsedBase = JSON.parse(readFileSync(join(root, "ratchets.baseline.json"), "utf8")) as {
        version: 1;
        baselines: Record<string, number>;
        transitions: unknown[];
      };
      writeFiles(root, {
        "ratchets.baseline.json":
          JSON.stringify(
            {
              ...parsedBase,
              baselines: { ...parsedBase.baselines, "src-lines": 8 },
            },
            null,
            2,
          ) + "\n",
      });
      git("add", "ratchets.baseline.json");
      const replayCheck = await checkRatchets(root, { snapshot: "staged", base: baseOid });
      expect(replayCheck.ok).toBe(false);
      expect(
        replayCheck.diagnostics.some((d) => d.code === "RATCHET_TRANSITION_APPROVAL_REQUIRED"),
      ).toBe(true);

      // 3. Deleting both manifest and baseline fails closed!
      git("reset", "--hard", baseOid);
      git("rm", RATCHET_MANIFEST_PATH, "ratchets.baseline.json");
      const bothDeleted = await checkRatchets(root, { snapshot: "staged", base: baseOid });
      expect(bothDeleted.ok).toBe(false);
      expect(bothDeleted.pendingTransitions.map((t) => t.action)).toEqual(["remove", "remove"]);

      // 4. Deleting manifest while keeping base's baseline file with approved removal records succeeds!
      git("reset", "--hard", baseOid);
      git("rm", RATCHET_MANIFEST_PATH);
      const pendingRemoval = await checkRatchets(root, { snapshot: "staged", base: baseOid });
      expect(pendingRemoval.ok).toBe(false);
      expect(pendingRemoval.pendingTransitions.length).toBe(2);
      for (const pending of pendingRemoval.pendingTransitions) {
        await approveRatchet(root, pending.ratchet, {
          digest: pending.transitionDigest,
          reason: `Retire ${pending.ratchet}`,
          base: baseOid,
          snapshot: "staged",
        });
      }
      git("add", "ratchets.baseline.json");
      git("commit", "-m", "retire ratchet manifest with approval");
      const approvedRemoval = await checkRatchets(root, { snapshot: "commit", base: baseOid });
      expect(approvedRemoval.ok).toBe(true);
      expect(approvedRemoval.pendingTransitions).toEqual([]);
    });
  });

  test("ratchet CLI tighten, approve, snapshot and unified check integration", () => {
    const config: RatchetConfig = {
      version: 1,
      baseline: "ratchets.baseline.json",
      ratchets: {
        "z-lines": {
          direction: "lower",
          source: { kind: "builtin", metric: "file.lines", paths: ["src/**/*.ts"] },
        },
        "a-lines": {
          direction: "lower",
          source: { kind: "builtin", metric: "file.lines", paths: ["docs/**/*.md"] },
        },
      },
    };

    withSandbox(
      {
        setup: "repo",
        files: {
          "docs/INDEX.md":
            "---\ndescription: Docs index\ntype: docs_index\n---\n# Docs\n\n- [Guide](guide.md)\n",
          "docs/guide.md": "---\ndescription: Guide\n---\n# Guide\n",
          [RATCHET_MANIFEST_PATH]: renderManifest(config),
          "ratchets.baseline.json":
            JSON.stringify(
              {
                version: 1,
                baselines: { "z-lines": 10, "a-lines": 15 },
              },
              null,
              2,
            ) + "\n",
          "src/index.ts": "export const x = 1;\nexport const y = 2;\n",
        },
      },
      (sandbox) => {
        // 1. vasco ratchet snapshot emits { snapshot, tree } matching git rev-parse HEAD^{tree}.
        const snapRes = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "snapshot", "--format=json"],
        });
        expect(snapRes.code).toBe(0);
        const snapJson = record(JSON.parse(snapRes.stdout));
        expect(snapJson.snapshot).toBe("commit");
        expect(snapJson.tree).toBe(sandbox.git(sandbox.root, "rev-parse", "HEAD^{tree}"));

        // 2. vasco ratchet tighten --dry-run does not modify disk.
        const beforeText = readFileSync(join(sandbox.root, "ratchets.baseline.json"), "utf8");
        const dryRes = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "tighten", "--dry-run", "--format=json"],
        });
        expect(dryRes.code).toBe(0);
        const dryJson = record(JSON.parse(dryRes.stdout));
        expect(dryJson.dryRun).toBe(true);
        expect(dryJson.changed).toBe(true);
        expect(readFileSync(join(sandbox.root, "ratchets.baseline.json"), "utf8")).toBe(beforeText);

        // 3. vasco ratchet tighten writes canonical sorted JSON keys and tightens only selected ID.
        const tightenOne = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "tighten", "--ratchet=z-lines", "--format=json"],
        });
        expect(tightenOne.code).toBe(0);
        const afterOne = JSON.parse(
          readFileSync(join(sandbox.root, "ratchets.baseline.json"), "utf8"),
        ) as { version: 1; baselines: Record<string, number> };
        expect(Object.keys(afterOne.baselines)).toEqual(["a-lines", "z-lines"]);
        expect(afterOne.baselines["z-lines"]).toBe(2);
        expect(afterOne.baselines["a-lines"]).toBe(15);

        // Commit tightened baseline.
        sandbox.git(sandbox.root, "add", "ratchets.baseline.json");
        sandbox.git(sandbox.root, "commit", "-m", "tighten z-lines");

        // 4. Unified vasco check passes when clean, and catches ratchet failure even under --changed!
        const checkOk = sandbox.invoke({
          argv: ["--root", "$ROOT", "check", "--only=ratchet", "--format=json"],
        });
        expect(checkOk.code).toBe(0);
        expect(record(JSON.parse(checkOk.stdout)).ok).toBe(true);

        // Introduce a staged regression in src/index.ts AND an unrelated change; --changed must NOT hide ratchet failure!
        sandbox.write({
          "src/index.ts": "1\n2\n3\n4\n",
          "README.md": "# Unrelated\n",
        });
        sandbox.git(sandbox.root, "add", "src/index.ts");
        const unifiedStagedFail = sandbox.invoke({
          argv: [
            "--root",
            "$ROOT",
            "check",
            "--ratchet-snapshot=staged",
            "--changed",
            "--format=json",
          ],
        });
        expect(unifiedStagedFail.code).toBe(1);
        const unifiedJson = record(JSON.parse(unifiedStagedFail.stdout));
        expect(unifiedJson.ok).toBe(false);
        const unifiedDiags = unifiedJson.diagnostics as readonly { code: string }[];
        expect(unifiedDiags.some((d) => d.code === "RATCHET_REGRESSION")).toBe(true);

        // 5. Relax z-lines in staged snapshot, verify approve rejects missing/wrong digest and accepts exact digest.
        sandbox.write({
          "ratchets.baseline.json":
            JSON.stringify({ version: 1, baselines: { "a-lines": 15, "z-lines": 4 } }, null, 2) +
            "\n",
        });
        sandbox.git(sandbox.root, "add", "ratchets.baseline.json");

        const checkPending = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "check", "--snapshot=staged", "--format=json"],
        });
        expect(checkPending.code).toBe(1);
        const pendingJson = record(JSON.parse(checkPending.stdout));
        const pending = pendingJson.pendingTransitions as readonly {
          ratchet: string;
          transitionDigest: string;
        }[];
        expect(pending.length).toBe(1);
        const digest = pending[0]!.transitionDigest;

        // Missing --digest exits 2 (never self-computes).
        const missingDigest = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "approve", "z-lines", "--reason=test"],
        });
        expect(missingDigest.code).toBe(2);

        // Wrong --digest exits 1.
        const wrongDigest = sandbox.invoke({
          argv: [
            "--root",
            "$ROOT",
            "ratchet",
            "approve",
            "z-lines",
            "--digest=sha256:" + "0".repeat(64),
            "--reason=test",
            "--snapshot=staged",
          ],
        });
        expect(wrongDigest.code).toBe(1);

        // Exact --digest succeeds and appends record; staging makes check pass!
        const approveOk = sandbox.invoke({
          argv: [
            "--root",
            "$ROOT",
            "ratchet",
            "approve",
            "z-lines",
            `--digest=${digest}`,
            "--reason=Intentional growth",
            "--by=Draven <draven@example.invalid>",
            "--snapshot=staged",
            "--format=json",
          ],
        });
        expect(approveOk.code).toBe(0);
        sandbox.git(sandbox.root, "add", "ratchets.baseline.json");

        const checkAfterApprove = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "check", "--snapshot=staged", "--format=json"],
        });
        expect(checkAfterApprove.code).toBe(0);
        expect(record(JSON.parse(checkAfterApprove.stdout)).ok).toBe(true);

        // Subsequent tighten preserves existing transitions and never relaxes.
        sandbox.write({ "src/index.ts": "1\n" });
        sandbox.git(sandbox.root, "add", "src/index.ts");
        const tightenAfter = sandbox.invoke({
          argv: ["--root", "$ROOT", "ratchet", "tighten", "--snapshot=staged", "--format=json"],
        });
        expect(tightenAfter.code).toBe(0);
        const finalBaseline = JSON.parse(
          readFileSync(join(sandbox.root, "ratchets.baseline.json"), "utf8"),
        ) as {
          baselines: Record<string, number>;
          transitions?: readonly { transitionDigest: string }[];
        };
        expect(finalBaseline.baselines["z-lines"]).toBe(1);
        expect(finalBaseline.transitions?.length).toBe(1);
        expect(finalBaseline.transitions?.[0]?.transitionDigest).toBe(digest);
      },
    );
  });
});
