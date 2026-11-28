#!/usr/bin/env bash
set -uo pipefail

is_prose_or_media() {
  case "$1" in
    *.md | *.txt | *.mmd | *.png | *.jpg | *.jpeg | *.gif | *.svg | *.webp | *.pdf) return 0 ;;
  esac
  return 1
}

is_agent_doc() {
  case "$1" in
    *.yaml | *.yml) return 0 ;;
  esac
  is_prose_or_media "$1"
}

is_doc() {
  case "$1" in
    docs/perf/*) return 1 ;;
    docs/*) is_prose_or_media "$1" ;;
    .claude/* | .agents/* | .codex/*) is_agent_doc "$1" ;;
    */*/*) return 1 ;;
    */GLOSSARY.md) return 0 ;;
    */*) return 1 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

classify() {
  local path count=0
  while IFS= read -r -d '' path; do
    [ -n "$path" ] || continue
    count=$((count + 1))
    is_doc "$path" || return 1
  done
  [ "$count" -gt 0 ]
}

changed() {
  git diff --name-only --no-renames -z "$1" "$2" --
}

is_sha() {
  case "$1" in
    *[!0-9a-f]*) return 1 ;;
  esac
  [ "${#1}" -eq 40 ] || [ "${#1}" -eq 64 ]
}

is_zero() {
  case "$1" in
    *[!0]*) return 1 ;;
  esac
}

pushed() {
  local remote=$1 local_ref local_sha _ remote_sha extra base default
  while read -r local_ref local_sha _ remote_sha extra || [ -n "$local_ref" ]; do
    [ -n "$remote_sha" ] && [ -z "$extra" ] || return 1
    is_sha "$local_sha" && is_sha "$remote_sha" || return 1
    is_zero "$local_sha" && continue
    if is_zero "$remote_sha"; then
      default=$(git symbolic-ref -q "refs/remotes/$remote/HEAD") || return 1
      base=$(git merge-base "$default" "$local_sha") || return 1
    else
      git cat-file -e "$remote_sha^{commit}" 2>/dev/null || return 1
      base=$remote_sha
    fi
    changed "$base" "$local_sha" || return 1
  done
}

paths=$(mktemp) || exit 1
trap 'rm -f "$paths"' EXIT

case "${1:-}" in
  --staged)
    git diff --cached --name-only --no-renames -z >"$paths" || exit 1
    ;;
  --range)
    case "${2:-}" in
      '' | -*) exit 1 ;;
    esac
    git diff --name-only --no-renames -z "$2" -- >"$paths" || exit 1
    ;;
  --push)
    [ -n "${2:-}" ] || exit 1
    pushed "$2" >"$paths" || exit 1
    ;;
  --paths)
    tr '\n' '\0' >"$paths" || exit 1
    ;;
  *) exit 2 ;;
esac

classify <"$paths"
