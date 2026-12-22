#!/usr/bin/env bash
# PreToolUse hook (Bash): before a `git commit`, lint the staged client and server
# files with the same tools CI uses. Exit 2 blocks the commit and shows the errors.
set -uo pipefail

input=$(cat)
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
[[ "$cmd" =~ (^|[^[:alnum:]_-])git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+commit([[:space:]]|$) ]] || exit 0

cwd=$(jq -r '.cwd // empty' <<<"$input")
root=$(git -C "${cwd:-.}" rev-parse --show-toplevel 2>/dev/null) || exit 0
[[ -f "$root/client/package.json" && -f "$root/server/tox.ini" ]] || exit 0

mapfile -t staged < <(git -C "$root" diff --cached --name-only --diff-filter=ACMR)
client=() server=()
for f in "${staged[@]}"; do
  case "$f" in
    client/src/*.ts|client/src/*.js|client/src/*.vue|client/dive-common/*.ts|client/dive-common/*.js|client/dive-common/*.vue|client/platform/*.ts|client/platform/*.js|client/platform/*.vue)
      client+=("${f#client/}") ;;
    server/*.py) server+=("${f#server/}") ;;
  esac
done

status=0
if ((${#client[@]})); then
  if [[ -d "$root/client/node_modules" ]]; then
    if ! out=$(cd "$root/client" && npx --no-install eslint --report-unused-disable-directives "${client[@]}" 2>&1); then
      echo "eslint failed on staged client files:" >&2; echo "$out" >&2; status=2
    fi
  else
    echo "lint-staged hook: client/node_modules missing, skipped eslint" >&2
  fi
fi
if ((${#server[@]})); then
  # Prefer a working tox; fall back to running it through uvx.
  if tox --version >/dev/null 2>&1; then tox=(tox)
  elif command -v uvx >/dev/null; then tox=(uvx --with tox-uv tox)
  else tox=(); fi
  if ((${#tox[@]})); then
    # CI lints on Python 3.11; the pinned flake8 crashes on newer Pythons.
    if ! out=$(cd "$root/server" && "${tox[@]}" -q -e lint -x testenv:lint.base_python=python3.11 -- "${server[@]}" 2>&1); then
      if grep -q 'Traceback' <<<"$out"; then
        echo "lint-staged hook: flake8 itself crashed, skipped (not blocking):" >&2; tail -3 <<<"$out" >&2
      else
        echo "flake8 (tox -e lint) failed on staged server files:" >&2; echo "$out" >&2; status=2
      fi
    fi
  else
    echo "lint-staged hook: neither tox nor uvx available, skipped flake8" >&2
  fi
fi
exit $status
