#!/usr/bin/env bash
# Stateless SessionStart facts for a Vasco workspace. No fetch; no task state.
set -euo pipefail

PATH="$PATH:/run/current-system/sw/bin:/usr/bin"

# Instance configuration is optional and uses the public Vasco environment.
config_path=${VASCO_CONFIG:-/etc/vasco/config.json}
machine_id=${VASCO_MACHINE_ID:-}
host=${HOSTNAME:-$(uname -n 2>/dev/null || printf 'unknown')}

if [[ -z $machine_id && -r $config_path ]] && command -v jq >/dev/null 2>&1; then
    machine_id=$(jq -r '.machine.id // empty' "$config_path" 2>/dev/null || true)
fi

printf 'Vasco workspace startup facts (read-only; no fetch was performed):\n'
if [[ -n $machine_id ]]; then
    if [[ $machine_id == "$host" ]]; then
        printf -- '- machine: %s (hostname verified)\n' "$machine_id"
    else
        printf -- '- machine: %s (WARNING: hostname is %s)\n' "$machine_id" "$host"
    fi
else
    printf -- '- machine: unavailable (do not infer identity from checkout paths; verify %s)\n' "$config_path"
fi

if ! repo=$(git rev-parse --show-toplevel 2>/dev/null); then
    printf -- '- Git workspace: none\n'
    exit 0
fi

branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || printf 'detached')
upstream=$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || true)
git_dir=$(git rev-parse --path-format=absolute --git-dir 2>/dev/null || true)
common_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
worktree_kind=linked
if [[ -n $git_dir && $git_dir == "$common_dir" ]]; then
    worktree_kind=primary
fi

status=$(git status --porcelain=v2 --branch --untracked-files=normal 2>/dev/null || true)
dirty=clean
if grep -qv '^# ' <<<"$status"; then
    dirty=dirty
fi

divergence=unavailable
if [[ -n $upstream ]]; then
    counts=$(git rev-list --left-right --count "HEAD...@{upstream}" 2>/dev/null || true)
    if [[ -n $counts ]]; then
        read -r ahead behind <<<"$counts"
        divergence="ahead $ahead, behind $behind"
    fi
fi

printf -- '- repository: %s\n' "$repo"
printf -- '- worktree: %s; branch: %s; status: %s\n' "$worktree_kind" "$branch" "$dirty"
printf -- '- upstream: %s; cached divergence: %s\n' "${upstream:-none}" "$divergence"
printf -- '- remote freshness: unknown until a successful fetch in the current task\n'
printf -- '- coordination: parallel tasks use separate worktrees and branches; never pull, reset, clean, or auto-stash a dirty checkout\n'

# Optional deployment revision from the owning host.
deployment_revision_file=${VASCO_DEPLOYMENT_REVISION_FILE:-/run/current-system/etc/vasco-deployment/revision}
if [[ -n $machine_id && -r $deployment_revision_file ]]; then
    IFS= read -r deployment_revision <"$deployment_revision_file" || true
    if [[ -n ${deployment_revision:-} ]]; then
        printf -- '- active %s deployment revision: %s; a deployment candidate must descend from it\n' \
            "$machine_id" "$deployment_revision"
    fi
fi

