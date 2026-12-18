#!/usr/bin/env bash
set -uo pipefail
export LC_ALL=C.UTF-8

file=${1:-}
[ -f "$file" ] && [ -r "$file" ] || { echo "cannot read the commit message file: $file" >&2; exit 2; }

han='[\p{Han}\p{Hiragana}\p{Katakana}]'
# Without the C.UTF-8 locale grep -P matches no Han character, so every message would pass.
printf '\xe6\x97\xa5\n' | grep -qP "$han" ||
  { echo "grep -P cannot find a Han character; is the C.UTF-8 locale installed?" >&2; exit 2; }

# git stripspace knows the comment prefix (core.commentChar, core.commentString) but not the scissors line,
# so the prefix is taken from it to find the scissors line here.
prefix=$(printf 'x\n' | git stripspace --comment-lines) || { echo "git stripspace failed" >&2; exit 2; }
comment=${prefix% x}
# git cuts at the scissors line only for git commit -v, which writes comment lines and then the diff below it;
# a scissors line typed into a -m or -F message is kept with the lines under it.
message=$(COMMENT=$comment SCISSORS="$comment ------------------------ >8 ------------------------" awk '
  { line[NR] = $0 }
  END {
    end = NR + 1
    for (i = 1; i <= NR && end > NR; i++) {
      if (line[i] != ENVIRON["SCISSORS"]) continue
      j = i + 1
      while (j <= NR && index(line[j], ENVIRON["COMMENT"]) == 1) j++
      if (j <= NR && index(line[j], "diff --git ") == 1) end = i
    }
    for (i = 1; i < end; i++) print line[i]
  }' "$file" | git stripspace --strip-comments) || { echo "reading the commit message failed" >&2; exit 2; }

found=$(printf '%s\n' "$message" | grep -P "$han")
case $? in
  0)
    echo "The commit message must be in English. These lines contain Han, Hiragana, or Katakana:" >&2
    printf '%s\n' "$found" >&2
    exit 1
    ;;
  1) exit 0 ;;
  *) echo "the search of the commit message did not run" >&2; exit 2 ;;
esac
