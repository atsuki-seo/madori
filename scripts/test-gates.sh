#!/usr/bin/env bash
# G-MD-GATES-SELFTEST: breaks one input at a time in a throwaway copy of the working tree, expects the gate
# that checks it to fail, and expects the gate to pass on the unbroken copy. The copy is a clone with the
# working tree's files (uncommitted changes included) committed on top, so the gates.sh under test is the
# one being edited. Full test and conformance runs stay in their own gates; here they run on a copy cut
# down to a few files.
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd -P)
TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
COPY=$TMP/repo
touch "$TMP/start"
finished=0
# An exit before the last check must not pass as a run with every case done.
on_exit() {
  local rc=$?
  rm -rf "$TMP"
  if [ "$finished" != 1 ] && [ "$rc" -eq 0 ]; then
    echo "FAIL the self-test stopped before its last check"
    exit 1
  fi
}
trap on_exit EXIT

# user.useConfigOnly stops git from making up an identity from the user and host names.
export HOME=$TMP/home GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.useConfigOnly GIT_CONFIG_VALUE_0=true
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL
export npm_config_offline=true npm_config_update_notifier=false
mkdir "$HOME"

# Japanese text, written as bytes so that this file passes G-MD-ENGLISH.
JA=$(printf '\xe6\x97\xa5\xe6\x9c\xac\xe8\xaa\x9e')
passed=0
failed=0
covered=()

record() {
  if [ "$2" = 1 ]; then
    echo "ok $1"
    passed=$((passed + 1))
    covered+=("${1%% *}")
  else
    echo "FAIL $1"
    printf '%s\n' "$3" | tail -n 15 | sed 's/^/    /'
    failed=$((failed + 1))
  fi
}

setup_failed() {
  echo "FAIL setup: $1"
  exit 1
}

snapshot() {
  git -C "$ROOT" status --porcelain --untracked-files=all
  git -C "$ROOT" status --porcelain --ignored
  git -C "$ROOT" diff HEAD --binary | sha256sum
  git -C "$ROOT" ls-files -z --others --exclude-standard | (cd "$ROOT" && xargs -0 -r sha256sum)
  [ ! -d "$ROOT/.cache" ] || find "$ROOT/.cache" -type f -printf '%P %s %T@\n' | sort
}

copy_git() {
  git -C "$COPY" -c user.name=gates-selftest -c user.email=gates-selftest@invalid -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null "$@"
}

restore() {
  copy_git reset -q --hard "${1:-base}" && copy_git clean -fdq || setup_failed "restoring the copy"
}

# gate_case <name> pass|fail <gate ID> [<text the output must contain>]
# Variables assigned before the call (GIT_DIR=..., PATH=...) reach the gate.
gate_case() {
  local name=$1 want=$2 id=$3 text=${4:-} out rc ok=1
  out=$(cd "$COPY" && bash scripts/gates.sh "$id" 2>&1)
  rc=$?
  if [ "$want" = pass ]; then
    { [ "$rc" -eq 0 ] && grep -qxF "PASS $id" <<<"$out"; } || ok=0
  else
    { [ "$rc" -eq 1 ] && grep -qxF "FAIL $id" <<<"$out"; } || ok=0
  fi
  [ -z "$text" ] || grep -qF -- "$text" <<<"$out" || ok=0
  record "$name" "$ok" "exit $rc"$'\n'"$out"
}

# selection_case <name> <want exit> <expected "== " lines, space-separated> <gate ID>...
selection_case() {
  local name=$1 want=$2 lines=$3 out rc ran
  shift 3
  out=$(cd "$COPY" && bash scripts/gates.sh "$@" 2>&1)
  rc=$?
  ran=$(grep '^== ' <<<"$out" | sed 's/^== //' | paste -sd' ')
  { [ "$rc" -eq "$want" ] && [ "$ran" = "$lines" ]; }
  record "$name" "$([ $? -eq 0 ] && echo 1 || echo 0)" "exit $rc, ran: $ran"$'\n'"$out"
}

# write_report <file> <JavaScript that changes the report r>
# Writes a passing vitest report for test/smoke.test.ts and test/second.test.ts of the copy.
write_report() {
  node - "$1" "$COPY" "$2" <<'EOF' || setup_failed "writing a report"
const [file, copy, change] = process.argv.slice(2);
const r = {
  numTotalTestSuites: 2, numPassedTestSuites: 2, numFailedTestSuites: 0, numPendingTestSuites: 0,
  numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
  success: true,
  testResults: ["smoke", "second"].map((n) => ({
    name: `${copy}/test/${n}.test.ts`,
    status: "passed",
    message: "",
    assertionResults: [{ fullName: n, status: "passed" }],
  })),
};
new Function("r", change)(r);
require("fs").writeFileSync(file, JSON.stringify(r));
EOF
}

