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

gate_runner_selftest() {
  bash scripts/test-conformance-runner.sh
}

# Report only until the adapters exist: it fails only when the runner cannot produce a report.
# Fixture kinds whose implementation is finished; the conformance gate fails on any failure in them.
# Extended at each phase gate until it becomes "all" (P5-G).
REQUIRED_KINDS="all"

gate_conformance_report() {
  mkdir -p .cache
  local status=0
  npx tsx scripts/conformance.ts --json --require "$REQUIRED_KINDS" > .cache/conformance.json || status=$?
  node -e '
      const r = require("./.cache/conformance.json");
      const keys = ["checked", "passed", "failed", "unimplemented", "divergences", "stale", "incomplete"];
      console.log(keys.map((k) => k + "=" + r[k]).join(" ") + " (required: '"$REQUIRED_KINDS"')");' || return 1
  return "$status"
}

gate_exact() {
  local hits
  hits=$(git grep --untracked -nE 'parseFloat|parseInt|Number\(|Math\.' -- src/core/num src/core/expr src/core/geom/exact.ts src/core/geom/box.ts src/core/geom/surd.ts src/core/geom/cover.ts || true)
  [ -z "$hits" ] || { echo "$hits"; return 1; }
}

gate_codes() {
  npx tsx scripts/check-codes.ts
}

gate_examples() {
  npx tsx scripts/compare-examples.ts
}

gate_determinism() {
  bash scripts/determinism.sh
}

gate_readme() {
  npx vitest run test/readme.test.ts
}

gate_pyyaml() {
  bash scripts/check-pyyaml-roundtrip.sh
}

gates=(
  "G-MD-TYPES gate_types"
  "G-MD-TEST gate_test"
  "G-MD-RUNNER-SELFTEST gate_runner_selftest"
  "G-MD-CONFORMANCE gate_conformance_report"
  "G-MD-CODES gate_codes"
  "G-MD-EXAMPLES gate_examples"
  "G-MD-DETERMINISM gate_determinism"
  "G-MD-PYYAML gate_pyyaml"
  "G-MD-SPEC-UNCHANGED gate_spec_unchanged"
  "G-MD-LAYER gate_layer"
  "G-MD-EXACT gate_exact"
  "G-MD-ENGLISH gate_english"
  "G-MD-README gate_readme"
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