# Optional NixOS host set from config: machine.nixos_hosts = ["…"]
# If nixos_hosts is absent, the current machine.id opts itself in.
nixos_hint=false
if [[ -n $machine_id && -r $config_path ]] && command -v jq >/dev/null 2>&1; then
    if jq -e --arg id "$machine_id" '
        (.machine.nixos_hosts // [(.machine.id // empty)])
        | map(select(length > 0))
        | index($id) != null
      ' "$config_path" >/dev/null 2>&1; then
        nixos_hint=true
    fi
fi
if [[ $nixos_hint == true ]]; then
    printf -- '- NixOS transaction: commit in an isolated task worktree, then use the host-owned build/activate contract; publication is not an activation prerequisite\n'
fi

# Print the first retired workspace marker in $1 (existence only, never read).
retired_marker() {
    local dir=$1 file
    for file in lattice.config.ts lasso.config.ts lasso.toml project-defs; do
        if [[ -e $dir/$file || -L $dir/$file ]]; then
            printf '%s\n' "$file"
            return 0
        fi
    done
    return 1
}

resolve_workspace_root() {
    # Explicit config wins over ambient VASCO_ROOT so the host can pin the
    # stable checkout without env leakage.
    if [[ -r $config_path ]] && command -v jq >/dev/null 2>&1; then
        configured_root=$(jq -r '.paths.root // empty' "$config_path" 2>/dev/null || true)
        if [[ -n $configured_root ]]; then
            printf '%s\n' "$configured_root"
            return
        fi
    fi
    if [[ -n ${VASCO_ROOT:-} ]]; then
        printf '%s\n' "$VASCO_ROOT"
        return
    fi
    # Walk up from the current repo; stop at the first current or retired marker.
    dir=$repo
    while [[ -n $dir && $dir != / ]]; do
        if [[ -f $dir/vasco.config.ts ]] || retired_marker "$dir" >/dev/null; then
            printf '%s\n' "$dir"
            return
        fi
        dir=$(dirname "$dir")
    done
}

workspace_root=$(resolve_workspace_root || true)
if [[ -n ${workspace_root:-} ]] && retired=$(retired_marker "$workspace_root"); then
    printf -- '- RETIRED WORKSPACE: %s uses retired %s (RETIRED_SELECTOR); Vasco no longer reads it. Migrate to the current vasco.config.ts form.\n' \
        "$workspace_root" "$retired"
    workspace_root=
fi

protected=false
read_only=false
if [[ -n ${workspace_root:-} ]]; then
    if [[ $worktree_kind == primary && $repo == "$workspace_root" ]]; then
        protected=true
    fi
    # Optional bounded context probe (no fetch): report compact coverage & edit policy.
    if command -v vasco >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1 && command -v jq >/dev/null 2>&1; then
        if ctx_json=$(timeout -k 1s 2s vasco --root "$workspace_root" context --format=json 2>/dev/null); then
            present_count=$(jq -r '([.projects[] | select(.state == "present")] | length)' <<<"$ctx_json" 2>/dev/null || true)
            unverifiable_count=$(jq -r '(.coverage.unverifiable | length)' <<<"$ctx_json" 2>/dev/null || true)
            if [[ -n $present_count && -n $unverifiable_count ]]; then
                printf -- '- workspace coverage: %s present, %s unverifiable (inspect with vasco context --format=json)\n' \
                    "$present_count" "$unverifiable_count"
            fi
            repo_real=$(readlink -f "$repo" 2>/dev/null || printf '%s' "$repo")
            matched_access=$(jq -r --arg r "$repo_real" '
                .projects[]
                | select(.resolvedPath != null and (.resolvedPath == $r))
                | .access
            ' <<<"$ctx_json" 2>/dev/null | head -n 1 || true)
            if [[ $matched_access == "read-only" ]]; then
                read_only=true
            elif [[ $worktree_kind == primary ]]; then
                matched_edit=$(jq -r --arg r "$repo_real" '
                    .projects[]
                    | select(.resolvedPath != null and (.resolvedPath == $r))
                    | .edit
                ' <<<"$ctx_json" 2>/dev/null | head -n 1 || true)
                if [[ $matched_edit == "worktree-required" ]]; then
                    protected=true
                fi
            fi
        fi
    fi
fi

if [[ $read_only == true ]]; then
    printf -- '- READ-ONLY PROJECT: marked access: "read-only" in .vasco/local.json. Do not edit, build, or create worktrees here.\n'
elif [[ $protected == true ]]; then
    printf -- '- MUTATION FENCE: this is a stable integration checkout. Keep it available to headless tools; create or resume an isolated task worktree from the freshly fetched default branch before editing, committing, or deploying.\n'
fi

# Optional spec hint: bound the probe, suppress failures on older binaries,
# and report only a count rather than injecting arbitrary spec content.
if [[ -d $repo/specs ]] && command -v vasco >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
    if (cd "$repo" && timeout -k 1s 2s vasco spec status --json >/dev/null 2>&1); then
        active_specs=0
        for change in "$repo"/specs/changes/chg-*; do
            if [[ -d $change ]]; then
                active_specs=$((active_specs + 1))
            fi
        done
        printf -- '- active spec changes: %s (inspect with vasco spec status)\n' "$active_specs"
    fi
fi