# report_case <name> pass|fail <JavaScript that changes the report r> [<text the output must contain>]
report_case() {
  local name=$1 want=$2 change=$3 text=${4:-} out rc ok=1
  write_report "$TMP/report.json" "$change"
  out=$(cd "$COPY" && bash -c 'source scripts/gates.sh && vitest_report_ok "$@"' _ "$TMP/report.json" \
    test/smoke.test.ts test/second.test.ts 2>&1)
  rc=$?
  if [ "$want" = pass ]; then [ "$rc" -eq 0 ] || ok=0; else [ "$rc" -eq 1 ] || ok=0; fi
  [ -z "$text" ] || grep -qF -- "$text" <<<"$out" || ok=0
  record "$name" "$ok" "exit $rc"$'\n'"$out"
}

# A git that exits 128 when an argument contains $SHIM_MATCH, so one git grep of a gate fails while the
# others run.
make_git_shim() {
  mkdir -p "$TMP/shim" || return 1
  cat > "$TMP/shim/git" <<EOF
#!/usr/bin/env bash
for a in "\$@"; do
  case \$a in *"\$SHIM_MATCH"*) echo "shim: git fails" >&2; exit 128 ;; esac
done
exec $(command -v git) "\$@"
EOF
  chmod +x "$TMP/shim/git"
}

# An npx that copies $FAKE_REPORT (if set) to the --outputFile it is given and exits $FAKE_STATUS.
make_npx_fake() {
  mkdir -p "$TMP/npx" || return 1
  cat > "$TMP/npx/npx" <<'EOF'
#!/usr/bin/env bash
for a in "$@"; do
  case $a in --outputFile=*) out=${a#--outputFile=} ;; esac
done
[ -z "${FAKE_REPORT:-}" ] || cp "$FAKE_REPORT" "$out" || exit 99
exit "${FAKE_STATUS:-0}"
EOF
  chmod +x "$TMP/npx/npx"
}

before=$(snapshot) || setup_failed "reading the working tree"

git clone -q --no-checkout "$ROOT" "$COPY" && copy_git reset -q || setup_failed "cloning"
git -C "$ROOT" ls-files -z --cached --others --exclude-standard |
  while IFS= read -r -d '' f; do [ -e "$ROOT/$f" ] || [ -L "$ROOT/$f" ] && printf '%s\0' "$f"; done |
  tar -C "$ROOT" --null -T - -cf - | tar -C "$COPY" -xf - || setup_failed "copying the working tree"
# node_modules is a directory of links to the packages, not one link, so that the caches vite and vitest
# keep in node_modules/.* (.vite, .vitest-cache, ...) are written inside the copy.
modules=$(cd "$ROOT/node_modules" && pwd -P) || setup_failed "finding node_modules"
mkdir "$COPY/node_modules" &&
  find "$modules" -mindepth 1 -maxdepth 1 \( ! -name '.*' -o -name .bin -o -name .package-lock.json \) \
    -exec ln -s {} "$COPY/node_modules/" \; &&
  ln -s "$(cd "$ROOT/.venv" && pwd -P)" "$COPY/.venv" || setup_failed "linking node_modules and .venv"
# The copy's own self-test must never run: it would recurse. If a case calls it, it leaves a mark.
printf '#!/usr/bin/env bash\ntouch "%s/recursed"\nexit 1\n' "$TMP" > "$COPY/scripts/test-gates.sh"
copy_git add -A && copy_git commit -q -m base && copy_git tag base || setup_failed "committing the copy"
make_git_shim && make_npx_fake || setup_failed "the git shim and the npx fake"

