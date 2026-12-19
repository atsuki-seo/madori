#!/usr/bin/env bash
# Usage: bash scripts/gates.sh [<gate ID> ...]   runs the named gates in the order given, or every gate
#        bash scripts/gates.sh --except <gate ID> ...   runs every gate but the named ones, in the usual order
# An unknown or repeated ID, an --except after an ID, or an --except that leaves no gate exits 2 before any gate
# runs. scripts/test-gates.sh sources this file, so sourcing must not run the gates.
set -uo pipefail
export LC_ALL=C.UTF-8

PY=${PY:-.venv/bin/python3}

# For git grep: exit 1 (no match) passes; exit 0 prints the matches and fails; any other status means
# the search did not run, so it fails too. stderr passes through.
expect_no_match() {
  local out rc
  out=$("$@")
  rc=$?
  case $rc in
    1) return 0 ;;
    0) printf '%s\n' "$out" ;;
    *) [ -n "$out" ] && printf '%s\n' "$out"; echo "$1 $2 exited with status $rc" ;;
  esac
  return 1
}

# Fails when a path a grep gate searches holds no file, so a moved or deleted path cannot pass as clean.
expect_files() {
  local path count status=0
  for path in "$@"; do
    count=$(git ls-files --cached --others --exclude-standard -- "$path" | wc -l) || {
      echo "git ls-files failed for $path"
      status=1
      continue
    }
    [ "$count" -gt 0 ] || { echo "no files under $path"; status=1; }
  done
  return "$status"
}

expect_unchanged() {
  local out rc
  out=$(git status --porcelain --untracked-files=all -- "$1")
  rc=$?
  [ "$rc" -eq 0 ] || { echo "git status exited with status $rc"; return 1; }
  [ -z "$out" ] || { printf '%s\n' "$out"; return 1; }
}

# vitest counts a file that fails to load in numFailedTestSuites only, not in any test count.
vitest_report_ok() {
  node - "$@" <<'EOF'
const { readFileSync } = require("node:fs");
const { relative } = require("node:path");
const [report, ...files] = process.argv.slice(2);
const r = JSON.parse(readFileSync(report, "utf8"));
const problems = [];
for (const key of ["numFailedTests", "numPendingTests", "numTodoTests", "numFailedTestSuites"]) {
  if (r[key] !== 0) problems.push(`${key}=${r[key]}`);
}
if (!(r.numTotalTests > 0 && r.numPassedTests === r.numTotalTests)) {
  problems.push(`numPassedTests=${r.numPassedTests} numTotalTests=${r.numTotalTests}`);
}
const got = new Set(r.testResults.map((t) => relative(process.cwd(), t.name)));
const want = new Set(files);
const missing = [...want].filter((f) => !got.has(f));
const extra = [...got].filter((f) => !want.has(f));
if (missing.length > 0) problems.push(`not in the report: ${missing.join(", ")}`);
if (extra.length > 0) problems.push(`not asked for: ${extra.join(", ")}`);
for (const t of r.testResults) {
  if (t.status === "failed" && t.message) problems.push(`${relative(process.cwd(), t.name)}: ${t.message}`);
  for (const a of t.assertionResults) {
    if (a.status !== "failed") continue;
    const why = (a.failureMessages ?? []).join("\n").split("\n").slice(0, 12).map((l) => `    ${l}`).join("\n");
    problems.push(`failed: ${a.fullName}` + (why ? `\n${why}` : ""));
  }
}
console.log(`tests: ${r.numPassedTests} of ${r.numTotalTests} passed in ${got.size} files`);
for (const p of problems) console.log(p);
process.exit(problems.length === 0 ? 0 : 1);
EOF
}

vitest_gate() {
  local report=$1 rc
  shift
  # A report left by an earlier run must not be judged.
  mkdir -p "$(dirname "$report")" && rm -f "$report" || return 1
  npx vitest run --reporter=json --outputFile="$report" "$@"
  rc=$?
  vitest_report_ok "$report" "$@" && [ "$rc" -eq 0 ]
}

