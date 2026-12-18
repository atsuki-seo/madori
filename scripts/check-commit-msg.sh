#!/usr/bin/env bash
set -uo pipefail
export LC_ALL=C.UTF-8

file=${1:-}
[ -f "$file" ] && [ -r "$file" ] || { echo "cannot read the commit message file: $file" >&2; exit 2; }

# git stripspace knows the comment prefix (core.commentChar, core.commentString) but not the scissors line,
# so the prefix is taken from it to find the scissors line here.
prefix=$(printf 'x\n' | git stripspace --comment-lines) || { echo "git stripspace failed" >&2; exit 2; }
scissors="${prefix%x}------------------------ >8 ------------------------"
message=$(awk -v s="$scissors" '$0 == s { exit } { print }' "$file" | git stripspace --strip-comments) ||
  { echo "reading the commit message failed" >&2; exit 2; }

found=$(printf '%s\n' "$message" | grep -P '[\p{Han}\p{Hiragana}\p{Katakana}]')
case $? in
  0)
    echo "The commit message must be in English. These lines contain Han, Hiragana, or Katakana:" >&2
    printf '%s\n' "$found" >&2
    exit 1
    ;;
  1) exit 0 ;;
  *) echo "the search of the commit message did not run" >&2; exit 2 ;;
esac