# A second state with one fixture per kind (none of them a divergence) and two small test files.
(
  cd "$COPY" || exit 1
  node - <<'EOF' || exit 1
const fs = require("fs");
const listed = new Set([...fs.readFileSync("conformance/divergences.yaml", "utf8").matchAll(/^- case: (\S+)/gm)].map((m) => m[1]));
const drop = [];
for (const kind of fs.readdirSync("conformance/fixtures").sort()) {
  const files = fs.readdirSync(`conformance/fixtures/${kind}`).sort();
  const keep = files.find((f) => !listed.has(`${kind}/${f}`));
  if (keep === undefined) throw new Error(`no fixture to keep for ${kind}`);
  for (const f of files) if (f !== keep) drop.push(`conformance/fixtures/${kind}/${f}`);
}
for (const f of fs.readdirSync("test")) if (f.endsWith(".test.ts") && f !== "smoke.test.ts") drop.push(`test/${f}`);
fs.writeFileSync(".cache-drop", drop.join("\0"));
EOF
  copy_git rm -q --pathspec-from-file=.cache-drop --pathspec-file-nul && rm .cache-drop &&
    printf '[]\n' > conformance/divergences.yaml &&
    printf 'import { expect, it } from "vitest";\n\nit("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n' \
      > test/second.test.ts &&
    copy_git add -A && copy_git commit -q -m small && copy_git tag small
) || setup_failed "the small copy"
restore base

cmp -s "$ROOT/scripts/gates.sh" "$COPY/scripts/gates.sh"
record "S29 the copy runs the working tree's scripts/gates.sh" "$([ $? -eq 0 ] && echo 1 || echo 0)" "differs"
[ "${npm_config_offline:-}" = true ] && [ "$GIT_CONFIG_GLOBAL" = /dev/null ] && [ "$HOME" = "$TMP/home" ] &&
  [ -z "$(git -C "$COPY" config user.name)" ]
record "S30 the self-test exports npm's offline mode, no global git config, and a HOME of its own" \
  "$([ $? -eq 0 ] && echo 1 || echo 0)" ""
out=$(git -C "$COPY" -c commit.gpgsign=false commit -q --allow-empty -m probe 2>&1)
rc=$?
[ "$rc" -ne 0 ] && [ "$(git -C "$COPY" rev-parse HEAD)" = "$(git -C "$COPY" rev-parse base)" ]
record "S30 a commit in the copy without -c user.* fails: there is no git identity" \
  "$([ $? -eq 0 ] && echo 1 || echo 0)" "exit $rc"$'\n'"$out"
restore

gate_case "S2 G-MD-LAYER passes on the unbroken copy" pass G-MD-LAYER
gate_case "S2 G-MD-EXACT passes on the unbroken copy" pass G-MD-EXACT
gate_case "S16 G-MD-ENGLISH passes on the unbroken copy" pass G-MD-ENGLISH
GIT_DIR=/nonexistent gate_case "S26 G-MD-LAYER fails when git ls-files cannot run" fail G-MD-LAYER \
  "git ls-files failed"
GIT_DIR=/nonexistent gate_case "S26 G-MD-EXACT fails when git ls-files cannot run" fail G-MD-EXACT \
  "git ls-files failed"
PATH=$TMP/shim:$PATH SHIM_MATCH='node:' gate_case "S1 G-MD-LAYER fails when only its first git grep fails" fail \
  G-MD-LAYER "exited with status 128"
PATH=$TMP/shim:$PATH SHIM_MATCH='__dirname' gate_case "S1 G-MD-LAYER fails when only its second git grep fails" \
  fail G-MD-LAYER "exited with status 128"
PATH=$TMP/shim:$PATH SHIM_MATCH='parseFloat' gate_case "S1 G-MD-EXACT fails when its git grep fails" fail G-MD-EXACT \
  "exited with status 128"
PATH=$TMP/shim:$PATH SHIM_MATCH='\p{Han}' gate_case "S1 G-MD-ENGLISH fails when only its first git grep fails" \
  fail G-MD-ENGLISH "exited with status 128"
PATH=$TMP/shim:$PATH SHIM_MATCH='mador[i]' gate_case "S1 G-MD-ENGLISH fails when only its second git grep fails" \
  fail G-MD-ENGLISH "exited with status 128"

layer_file=$(cd "$COPY" && git ls-files 'src/core/*.ts' | head -n 1)
printf 'import { readFileSync } from "node:fs";\n' >> "$COPY/$layer_file"
gate_case "S2 G-MD-LAYER fails on a node import in $layer_file and prints it" fail G-MD-LAYER "$layer_file:"
restore
printf 'export const x = process.env;\n' >> "$COPY/$layer_file"
gate_case "S2 G-MD-LAYER fails on process. in $layer_file and prints it" fail G-MD-LAYER "$layer_file:"
restore
exact_file=$(cd "$COPY" && git ls-files 'src/core/num/*.ts' | head -n 1)
printf 'export const x = Math.floor(1);\n' >> "$COPY/$exact_file"
gate_case "S3 S2 G-MD-EXACT fails on Math. in $exact_file and prints it" fail G-MD-EXACT "$exact_file:"
restore
printf '%s\n' "$JA" >> "$COPY/scripts/adapters/README.md"
gate_case "S2 G-MD-ENGLISH fails on Japanese in a tracked file and prints it" fail G-MD-ENGLISH \
  "scripts/adapters/README.md:"
