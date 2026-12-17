#!/usr/bin/env bash
set -uo pipefail

cd "$(dirname "$0")/.."
PY=${PY:-.venv/bin/python3}

# git grep exits 1 on no match, so these gates pass on empty stdout instead of exit status.
# stderr passes through because npx prints notices there.
expect_empty() {
  local out
  out=$("$@")
  if [ -n "$out" ]; then
    printf '%s\n' "$out"
    return 1
  fi
}

gate_types() {
  local out rc
  out=$(npx tsc --noEmit)
  rc=$?
  [ -n "$out" ] && printf '%s\n' "$out"
  [ "$rc" -eq 0 ] && [ -z "$out" ]
}

gate_test() {
  mkdir -p .cache &&
    npx vitest run --reporter=json --outputFile=.cache/vitest.json &&
    node -e 'const r=require("./.cache/vitest.json");process.exit(r.numFailedTests===0&&r.numTotalTests>0?0:1)'
}

gate_spec_unchanged() {
  git diff --exit-code b6ef7b1 HEAD -- spec/ &&
    test -z "$(git status --porcelain --untracked-files=all -- spec/)"
}

layer_hits() {
  git grep --untracked -nE "(from|import\\(|require\\()\\s*['\"](node:|fs|path|crypto|process|os|url|module)" -- src/core
  git grep --untracked -nE '\b(process|Buffer|__dirname|require)\b' -- src/core
}

gate_layer() {
  expect_empty layer_hits
}

english_hits() {
  git grep -nP '[\p{Han}\p{Hiragana}\p{Katakana}]' -- . ':!spec' ':!conformance/fixtures' ':!conformance/cases' ':!src/core/generated'
  git grep -nE '/hom[e]/|Documents/mador[i]' -- . ':!spec'
}

gate_english() {
  expect_empty english_hits
}

gate_fixtures_fresh() {
  "$PY" conformance/export.py &&
    expect_empty git status --porcelain -- conformance/fixtures
}

gate_model_fresh() {
  "$PY" conformance/export_model.py &&
    expect_empty git status --porcelain -- src/core/generated
}

gates=(
  "G-MD-TYPES gate_types"
  "G-MD-TEST gate_test"
  "G-MD-SPEC-UNCHANGED gate_spec_unchanged"
  "G-MD-LAYER gate_layer"
  "G-MD-ENGLISH gate_english"
)
[ -f conformance/export.py ] && gates+=("G-MD-FIXTURES-FRESH gate_fixtures_fresh")
[ -f conformance/export_model.py ] && gates+=("G-MD-MODEL-FRESH gate_model_fresh")

failed=()
for entry in "${gates[@]}"; do
  name=${entry%% *}
  fn=${entry#* }
  echo "== $name"
  if "$fn"; then
    echo "PASS $name"
  else
    echo "FAIL $name"
    failed+=("$name")
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed gates: ${failed[*]}"
  exit 1
fi
echo "All gates passed."
