#!/usr/bin/env bash
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$ROOT"

setup_failed() {
  echo "FAIL setup: $1"
  exit 1
}

# Reference crashes are left out: no adapter can match them.
node - "$ROOT/conformance/fixtures" "$TMP/oracle" <<'EOF'
const fs = require("fs"), path = require("path");
const [src, dst] = process.argv.slice(2);
for (const kind of ["expr", "to_json", "render", "evaluate", "changes", "validate", "build", "geom_area"]) {
  const picked = new Set();
  for (const file of fs.readdirSync(path.join(src, kind)).sort()) {
    const expect = JSON.parse(fs.readFileSync(path.join(src, kind, file), "utf8")).expect;
    const group = "ok" in expect ? "ok" : expect.error.kind;
    if (group === "crash" || picked.has(group)) continue;
    picked.add(group);
    fs.mkdirSync(path.join(dst, kind), { recursive: true });
    fs.copyFileSync(path.join(src, kind, file), path.join(dst, kind, file));
  }
  if (picked.size === 0) throw new Error(`no ${kind} fixture to copy`);
}
// One case whose reference result differs from a run with correctly rounded trigonometry.
const kind = "geom_edge_points";
const file = fs.readdirSync(path.join(src, kind)).sort()
  .find((f) => JSON.parse(fs.readFileSync(path.join(src, kind, f), "utf8")).float_check?.correctly_rounded?.length);
if (file === undefined) throw new Error(`no ${kind} fixture with float_check.correctly_rounded`);
fs.mkdirSync(path.join(dst, kind), { recursive: true });
fs.copyFileSync(path.join(src, kind, file), path.join(dst, kind, file));
EOF
[ $? -eq 0 ] || setup_failed "copying the fixtures"
cp -r "$TMP/oracle" "$TMP/fixtures" && mkdir -p "$TMP/adapters" "$TMP/no-adapters" || setup_failed "the temp directories"
# Without this, tsx loads the adapters as CommonJS and gets a second copy of fixtures.ts, whose Num class
# differs from the runner's.
printf '{"type": "module"}\n' > "$TMP/adapters/package.json" || setup_failed "package.json"
EXPR_OK=$(cd "$TMP/fixtures" && node -e '
const fs = require("fs");
const file = fs.readdirSync("expr").find((f) => "ok" in JSON.parse(fs.readFileSync("expr/" + f)).expect);
if (file === undefined) throw new Error("no expr fixture with an ok result");
console.log("expr/" + file);') || setup_failed "picking an expr case"

# The fake adapter answers from the pristine copy, and changes what the comparison must ignore
# (messages, issue order and repetition, build.generator, provenance.evaluator, key order).
# FAKE_CR=rounded answers with the float_check.correctly_rounded values in place of the reference's;
# FAKE_CR=other answers with a value there that equals neither.
# FAKE_SHAPE=bad answers with a result that has neither the ok nor the error shape.
cat > "$TMP/adapters/_fake.ts" <<EOF
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixture, valuesEqual, type Value } from "$ROOT/scripts/lib/fixtures.ts";

type Obj = Record<string, any>;
const reversedKeys = (o: Obj): Obj => Object.fromEntries(Object.entries(o).reverse());

function perturb(kind: string, expect: Obj): Obj {
  if ("error" in expect) return { error: { ...expect.error, message: "ts message" } };
  const ok = expect.ok;
  if (kind === "validate") {
    const items = ok.items.map(([s, c]: string[]) => [s, c, "ts message"]).reverse();
    return { ok: { items: items.length > 0 ? [...items, items[0]] : items } };
  }
  if (kind === "build") {
    const issues = ok.issues.map((i: Obj) => ({ ...i, message: "ts message" })).reverse();
    return { ok: reversedKeys({ ...ok, build: { ...ok.build, generator: { name: "madori-ts" } }, issues }) };
  }
  if ((kind === "evaluate" || kind === "changes") && ok.provenance) {
    return { ok: reversedKeys({ ...ok, provenance: { ...ok.provenance, evaluator: { name: "madori-ts-evaluator" } } }) };
  }
  return expect;
}

function withCorrectlyRounded(expect: Obj, entries: { path: (string | number)[]; value: unknown }[]): Obj {
  const mode = process.env.FAKE_CR;
  if (mode === undefined || entries.length === 0 || !("ok" in expect)) return expect;
  const root: Obj = structuredClone({ ok: expect.ok });
  for (const { path, value } of entries) {
    if (typeof value !== "number") throw new Error("the self-test needs a numeric correctly_rounded value");
    const keys = ["ok", ...path];
    let parent: any = root;
    for (const k of keys.slice(0, -1)) parent = parent[k];
    parent[keys[keys.length - 1]!] = mode === "other" ? value + 1 : value;
  }
  return root;
}