restore
printf '%s\n' "/hom""e/someone/x" >> "$COPY/scripts/adapters/README.md"
gate_case "S2 G-MD-ENGLISH fails on a home path in a tracked file" fail G-MD-ENGLISH "scripts/adapters/README.md:"
restore

printf '%s\n' "$JA" > "$COPY/notes.md"
gate_case "S14 G-MD-ENGLISH fails on Japanese in an untracked file" fail G-MD-ENGLISH "notes.md:"
restore
printf '%s\n' "/hom""e/someone/x" > "$COPY/notes.md"
gate_case "S14 G-MD-ENGLISH fails on a home path in an untracked file" fail G-MD-ENGLISH "notes.md:"
restore
cases_file=$(cd "$COPY" && git ls-files 'conformance/cases/*' | head -n 1)
printf '# %s\n' "$JA" >> "$COPY/$cases_file"
gate_case "S15 G-MD-ENGLISH fails on Japanese in $cases_file" fail G-MD-ENGLISH "$cases_file:"
restore
printf '%s\n' "$JA" >> "$COPY/src/core/generated/README.md"
gate_case "S15 G-MD-ENGLISH fails on Japanese in src/core/generated/README.md" fail G-MD-ENGLISH \
  "src/core/generated/README.md:"
restore

copy_git rm -q src/core/geom/cover.ts
gate_case "S26 G-MD-EXACT fails when one of its paths holds no file" fail G-MD-EXACT \
  "no files under src/core/geom/cover.ts"
restore
copy_git rm -q -r src/core
gate_case "S26 G-MD-LAYER fails when src/core holds no file" fail G-MD-LAYER "no files under src/core"
restore

gate_case "LO-S7 G-MD-IMPORT-ORDER passes on the unbroken copy" pass G-MD-IMPORT-ORDER
printf 'import type { Issue } from "../validate/issue.ts";\n' >> "$COPY/src/core/data/index.ts"
gate_case "LO-S7 G-MD-IMPORT-ORDER fails on an upward import and prints it" fail G-MD-IMPORT-ORDER \
  "src/core/data/index.ts -> src/core/validate/issue.ts"
restore
printf 'export * from "../num/rational.ts";\n' >> "$COPY/src/core/data/index.ts"
gate_case "LO-S7 G-MD-IMPORT-ORDER fails on an import form it cannot read" fail G-MD-IMPORT-ORDER \
  "src/core/data/index.ts: cannot read: export *"
restore

# export.py takes most of a minute, so its cases use a stand-in.
gate_case "S4 G-MD-MODEL-FRESH passes on the unbroken copy" pass G-MD-MODEL-FRESH
GIT_DIR=/nonexistent gate_case "S4 G-MD-MODEL-FRESH fails when git status cannot run" fail G-MD-MODEL-FRESH \
  "git status exited"
sed -i '0,/text: /s/text: /text: changed /' "$COPY/spec/definitions/rules.yaml"
gate_case "S4 G-MD-MODEL-FRESH fails when the export changes rules.json" fail G-MD-MODEL-FRESH \
  "src/core/generated/rules.json"
restore
sed -i '0,/stage: validate/s/stage: validate/stage: schema/' "$COPY/spec/definitions/rules.yaml"
gate_case "S4 G-MD-MODEL-FRESH fails when a rule's stage changes rule-codes.ts" fail G-MD-MODEL-FRESH \
  "src/core/generated/rule-codes.ts"
restore
# export_stop_case <name> <message of the export>: the export stops before it writes any output.
export_stop_case() {
  gate_case "$1" fail G-MD-MODEL-FRESH "$2"
  local out
  out=$(copy_git status --porcelain --untracked-files=all -- src/core/generated)
  record "$1, and writes nothing" "$([ $? -eq 0 ] && [ -z "$out" ] && echo 1 || echo 0)" "$out"
  restore
}
sed -i '/{code: DRV-05,/p' "$COPY/spec/definitions/rules.yaml"
export_stop_case "RC-S10 G-MD-MODEL-FRESH fails on a code listed twice in one stage" \
  "rules.yaml: code DRV-05 is listed twice"
sed -i 's/{code: DRV-05, stage: derive/{code: EVL-01, stage: derive/' "$COPY/spec/definitions/rules.yaml"
export_stop_case "RC-S10 G-MD-MODEL-FRESH fails on a code listed in two stages" \
  "rules.yaml: code EVL-01 is listed twice"
