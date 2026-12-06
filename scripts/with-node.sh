#!/usr/bin/env bash
# Resolve a Node.js runtime that supports native TypeScript type stripping
# (>= 22.18) and exec it with the given arguments.
#
# Resolution order:
#   1. $EVIDENCE_LEDGER_NODE
#   2. `node` on PATH, if it is new enough
#
# Public-repo edition of the runner: it carries no machine-specific paths.
# Any Node >= 22.18 works (a current LTS is fine). The flag
# --experimental-transform-types is passed by the caller: the Scoop module
# needs it for a TypeScript constructor parameter property, which plain
# type stripping does not transform.
set -euo pipefail

is_supported() {
  local bin="$1" v major rest minor
  [[ -x "$bin" ]] || return 1
  v="$("$bin" -p 'process.versions.node' 2>/dev/null || true)"
  [[ -n "$v" ]] || return 1
  major="${v%%.*}"
  rest="${v#*.}"
  minor="${rest%%.*}"
  (( major > 22 )) && return 0
  (( major == 22 )) && (( minor >= 18 )) && return 0
  return 1
}

candidates=()
[[ -n "${EVIDENCE_LEDGER_NODE:-}" ]] && candidates+=("${EVIDENCE_LEDGER_NODE}")
if command -v node >/dev/null 2>&1; then candidates+=("$(command -v node)"); fi

for candidate in "${candidates[@]}"; do
  if is_supported "$candidate"; then
    exec "$candidate" "$@"
  fi
done

echo "error: no Node.js >= 22.18 found (native TypeScript type stripping is required)." >&2
echo "       Install Node 22.18+ (e.g. via nvm: nvm install 22), or set EVIDENCE_LEDGER_NODE=/path/to/node." >&2
exit 1