export function fake(kind: string): (input: Value) => unknown {
  const dir = join("$TMP/oracle", kind);
  const cases = readdirSync(dir).map((file) => {
    const text = readFileSync(join(dir, file), "utf8");
    const raw = JSON.parse(text);
    return {
      input: parseFixture(kind + "/" + file, text).input,
      expect: raw.expect as Obj,
      correctlyRounded: raw.float_check?.correctly_rounded ?? [],
    };
  });
  return (input) => {
    const hit = cases.find((c) => valuesEqual(c.input, input));
    if (hit === undefined) throw new Error("no oracle case for this input");
    if (process.env.FAKE_SHAPE === "bad") return { ok: 1, error: {} };
    return withCorrectlyRounded(perturb(kind, hit.expect), hit.correctlyRounded);
  };
}
EOF
[ $? -eq 0 ] || setup_failed "the fake adapter"
for dir in "$TMP"/oracle/*/; do
  kind=$(basename "$dir")
  printf 'import { fake } from "./_fake.ts";\nexport default fake("%s");\n' "$kind" > "$TMP/adapters/$kind.ts" ||
    setup_failed "the $kind adapter"
done

CASES=$(find "$TMP/fixtures" -name '*.json' | wc -l)
mkdir -p "$TMP/expr-only" && cp -r "$TMP/oracle/expr" "$TMP/expr-only/expr" || setup_failed "the expr-only fixtures"
EXPR_CASES=$(find "$TMP/expr-only" -name '*.json' | wc -l)
failures=0

run() {
  local name=$1 want=$2 cond=$3
  shift 3
  local out rc ok=1 counts
  out=$(npx --no tsx scripts/conformance.ts --json --fixtures "$TMP/fixtures" --adapters "$TMP/adapters" \
    --divergences "$TMP/divergences.yaml" "$@" 2>"$TMP/stderr")
  rc=$?
  if [ "$want" = 0 ] && [ "$rc" -ne 0 ]; then ok=0; fi
  if [ "$want" != 0 ] && [ "$rc" -ne 1 ]; then ok=0; fi
  counts=$(printf '%s' "$out" | node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const pass = Boolean(eval(process.argv[1]));
    console.log((pass ? "" : "unexpected counts ") +
      ["checked", "passed", "failed", "unimplemented", "stale", "incomplete"].map((k) => k + "=" + r[k]).join(" "));
    if (!pass) for (const f of r.failures) console.log("  " + f.case + ": " + f.reason);
    process.exit(pass ? 0 : 1);' "$cond" 2>&1) || ok=0
  if [ "$ok" = 1 ]; then
    echo "PASS $name (exit $rc; $counts)"
  else
    echo "FAIL $name (exit $rc, wanted $([ "$want" = 0 ] && echo 0 || echo 1); $counts)"
    grep -v '^npm notice' "$TMP/stderr"
    failures=$((failures + 1))
  fi
}

divergence() {
  printf -- '- case: %s\n  type: spec-governs\n  spec: "2.2"\n  reference: reference value\n  ts: changed value\n' "$1" \
    > "$TMP/divergences.yaml"
  [ "$2" = full ] && printf '  test: selftest\n' >> "$TMP/divergences.yaml"
}

change_expect() {
  node -e '
    const fs = require("fs"), f = process.argv[1], j = JSON.parse(fs.readFileSync(f, "utf8"));
    j.expect = { ok: { $frac: "987654321/2" } };
    fs.writeFileSync(f, JSON.stringify(j));' "$TMP/fixtures/$EXPR_OK"
}

change_input() {
  node -e '
    const fs = require("fs"), f = process.argv[1], j = JSON.parse(fs.readFileSync(f, "utf8"));
    j.input.src = "(" + j.input.src + ") + 0";
    fs.writeFileSync(f, JSON.stringify(j));' "$TMP/fixtures/$EXPR_OK"
}

restore() {
  cp "$TMP/oracle/$EXPR_OK" "$TMP/fixtures/$EXPR_OK"
  printf '[]\n' > "$TMP/divergences.yaml"
}

restore
run "1 unchanged fixtures pass --require" 0 \
  "r.checked === $CASES && r.passed === $CASES && r.failed === 0 && r.floatLastUnit === 0" --require

change_expect
run "2a one changed expected value fails" 1 "r.failed === 1" --require
restore
run "2b restoring it passes" 0 "r.failed === 0" --require

divergence "$EXPR_OK" full
run "3a divergence listing a matching case is stale" 1 "r.stale === 1 && r.failed === 0 && r.incomplete === 0" --require
restore
run "3b removing it passes" 0 "r.stale === 0" --require
printf -- '- case: test_rules-0001.json\n  type: float-last-unit\n' > "$TMP/divergences.yaml"
run "3c divergence whose case names no kind is stale" 1 "r.stale === 1 && r.incomplete === 0 && r.failed === 0" --require
divergence expr/no-such-case.json full
run "3d divergence whose case names no fixture of its kind is stale" 1 \
  "r.stale === 1 && r.byKind.expr.stale === 1 && r.incomplete === 0 && r.failed === 0" --require
restore

change_expect
divergence "$EXPR_OK" partial
run "4a divergence missing a field is incomplete" 1 "r.incomplete === 1 && r.stale === 0 && r.failed === 0" --require
divergence "$EXPR_OK" full
run "4b completing it accepts the changed case" 0 "r.incomplete === 0 && r.failed === 0 && r.divergences === 1" --require
cat "$TMP/divergences.yaml" "$TMP/divergences.yaml" > "$TMP/twice.yaml" && mv "$TMP/twice.yaml" "$TMP/divergences.yaml"
run "4c a second entry for the same case is incomplete" 1 \
  "r.incomplete === 1 && r.diverged === 1 && r.failed === 0 && r.divergences === 2" --require
divergence "$EXPR_OK" partial
run "4d an incomplete entry still accepts its case, and passes without --require" 0 \
  "r.incomplete === 1 && r.diverged === 1 && r.failed === 0"
restore

change_input
divergence "$EXPR_OK" full
run "4e a listed case whose adapter threw fails" 1 "r.failed === 1 && r.diverged === 0 && r.stale === 0" --require
restore
divergence "$EXPR_OK" full
run "4f a listed case whose kind has no adapter fails" 1 \
  "r.unimplemented === $EXPR_CASES && r.diverged === 0 && r.stale === 0" \
  --fixtures "$TMP/expr-only" --adapters "$TMP/no-adapters" --require
FAKE_SHAPE=bad run "4g a listed case whose adapter result is malformed is diverged" 1 \
  "r.diverged === 1 && r.failed === $CASES - 1 && r.stale === 0" --require
restore

run "5a kind with no adapter is unimplemented" 1 "r.checked === $EXPR_CASES && r.unimplemented === $EXPR_CASES" \
  --fixtures "$TMP/expr-only" --adapters "$TMP/no-adapters" --require
run "5b without --require it only reports" 0 "r.unimplemented === $CASES" --adapters "$TMP/no-adapters"

export FAKE_CR=rounded
run "6a correctly rounded values pass as float-last-unit" 0 "r.failed === 0 && r.floatLastUnit === 1" --require
export FAKE_CR=other
run "6b a value equal to neither the reference nor the correctly rounded one fails" 1 \
  "r.failed === 1 && r.floatLastUnit === 0" --require
unset FAKE_CR

usage_error() {
  local name=$1 rc
  shift
  npx --no tsx scripts/conformance.ts --json --fixtures "$TMP/fixtures" --adapters "$TMP/adapters" \
    --divergences "$TMP/divergences.yaml" "$@" > "$TMP/stdout" 2>"$TMP/stderr"
  rc=$?
  if [ "$rc" -eq 2 ] && [ ! -s "$TMP/stdout" ]; then
    echo "PASS $name (exit 2)"
  else
    echo "FAIL $name (exit $rc, wanted 2 and no report)"
    grep -v '^npm notice' "$TMP/stderr"
    failures=$((failures + 1))
  fi
}

# --require is a flag; the old value form is a usage error.
usage_error "7a --require all is a usage error" --require all
usage_error "7b --require expr is a usage error" --require expr
usage_error "7c --require=all is a usage error" --require=all
usage_error "7d an unknown option is a usage error" --bogus
usage_error "7e a missing divergences file cannot run" --divergences "$TMP/missing.yaml"
printf 'case: x\n' > "$TMP/divergences.yaml"
usage_error "7f a divergences file that is not a list cannot run"
restore
mkdir -p "$TMP/bad-adapters" && cp "$TMP/adapters/package.json" "$TMP/bad-adapters/" &&
  printf 'export default 1;\n' > "$TMP/bad-adapters/expr.ts" || setup_failed "the bad adapter"
usage_error "7g a default export that is not a function cannot run" --adapters "$TMP/bad-adapters"

if [ "$failures" -gt 0 ]; then
  echo "$failures runner self-test check(s) failed"
  exit 1
fi
echo "All runner self-test checks passed ($CASES fixtures)."