sed -i 's/{code: DRV-05, stage: derive, severity: warning/{code: DRV-05, stage: derive, severity: warn/' \
  "$COPY/spec/definitions/rules.yaml"
export_stop_case "RC-S10 G-MD-MODEL-FRESH fails on a misspelled severity" \
  "rules.yaml: unknown severity warn of DRV-05"
rm "$COPY/conformance/export_model.py"
gate_case "S5 G-MD-MODEL-FRESH fails when its export script is missing" fail G-MD-MODEL-FRESH
restore
printf 'pass\n' > "$COPY/conformance/export.py"
gate_case "S4 G-MD-FIXTURES-FRESH passes with an export that changes nothing" pass G-MD-FIXTURES-FRESH
GIT_DIR=/nonexistent gate_case "S4 G-MD-FIXTURES-FRESH fails when git status cannot run" fail \
  G-MD-FIXTURES-FRESH "git status exited"
fixture=$(cd "$COPY" && git ls-files 'conformance/fixtures/expr/*' | head -n 1)
printf 'open("%s", "a").write(" ")\n' "$fixture" > "$COPY/conformance/export.py"
gate_case "S4 G-MD-FIXTURES-FRESH fails when the export changes a fixture" fail G-MD-FIXTURES-FRESH "$fixture"
restore
rm "$COPY/conformance/export.py"
gate_case "S5 G-MD-FIXTURES-FRESH fails when its export script is missing" fail G-MD-FIXTURES-FRESH
restore

gate_case "S25 G-MD-SPEC-UNCHANGED passes on the unbroken copy" pass G-MD-SPEC-UNCHANGED
printf 'broken' > "$TMP/broken-index"
GIT_INDEX_FILE=$TMP/broken-index gate_case "S25 G-MD-SPEC-UNCHANGED fails when git status cannot run" fail \
  G-MD-SPEC-UNCHANGED "git status exited"
printf 'x\n' > "$COPY/spec/added.txt"
gate_case "S25 G-MD-SPEC-UNCHANGED fails on an untracked file in spec/" fail G-MD-SPEC-UNCHANGED "spec/added.txt"
restore
printf 'x\n' > "$COPY/spec/committed.txt"
copy_git add spec/committed.txt && copy_git commit -q -m "change spec" || setup_failed "committing under spec/"
gate_case "S34 G-MD-SPEC-UNCHANGED fails on a committed change under spec/" fail G-MD-SPEC-UNCHANGED \
  "spec/committed.txt"
restore base

report_case "S6 S7 S8 a clean written report passes" pass ""
report_case "S6 a skipped test fails the report" fail "r.numPendingTests = 1; r.numTotalTests = 3" "numPendingTests=1"
report_case "S6 a todo test fails the report" fail "r.numTodoTests = 1; r.numTotalTests = 3" "numTodoTests=1"
report_case "S6 a failed test fails the report" fail "r.numFailedTests = 1; r.numPassedTests = 1" "numFailedTests=1"
report_case "S7 a file missing from the report fails it" fail "r.testResults.pop()" \
  "not in the report: test/second.test.ts"
report_case "S7 a file that did not load fails the report" fail \
  "r.numFailedTestSuites = 1; r.testResults[1].status = 'failed'; r.testResults[1].message = 'boom'" "boom"
report_case "S8 a report with no tests fails" fail "r.numTotalTests = 0; r.numPassedTests = 0" "numTotalTests=0"
report_case "S8 fewer passed than total fails the report" fail "r.numPassedTests = 1" "numPassedTests=1"
report_case "S8 a report without the count fields fails" fail "delete r.numPassedTests; delete r.numPendingTests"
report_case "S36 a file the run was not asked for fails the report" fail \
  "r.testResults.push({ ...r.testResults[0], name: r.testResults[0].name.replace('smoke', 'third') })" \
  "not asked for: test/third.test.ts"
report_case "S36 a failed suite with no failed test fails the report" fail "r.numFailedTestSuites = 1" \
  "numFailedTestSuites=1"

restore small
gate_case "S6 S7 S8 G-MD-TEST passes on a real report of the small copy" pass G-MD-TEST "tests: 3 of 3 passed in 2 files"
sed -i 's/^it(/it.skip(/' "$COPY/test/second.test.ts"
gate_case "S6 G-MD-TEST fails on a skipped test" fail G-MD-TEST "numPendingTests=1"
restore small
printf 'it.todo("later");\n' >> "$COPY/test/second.test.ts"
gate_case "S6 G-MD-TEST fails on a todo test" fail G-MD-TEST "numTodoTests=1"
restore small
rm "$COPY/test/second.test.ts"
gate_case "S7 G-MD-TEST fails when a tracked test file is deleted" fail G-MD-TEST \
  "not in the report: test/second.test.ts"
