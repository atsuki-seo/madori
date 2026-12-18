#!/usr/bin/env bash
# G-MD-DETERMINISM (S45): evaluates and builds every example under two time zones and locales, and
# requires byte-identical outputs.
set -uo pipefail

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

status=0
TZ=UTC LANG=C LC_ALL=C npx tsx scripts/run-examples.ts "$tmp/a" || status=1
TZ=Asia/Tokyo LANG=ja_JP.UTF-8 LC_ALL=ja_JP.UTF-8 npx tsx scripts/run-examples.ts "$tmp/b" || status=1

files=0
for a in "$tmp"/a/examples/build/*; do
  name=${a##*/}
  b="$tmp/b/examples/build/$name"
  files=$((files + 1))
  if [ ! -f "$b" ]; then
    echo "MISSING build/$name in the second run"
    status=1
  elif cmp "$a" "$b"; then
    echo "same build/$name"
  else
    status=1
  fi
done
for b in "$tmp"/b/examples/build/*; do
  [ -f "$tmp/a/examples/build/${b##*/}" ] || { echo "MISSING build/${b##*/} in the first run"; status=1; }
done
[ "$files" -gt 0 ] || { echo "no outputs"; status=1; }
exit "$status"
