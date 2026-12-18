#!/usr/bin/env bash
# Evaluates and builds every example with the madori CLI in a temp directory, then requires PyYAML's
# safe_load (YAML 1.1, what the reference implementation reads) to read each output YAML as the same data
# as a YAML 1.2 reader. See scripts/pyyaml-compare.py for how numbers compare.
# Usage: PY=<python with PyYAML> bash scripts/check-pyyaml-roundtrip.sh
set -uo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD
PY=${PY:-.venv/bin/python3}
case "$PY" in /*) ;; *) PY=$ROOT/$PY ;; esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

npx tsx scripts/run-examples.ts "$tmp" || { echo "FAIL: the examples did not all run"; exit 1; }

cd "$tmp" || exit 1
outputs=(examples/build/*.yaml)
[ -f "${outputs[0]}" ] || { echo "FAIL: no outputs"; exit 1; }
"$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/yaml12-to-json.ts" "${outputs[@]}" > yaml12.json || exit 1
"$PY" -I "$ROOT/scripts/pyyaml-compare.py" yaml12.json