restore small
sed -i 's|include: \[.*\]|include: ["test/smoke.test.ts"]|' "$COPY/vitest.config.ts"
gate_case "S7 G-MD-TEST fails when a test file is not loaded" fail G-MD-TEST "not in the report: test/second.test.ts"
restore small
sed -i '1i throw new Error("load failure");' "$COPY/test/second.test.ts"
gate_case "S7 G-MD-TEST fails when a test file throws on load" fail G-MD-TEST "load failure"
restore small
printf 'import { it } from "vitest";\n\nit.skip("untracked", () => {});\n' > "$COPY/test/third.test.ts"
gate_case "S7 G-MD-TEST runs untracked test files too" fail G-MD-TEST "numPendingTests=1"
restore small
write_report "$TMP/passing.json" ""
PATH=$TMP/npx:$PATH FAKE_REPORT=$TMP/passing.json FAKE_STATUS=0 gate_case \
  "S36 G-MD-TEST passes with an npx that writes a passing report and exits 0" pass G-MD-TEST
PATH=$TMP/npx:$PATH FAKE_REPORT=$TMP/passing.json FAKE_STATUS=1 gate_case \
  "S36 G-MD-TEST fails when vitest exits 1 after writing a passing report" fail G-MD-TEST "tests: 2 of 2 passed"
mkdir -p "$COPY/.cache" && cp "$TMP/passing.json" "$COPY/.cache/vitest.json" || setup_failed "placing a report"
PATH=$TMP/npx:$PATH FAKE_STATUS=0 gate_case "S36 G-MD-TEST does not judge a report left by an earlier run" fail \
  G-MD-TEST "ENOENT"
rm -rf "$COPY/.cache"

gate_case "S10 S11 G-MD-CONFORMANCE passes on the small copy" pass G-MD-CONFORMANCE
area=$(cd "$COPY" && git ls-files 'conformance/fixtures/geom_area/*')
rm "$COPY/$area"
gate_case "S10 G-MD-CONFORMANCE fails when a tracked fixture is deleted" fail G-MD-CONFORMANCE \
  "geom_area: checked=0 but git lists 1 fixtures"
restore small
# Two tracked expr fixtures, one deleted, and one untracked to_json fixture: the totals match, the kinds do not.
expr_fixture=$(cd "$COPY" && git ls-files 'conformance/fixtures/expr/*')
to_json_fixture=$(cd "$COPY" && git ls-files 'conformance/fixtures/to_json/*')
extra_expr=$(cd "$COPY" && git ls-tree --name-only base conformance/fixtures/expr/ |
  grep -vxFf <(git show base:conformance/divergences.yaml | sed -n 's|^- case: |conformance/fixtures/|p') |
  grep -vxF "$expr_fixture" | head -n 1)
copy_git checkout -q base -- "$extra_expr" && rm "$COPY/$expr_fixture" &&
  cp "$COPY/$to_json_fixture" "$COPY/conformance/fixtures/to_json/untracked.json" || setup_failed "swapping fixtures"
gate_case "S10 G-MD-CONFORMANCE fails when a deleted fixture of one kind meets an untracked one of another" fail \
  G-MD-CONFORMANCE "to_json: checked=2 but git lists 1 fixtures"
restore small
# JSON.parse keeps the last of two equal keys, so a second "expect" appended to the fixture replaces the first.
node -e 'const fs = require("fs"), f = process.argv[1];
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/\}\s*$/,
    `, "expect": {"error": {"kind": "eval", "code": "SELFTEST", "path": [], "message": ""}}}`));' \
  "$COPY/$expr_fixture"
gate_case "S32 G-MD-CONFORMANCE fails when a fixture no longer matches" fail G-MD-CONFORMANCE "failed=1"
restore small
gate_case "S33 G-MD-CODES fails on the small copy, whose fixtures never emit most codes" fail G-MD-CODES \
  "never emitted:"
restore small
copy_git rm -q "$area"
gate_case "S11 G-MD-CONFORMANCE fails when a kind has no fixture" fail G-MD-CONFORMANCE \
  "no fixture checked for geom_area"
restore base