# Compares each kind's checked count with its tracked fixtures, so a deleted fixture of one kind cannot be
# hidden by an untracked one of another.
conformance_report_ok() {
  node --import tsx --input-type=module - "$1" <<'EOF'
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const { KINDS } = await import("./scripts/lib/fixtures.ts");
const r = JSON.parse(readFileSync(process.argv[2], "utf8"));
const keys = ["checked", "passed", "failed", "unimplemented", "divergences", "stale", "incomplete"];
console.log(keys.map((k) => `${k}=${r[k]}`).join(" "));
let listed;
try {
  listed = execFileSync("git", ["ls-files", "-z", "--", "conformance/fixtures/*/*.json"], { encoding: "utf8" });
} catch {
  console.log("git ls-files failed");
  process.exit(1);
}
const tracked = new Map();
for (const f of listed.split("\0").filter(Boolean)) {
  const kind = f.split("/")[2];
  tracked.set(kind, (tracked.get(kind) ?? 0) + 1);
}
const problems = [];
for (const kind of new Set([...KINDS, ...tracked.keys(), ...Object.keys(r.byKind ?? {})])) {
  const checked = r.byKind?.[kind]?.checked ?? 0;
  const want = tracked.get(kind) ?? 0;
  if (checked !== want) problems.push(`${kind}: checked=${checked} but git lists ${want} fixtures`);
}
const unchecked = KINDS.filter((k) => !(r.byKind?.[k]?.checked > 0));
if (unchecked.length > 0) problems.push(`no fixture checked for ${unchecked.join(", ")}`);
for (const p of problems) console.log(p);
process.exit(problems.length === 0 ? 0 : 1);
EOF
}

# tsc is called directly, not through npx, whose start-up alone took most of the commit hook's 2 s budget in
# CI; without node_modules it fails here instead of downloading.
gate_types() {
  local out rc
  [ -x node_modules/.bin/tsc ] || { echo "node_modules/.bin/tsc is missing: run npm ci"; return 1; }
  out=$(node_modules/.bin/tsc --noEmit)
  rc=$?
  [ -n "$out" ] && printf '%s\n' "$out"
  [ "$rc" -eq 0 ] && [ -z "$out" ]
}

gate_test() {
  local list
  list=$(git ls-files --cached --others --exclude-standard -- 'test/*.test.ts') || { echo "git ls-files failed"; return 1; }
  [ -n "$list" ] || { echo "no test files"; return 1; }
  local files
  mapfile -t files <<<"$list"
  vitest_gate .cache/vitest.json "${files[@]}"
}

gate_spec_unchanged() {
  git diff --exit-code b6ef7b1 HEAD -- spec/ && expect_unchanged spec/
}

gate_layer() {
  local status=0
  expect_files src/core || return 1
  expect_no_match git grep --untracked -nE "(from|import\\(|require\\()\\s*['\"](node:|fs|path|crypto|process|os|url|module)" -- src/core || status=1
  expect_no_match git grep --untracked -nE '\b(process|Buffer|__dirname|require)\b' -- src/core || status=1
  return "$status"
}

gate_exact() {
  local paths=(src/core/num src/core/expr src/core/geom/exact.ts src/core/geom/box.ts src/core/geom/surd.ts src/core/geom/cover.ts)
  expect_files "${paths[@]}" || return 1
  expect_no_match git grep --untracked -nE 'parseFloat|parseInt|Number\(|Math\.' -- "${paths[@]}"
}

# Japanese text is expected only in spec/, conformance/fixtures/, and the JSON generated from spec/.
gate_english() {
  local han='[\p{Han}\p{Hiragana}\p{Katakana}]' probe rc status=0
  # Without the C.UTF-8 locale git grep -P matches no Han character, so every file would pass. That breaks the
  # whole run, as an unknown gate ID does, so it exits 2.
  probe=$(mktemp -d) || return 1
  printf '\xe6\x97\xa5\n' > "$probe/probe"
  git -C "$probe" grep --no-index -qP "$han" -- probe
  rc=$?
  rm -rf "$probe"
  case $rc in
    0) ;;
    1) echo "git grep -P cannot find a Han character; is the C.UTF-8 locale installed?"; exit 2 ;;
    *) echo "the probe git grep exited with status $rc"; return 1 ;;
  esac
  expect_no_match git grep --untracked -nP "$han" -- . ':!spec' ':!conformance/fixtures' \
    ':!src/core/generated/model.json' ':!src/core/generated/rules.json' \
    ':!src/core/generated/ruleset-jp-fair-display.json' ':!src/core/generated/schemas.json' || status=1
  expect_no_match git grep --untracked -nE '/hom[e]/|Documents/mador[i]' -- . ':!spec' || status=1
  return "$status"
}

