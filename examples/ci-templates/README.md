# CI templates for standalone Vasco

Drop-in templates for teams running Vasco in CI without Nix or local Vasco
installations. Contributors edit Markdown Living Specs and code directly in a
branch and open a PR or MR; CI downloads a pinned standalone binary, verifies
its SHA-256 checksum, runs range-native `vasco spec check --base=...`, and
posts an idempotent `vasco spec diff --base=... --format=markdown` review
comment.

| Template | Platform | What it runs |
|---|---|---|
| [`github-actions-spec-diff.yml`](github-actions-spec-diff.yml) | GitHub Actions | Checksum-verified download, `vasco spec check --base=... --strict`, and idempotent PR comment (`<!-- vasco:spec-diff -->`) via `gh api` |
| [`gitlab-ci-spec-diff.yml`](gitlab-ci-spec-diff.yml) | GitLab CI | Checksum-verified download, `vasco spec check --base=... --strict`, and idempotent MR note (`<!-- vasco:spec-diff -->`) via the GitLab Notes API |

## Setup

1. Copy the template matching your forge into `.github/workflows/vasco-spec.yml`
   or `.gitlab-ci.yml`.
2. Pin `VASCO_RELEASE_TAG` to a reviewed release tag (for example `v1.0.0`) from
   `https://github.com/dravengarden/vasco/releases`.
3. For GitLab MR comments, configure a project or group access token with
   `api` scope as masked CI variable `VASCO_GITLAB_TOKEN` (if omitted, the job
   still gates the MR and prints the diff summary in job logs).
4. Compatible with Squash & Merge, Rebase, and Merge Commits because
   `vasco spec check --base=...` and `vasco spec diff --base=...` evaluate the
   net `merge-base(base, HEAD)..HEAD` range.
