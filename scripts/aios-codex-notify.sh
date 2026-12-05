#!/usr/bin/env bash
# Supercalm codex notify program. codex invokes it with a single JSON argument ($1) on lifecycle events
# Keep this entry point stable for already-running sessions. The helper saves
# the typed final answer on this device before notifying the local service.
[ -n "${AIOS_URL:-}" ] || exit 0
[ -n "${AIOS_SESSION_ID:-}" ] || exit 0

helper="${BASH_SOURCE[0]%/*}/codex-notify.mjs"
[[ "$helper" = /* ]] || helper="$PWD/$helper"
# A running CLI can outlive an unmounted/deleted worktree. Only this child
# changes directory, so Node never needs the original project's cwd to start.
cd / || exit 0
printf '%s' "${1:-}" | node "$helper" >/dev/null 2>&1 &
exit 0