gate_case "S13 G-MD-CODES passes on the unbroken copy" pass G-MD-CODES
printf '[]\n' > "$COPY/src/core/generated/rules.json"
gate_case "S13 G-MD-CODES fails when rules.json is empty" fail G-MD-CODES "rules.json lists no codes"
printf '[]\n' > "$COPY/spec/definitions/rules.yaml"
gate_case "S13 G-MD-CODES fails when both lists are empty" fail G-MD-CODES "rules.yaml lists no codes"
restore
node -e 'const fs = require("fs"), f = process.argv[1], r = JSON.parse(fs.readFileSync(f, "utf8"));
  fs.writeFileSync(f, JSON.stringify(r.slice(1)));' "$COPY/src/core/generated/rules.json"
gate_case "S13 G-MD-CODES fails when rules.json lacks a code of rules.yaml" fail G-MD-CODES "missing from rules.json"
restore
# EVL-01 is emitted by the fixtures, so only the extra-code check can fail the gate.
sed -i '/^- {code: EVL-01,/d' "$COPY/spec/definitions/rules.yaml"
gate_case "S33 G-MD-CODES fails when rules.json has a code that rules.yaml lacks" fail G-MD-CODES \
  "not in rules.yaml: EVL-01"
restore

restore small
copy_git checkout -q base -- test/readme.test.ts || setup_failed "restoring test/readme.test.ts"
gate_case "S9 G-MD-TEST passes on the small copy with test/readme.test.ts" pass G-MD-TEST "in 3 files"
sed -i 's/^describe("README/describe.skip("README/' "$COPY/test/readme.test.ts"
gate_case "CT-S13 S9 G-MD-TEST fails when the tests of test/readme.test.ts are skipped" fail G-MD-TEST \
  "numPendingTests="
restore base