gate_fixtures_fresh() {
  "$PY" conformance/export.py && expect_unchanged conformance/fixtures
}

gate_model_fresh() {
  "$PY" conformance/export_model.py && expect_unchanged src/core/generated
}

gate_runner_selftest() {
  bash scripts/test-conformance-runner.sh
}

gate_gates_selftest() {
  bash scripts/test-gates.sh
}

gate_conformance_report() {
  local status=0
  mkdir -p .cache && rm -f .cache/conformance.json || return 1
  npx tsx scripts/conformance.ts --json --require > .cache/conformance.json || status=$?
  conformance_report_ok .cache/conformance.json || return 1
  return "$status"
}

gate_codes() {
  npx tsx scripts/check-codes.ts
}

gate_exports() {
  npx tsx scripts/check-exports.ts
}

# Node strips the types itself; tsx would leave its cache and IPC directories in TMPDIR at commit time.
gate_import_order() {
  node scripts/check-layers.ts
}

gate_examples() {
  npx tsx scripts/compare-examples.ts
}

gate_determinism() {
  bash scripts/determinism.sh
}

gate_pyyaml() {
  bash scripts/check-pyyaml-roundtrip.sh
}

GATES=(
  "G-MD-TYPES gate_types"
  "G-MD-TEST gate_test"
  "G-MD-RUNNER-SELFTEST gate_runner_selftest"
  "G-MD-GATES-SELFTEST gate_gates_selftest"
  "G-MD-CONFORMANCE gate_conformance_report"
  "G-MD-CODES gate_codes"
  "G-MD-EXPORTS gate_exports"
  "G-MD-IMPORT-ORDER gate_import_order"
  "G-MD-EXAMPLES gate_examples"
  "G-MD-DETERMINISM gate_determinism"
  "G-MD-PYYAML gate_pyyaml"
  "G-MD-SPEC-UNCHANGED gate_spec_unchanged"
  "G-MD-LAYER gate_layer"
  "G-MD-EXACT gate_exact"
  "G-MD-ENGLISH gate_english"
  "G-MD-FIXTURES-FRESH gate_fixtures_fresh"
  "G-MD-MODEL-FRESH gate_model_fresh"
)

select_gates() {
  local id entry found seen=" " except=
  if [ $# -eq 0 ]; then
    printf '%s\n' "${GATES[@]}"
    return 0
  fi
  if [ "$1" = --except ]; then
    except=1
    shift
    [ $# -gt 0 ] || { echo "--except needs at least one gate ID" >&2; return 2; }
  fi
  for id in "$@"; do
    case $seen in *" $id "*) echo "gate named twice: $id" >&2; return 2 ;; esac
    seen+="$id "
    found=
    for entry in "${GATES[@]}"; do
      [ "${entry%% *}" = "$id" ] && found=$entry
    done
    [ -n "$found" ] || { echo "unknown gate: $id (known: ${GATES[*]%% *})" >&2; return 2; }
    [ -n "$except" ] || printf '%s\n' "$found"
  done
  [ -n "$except" ] || return 0
  found=
  for entry in "${GATES[@]}"; do
    case $seen in *" ${entry%% *} "*) ;; *) printf '%s\n' "$entry"; found=1 ;; esac
  done
  [ -n "$found" ] || { echo "--except leaves no gate to run" >&2; return 2; }
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2
  local list selected entry name fn failed=()
  list=$(select_gates "$@") || exit 2
  mapfile -t selected <<<"$list"
  for entry in "${selected[@]}"; do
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
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
