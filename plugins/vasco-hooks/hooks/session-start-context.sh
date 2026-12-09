#!/usr/bin/env bash
# Stateless SessionStart facts for a Vasco workspace. No fetch; no task state.
set -euo pipefail

PATH="$PATH:/run/current-system/sw/bin:/usr/bin"

# Prefer Vasco env; accept legacy Lasso and Columbus names during migration.
config_path=${VASCO_CONFIG:-${LATTICE_CONFIG:-${LASSO_CONFIG:-${COLUMBUS_CONFIG:-}}}}
machine_id=${VASCO_MACHINE_ID:-${LATTICE_MACHINE_ID:-${LASSO_MACHINE_ID:-${COLUMBUS_MACHINE_ID:-}}}}
if [[ -z $config_path ]]; then
    if [[ -r /etc/columbus/config.json ]]; then
        config_path=/etc/columbus/config.json
    elif [[ -r /etc/vasco/config.json ]]; then
        config_path=/etc/vasco/config.json
    elif [[ -r /etc/lattice/config.json ]]; then
        config_path=/etc/lattice/config.json
    elif [[ -r /etc/lasso/config.json ]]; then
        config_path=/etc/lasso/config.json
    else
        config_path=/etc/vasco/config.json
    fi
fi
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
printf -- '- coordination: use Codex Handoff to move one live task; Claude moves only committed Git into a fresh target-host worktree; parallel tasks use separate worktrees and branches; never pull, reset, clean, or auto-stash a dirty checkout\n'

# Optional instance deployment revision (path configurable). Prefer explicit
# env, then Columbus's live etc path, then the Vasco default.
deployment_revision_file=${VASCO_DEPLOYMENT_REVISION_FILE:-${LATTICE_DEPLOYMENT_REVISION_FILE:-${LASSO_DEPLOYMENT_REVISION_FILE:-${COLUMBUS_DEPLOYMENT_REVISION_FILE:-}}}}
if [[ -z $deployment_revision_file ]]; then
    if [[ -r /run/current-system/etc/columbus-deployment/revision ]]; then
        deployment_revision_file=/run/current-system/etc/columbus-deployment/revision
    elif [[ -r /run/current-system/etc/vasco-deployment/revision ]]; then
        deployment_revision_file=/run/current-system/etc/vasco-deployment/revision
    elif [[ -r /run/current-system/etc/lattice-deployment/revision ]]; then
        deployment_revision_file=/run/current-system/etc/lattice-deployment/revision
    elif [[ -r /run/current-system/etc/lasso-deployment/revision ]]; then
        deployment_revision_file=/run/current-system/etc/lasso-deployment/revision
    else
        deployment_revision_file=/run/current-system/etc/vasco-deployment/revision
    fi
fi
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

resolve_workspace_root() {
    # Explicit config wins over ambient VASCO_ROOT/LASSO_ROOT/COLUMBUS_ROOT so tests and
    # host config.json can pin the stable checkout without env leakage.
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
    if [[ -n ${LATTICE_ROOT:-} ]]; then
        printf '%s\n' "$LATTICE_ROOT"
        return
    fi
    if [[ -n ${LASSO_ROOT:-} ]]; then
        printf '%s\n' "$LASSO_ROOT"
        return
    fi
    if [[ -n ${COLUMBUS_ROOT:-} ]]; then
        printf '%s\n' "$COLUMBUS_ROOT"
        return
    fi
    # Walk up from the current repo for a Vasco workspace root (TS or legacy TOML).
    dir=$repo
    while [[ -n $dir && $dir != / ]]; do
        if [[ -f $dir/vasco.config.ts || -f $dir/lattice.config.ts || -f $dir/lasso.config.ts || -f $dir/project-defs/index.ts || -f $dir/project-defs/registry.toml ]]; then
            printf '%s\n' "$dir"
            return
        fi
        dir=$(dirname "$dir")
    done
}

if [[ $worktree_kind == primary ]]; then
    workspace_root=$(resolve_workspace_root || true)
    protected=false
    if [[ -n ${workspace_root:-} ]]; then
        if [[ $repo == "$workspace_root" ]]; then
            protected=true
        elif [[ $repo == "$workspace_root"/projects/* ]]; then
            relative=${repo#"$workspace_root"/projects/}
            project=${relative%%/*}
            { [[ -f $workspace_root/project-defs/$project/project.ts || -f $workspace_root/project-defs/$project/project.toml ]]; } && protected=true
        fi
    fi
    if [[ $protected == true ]]; then
        printf -- '- MUTATION FENCE: this is a stable integration checkout. Keep it available to headless tools; create or resume an isolated task worktree from freshly fetched origin/main before editing, committing, or deploying.\n'
    fi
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