rm "$COPY"/spec/examples/build/*
gate_case "S27 G-MD-EXAMPLES fails with no example file to compare" fail G-MD-EXAMPLES "holds no files to compare"
restore

rm -r "$COPY/conformance/fixtures/geom_area"
out=$(cd "$COPY" && bash scripts/test-conformance-runner.sh 2>&1)
rc=$?
{ [ "$rc" -eq 1 ] && grep -qF "FAIL setup" <<<"$out"; }
record "S28 the runner self-test fails when a kind's fixtures are missing" "$([ $? -eq 0 ] && echo 1 || echo 0)" \
  "exit $rc"$'\n'"$out"
restore
rm "$COPY"/conformance/fixtures/render/*
out=$(cd "$COPY" && bash scripts/test-conformance-runner.sh 2>&1)
rc=$?
{ [ "$rc" -eq 1 ] && grep -qF "no render fixture to copy" <<<"$out"; }
record "S28 the runner self-test fails when its oracle lacks a kind" "$([ $? -eq 0 ] && echo 1 || echo 0)" \
  "exit $rc"$'\n'"$out"
restore

selection_case "S17 one ID runs only that gate" 0 "G-MD-LAYER" G-MD-LAYER
selection_case "S17 two IDs run in the order given" 0 "G-MD-EXACT G-MD-LAYER" G-MD-EXACT G-MD-LAYER
selection_case "S17 two IDs run in the order given, reversed" 0 "G-MD-LAYER G-MD-EXACT" G-MD-LAYER G-MD-EXACT
selection_case "S17 an unknown ID exits 2 and runs nothing" 2 "" G-MD-NO-SUCH
selection_case "S17 a known and an unknown ID exit 2 and run nothing" 2 "" G-MD-LAYER G-MD-NO-SUCH
selection_case "S37 a repeated ID exits 2 and runs nothing" 2 "" G-MD-LAYER G-MD-EXACT G-MD-LAYER

ids=$(cd "$COPY" && bash -c 'source scripts/gates.sh && printf "%s\n" "${GATES[@]%% *}"' | paste -sd' ')
want="G-MD-TYPES G-MD-TEST G-MD-RUNNER-SELFTEST G-MD-GATES-SELFTEST G-MD-CONFORMANCE G-MD-CODES G-MD-EXPORTS \
G-MD-IMPORT-ORDER G-MD-EXAMPLES G-MD-DETERMINISM G-MD-PYYAML G-MD-SPEC-UNCHANGED G-MD-LAYER G-MD-EXACT G-MD-ENGLISH \
G-MD-FIXTURES-FRESH G-MD-MODEL-FRESH"
[ "$ids" = "$want" ]
record "S20 S5 the full run lists all 17 gates, the freshness gates and G-MD-GATES-SELFTEST included" \
  "$([ $? -eq 0 ] && echo 1 || echo 0)" "$ids"

read -ra all_ids <<<"$want"
listed=$(cd "$COPY" && bash -c 'source scripts/gates.sh && select_gates --except G-MD-FIXTURES-FRESH' | cut -d' ' -f1 |
  paste -sd' ')
[ "$listed" = "$(tr ' ' '\n' <<<"$want" | grep -vxF G-MD-FIXTURES-FRESH | paste -sd' ')" ]
record "CT-S9 --except of one gate lists every other gate in the usual order" "$([ $? -eq 0 ] && echo 1 || echo 0)" \
  "$listed"
mapfile -t rest < <(printf '%s\n' "${all_ids[@]}" | grep -vxE 'G-MD-LAYER|G-MD-EXACT' | sort -r)
selection_case "CT-S9 --except of every gate but two runs those two in the usual order" 0 "G-MD-LAYER G-MD-EXACT" \
  --except "${rest[@]}"
selection_case "CT-S10 the README gate, which G-MD-TEST replaced, is an unknown ID" 2 "" G-MD-READ""ME
selection_case "CT-S9 --except of an unknown ID exits 2 and runs nothing" 2 "" --except G-MD-LAYER G-MD-NO-SUCH
selection_case "CT-S9 --except of a repeated ID exits 2 and runs nothing" 2 "" --except G-MD-LAYER G-MD-EXACT G-MD-LAYER
selection_case "CT-S18 an ID before --except exits 2 and runs nothing" 2 "" G-MD-LAYER --except G-MD-EXACT
selection_case "CT-S18 a second --except exits 2 and runs nothing" 2 "" --except G-MD-LAYER --except G-MD-EXACT
selection_case "CT-S18 --except with no ID exits 2 and runs nothing" 2 "" --except
selection_case "CT-S18 --except of every gate exits 2 and runs nothing" 2 "" --except "${all_ids[@]}"

! grep -nE 'REQUIRED_KINDS|\[ -f conformance/export|Report only until|Extended at each phase' "$COPY/scripts/gates.sh"
record "S18 gates.sh has no stale comment, REQUIRED_KINDS, or [ -f ] branch" "$([ $? -eq 0 ] && echo 1 || echo 0)" ""
! grep -nE -- '--require[ =]?(all|expr|<)' "$COPY/README.md" "$COPY/conformance/FORMAT.md" "$COPY/test/readme.test.ts"
record "S24 README, FORMAT.md, and the README test use --require without a value" \
  "$([ $? -eq 0 ] && echo 1 || echo 0)" ""

[ ! -e "$TMP/recursed" ]
record "S31 no case ran G-MD-GATES-SELFTEST in the copy" "$([ $? -eq 0 ] && echo 1 || echo 0)" ""
after=$(snapshot)
[ "$before" = "$after" ]
record "S19 the working tree is unchanged" "$([ $? -eq 0 ] && echo 1 || echo 0)" \
  "$(diff <(printf '%s\n' "$before") <(printf '%s\n' "$after"))"
# -H follows node_modules when it is a link, as in a git worktree that shares another checkout's.
newer=$(find -H "$ROOT" "$ROOT/node_modules" -newer "$TMP/start" -not -path "$ROOT/.git" -not -path "$ROOT/.git/*" \
  -not -path "$ROOT/.claude/worktrees/*" 2>&1)
[ -z "$newer" ]
record "S19 no file of the working tree, ignored ones and node_modules included, was written" \
  "$([ $? -eq 0 ] && echo 1 || echo 0)" "$newer"

# The S items of plans/gate-hardening.md §5.3 assigned to this script, plus S16, S18, S20, and S24, which it
# also checks, those of plans/ci-tidy.md §5.3 with the prefix CT-, those of plans/layer-order.md §5.3 with
# the prefix LO-, and those of plans/rule-code-type.md §5.3 with the prefix RC-. S35 is the check below.
expected="CT-S9 CT-S10 CT-S13 CT-S18 LO-S7 RC-S10 S1 S2 S3 S4 S5 S6 S7 S8 S9 S10 S11 S13 S14 S15 S16 S17 S18 S19 S20 S24 S25 \
S26 S27 S28 S29 S30 S31 S32 S33 S34 S35 S36 S37"
got=$(printf '%s\n' "${covered[@]}" S35 | sort -V -u | paste -sd' ')
[ "$got" = "$expected" ]
record "S35 the S items printed ok are exactly the list in this script" "$([ $? -eq 0 ] && echo 1 || echo 0)" \
  "want: $expected"$'\n'"got:  $got"

finished=1
echo "$passed ok, $failed failed"
[ "$failed" -eq 0 ]
