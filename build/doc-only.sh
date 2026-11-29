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
    app/GLOSSARY.md | worker/GLOSSARY.md) return 0 ;;
    app/docs/adr/*/* | worker/docs/adr/*/*) return 1 ;;
    app/docs/adr/*.md | worker/docs/adr/*.md) return 0 ;;
    */*) return 1 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

is_doc_only() {
  local path count=0
  while IFS= read -r -d '' path || [ -n "$path" ]; do
    [ -n "$path" ] || continue
    count=$((count + 1))
    is_doc "$path" || return 1
  done
  [ "$count" -gt 0 ]
}

changed_paths() {
  git diff --name-only --no-renames -z "$@" --
}

commit_paths() {
  git log -m --format= --name-only --no-renames -z "$1..$2" -- || return 1
  changed_paths "$1" "$2"
}

is_endpoint() {
  case "$1" in
    '' | -* | .* | *..*) return 1 ;;
  esac
  git rev-parse -q --verify "$1^{commit}" >/dev/null
}

range_paths() {
  local separator from to bases
  case "$1" in
    *...*) separator=... ;;
    *..*) separator=.. ;;
    *) return 1 ;;
  esac
  from=${1%%"$separator"*}
  to=${1#*"$separator"}
  is_endpoint "$from" && is_endpoint "$to" || return 1
  [ "$separator" = .. ] && {
    changed_paths "$from" "$to"
    return
  }
  bases=$(git merge-base --all "$from" "$to") || return 1
  is_sha "$bases" || return 1
  changed_paths "$bases" "$to"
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

pushed_paths() {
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
    commit_paths "$base" "$local_sha" || return 1
  done
}

paths=$(mktemp) || exit 1
trap 'rm -f "$paths"' EXIT

case "${1:-}" in
  --staged)
    changed_paths --cached >"$paths" || exit 1
    ;;
  --range)
    range_paths "${2:-}" >"$paths" || exit 1
    ;;
  --push)
    [ -n "${2:-}" ] || exit 1
    pushed_paths "$2" >"$paths" || exit 1
    ;;
  --paths)
    tr '\n' '\0' >"$paths" || exit 1
    ;;
  *) exit 2 ;;
esac

is_doc_only <"$paths"
