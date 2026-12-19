# Conformance fixtures

`conformance/fixtures/` holds input and expected-output pairs written by running the madori 1.0
reference implementation (`spec/tools/*.py`). The TypeScript implementation is checked against them and
never runs Python. This file describes their format, what an adapter of the comparison takes and returns
("Adapters"), the report of the comparison ("Report"), and the entries of `conformance/divergences.yaml`
("Divergences"). The plan decisions (D9, D14), risks, and spec items (S1...) it names are those of
`plans/ts-conformant-impl.md`.

## Regenerating

`README.md`, "Regenerate the fixtures", gives the commands.

`export.py` copies `spec/` to a temporary directory and runs everything there, so `spec/` is never
written. It deletes `conformance/fixtures/` and writes it again. It exits non-zero when a reference test
suite fails, when an example's output differs from the bundled file in `spec/examples/build/`, when a
recorded entry point falls below its minimum count (see "Recording"), when the fixtures exceed 20 MB, or
when `spec/` changed during the run.

It prints the number of records per kind and origin.

## Layout

One case is one file: `conformance/fixtures/<kind>/<name>.json`.

| `name` | Origin |
| --- | --- |
| `test_eval-NNNN`, `test_rules-NNNN`, `test_build-NNNN` | Recorded calls of the reference tests, numbered per kind in call order |
| `example-<file>` | `spec/examples/<file>.yaml`; `example-build.<file>` is `spec/examples/build/<file>.yaml` |
| `random-NNNN` | Generated from a fixed seed, numbered per kind |
| `case-<group>-<case>` | `conformance/cases/<group>.yaml`, case `<case>` |

Each file is a JSON object with these fields, in this order:

| Field | Presence | Meaning |
| --- | --- | --- |
| `kind` | always | Entry point (see "Kinds"). Same as the directory name |
| `origin` | always | `recorded:test_eval`, `recorded:test_rules`, `recorded:test_build`, `example`, `random`, or `case:<file>.yaml` |
| `title` | always | The reference test's title (Japanese, from the test source), the example file, or the case title. May be `null` |
| `site` | recorded only | `<test file>:<line>` of the top-level statement in the test that made the call |
| `claims` | cases only | Spec item IDs (`S1`...) that the case exercises |
| `input` | always | Arguments; shape depends on `kind` |
| `expect` | always | `{"ok": <value>}` or `{"error": <error>}` |
| `float_check` | `build`, `geom_area`, `geom_offset`, `geom_edge_points` with `ok` | Double-precision check (see "float_check") |

## Values

Fixtures are JSON. Values that JSON cannot hold exactly use a one-key object whose key starts with `$`.
No key in reference data starts with `$`; `export.py` fails if one does.

| Reference value | JSON |
| --- | --- |
| `None`, `bool`, `str` | `null`, `true`/`false`, string |
| `int` with absolute value at most 2^53 | number without a fraction part |
| `int` above 2^53 in absolute value | `{"$int": "<decimal digits>"}` |
| `float` (finite) | number, written by Python's shortest round-trip `repr` (so `1.0` stays `1.0` in the text) |
| `Fraction` (evaluator number) | `{"$frac": "<numerator>/<denominator>"}`, always with the denominator, sign on the numerator, reduced |
| `datetime.date` (PyYAML reads unquoted dates) | `{"$date": "YYYY-MM-DD"}` |
| `datetime.datetime` | `{"$datetime": "<ISO 8601>"}` |
| tuple, list | array |
| dict | object, keys in the reference's insertion order |

`export.py` fails on any other type, on non-string keys, and on NaN or infinities.

Text files (`files` in `evaluate` and `changes` inputs) are the exact file contents decoded as UTF-8.
Encode them back to UTF-8 to get the bytes the reference hashed (`source_sha256`, `imports`, `changes`,
`base.sha256`).

## Errors

`expect.error` is one of:

| `kind` | Fields | Raised by |
| --- | --- | --- |
| `eval` | `code` (rule code such as `EVL-03`, `CHG-01`), `path` (array of keys and indices, possibly empty), `message` | `EvalError` |
| `rejected` | `message` | `build` refusing a document that has validation errors (the reference raises `SystemExit`) |
| `crash` | `exception` (Python class name), `message` | Any other exception: the reference implementation failed on that input |

Messages are the reference implementation's Japanese text. Absolute paths of temporary directories in
messages are replaced by `<tmp>`. Messages are informative only.

## Kinds

Unless stated, `path` in an input is the evaluator path argument (an array, `[]` in the tests).

| `kind` | Reference call | `input` | `expect.ok` |
| --- | --- | --- | --- |
| `expr` | `evaluate.eval_expr(src, env, path)` | `{src, env, path}`; `env` values are evaluator values (`$frac` numbers, strings, booleans, `null`, objects) | Evaluator value |
| `render` | `evaluate.render(template, env, path)` | `{template, env, path}` | String |
| `to_json` | `evaluate.to_json(value, path)` | `{value, path}` | Integer, float, boolean, or string |
| `rename` | `Evaluator.rename(fragment, prefix)` | `{fragment, prefix}` | Renamed fragment |
| `transform` | `Evaluator.transform(fragment, at, rotation_deg, mirror)` | `{fragment, at, rotation_deg, mirror}` | Transformed fragment |
| `evaluate` | `Evaluator(entry, overrides).run()` | `{entry, files, params}` | Resolved document |
| `changes` | `evaluate.apply_changes(entry)` | `{entry, files}` | Resolved document with the changes applied |
| `validate` | `validate.validate(doc)` | `{doc}` | `{"items": [[severity, code, message], ...]}` in the reference's order |
| `build` | `build.build(doc, source)` | `{doc, source, ruleset_params?}` | Build output |
| `geom_offset` | `geom.offset_ring_area(steps, interior_left)` | `{steps, interior_left}`; each step is `[[px, py], [qx, qy], sagitta or 0, thickness]` | `{"area": float, "outline": [[x, y], ...]}` |
| `geom_edge_points` | `geom.edge_points(p, q, sagitta)` | `{p, q, sagitta, arc_tol_mm}` | Array of points from `p` to `q` |
| `geom_area` | `geom.ring_signed_area` and `geom.round_half_up` | `{ring}`; each item is `[x, y, sagitta]`, the sagitta belonging to the edge to the next point (positive bulges left) | `{"signed_area": float, "area_mm2": round_half_up(abs(signed_area))}` |
| `geom_overlap` | shapely, as `validate.py` uses it | `{a, b}`; two rings of integer points | `{"overlap" (intersection area > 1), "a_contains_b" (a.buffer(0.5).contains(b)), "a_valid", "b_valid"}` |

Details:

- `evaluate`: `files` maps paths relative to the directory of `entry` to file contents. It contains the
  entry and every file the reference read during the call (external libraries). A library that the
  reference looked for but did not find is absent from `files`. `params` maps parameter names to raw
  `--param` strings; the reference parses each with PyYAML (`yaml.safe_load`), so `"8"` is the number 8
  and `'"8"'` is the string `8`. Paths may contain `..` only if a library lies outside the entry's
  directory (none do today).
- `changes`: `files` holds the change document (`entry`) and the base document it read, with paths
  relative to the directory of `entry`.
- `validate`: `doc` is the document before the call (the reference writes `geo` into its argument; the
  fixture holds a copy taken before). Severity is `error` or `warning`. The same code may appear several
  times.
- `build`: `source` is the `build.source` string the reference writes into the output. `ruleset_params`,
  when present, holds the keys of `params` in `spec/rulesets/jp-fair-display.yaml` that were replaced for
  this build (replace whole values; nested values are not merged). The ruleset `id` and `version` are
  never changed.
- `validate` and `build` inputs may carry `arc_tol_mm` when the call ran with `geom.ARC_TOL_MM` other
  than 0.5 and the result depended on it. `test_build.py` sets it to 0.001 and never restores it; no
  current fixture depends on it, so no fixture carries the field today.
- `geom_edge_points`: `arc_tol_mm` is the reference's `geom.ARC_TOL_MM` at the call (0.5, or 0.001 in
  the one call recorded from `test_build.py`).
- `geom_overlap`: only the tests' outcomes are recorded. The intersection area is not: SPEC 8.2 defines
  whether two regions overlap, not the area, and shapely's floating-point area differs from the exact one
  in the last digits.

## Recording

Recorded fixtures come from running each of `test_eval.py`, `test_rules.py`, and `test_build.py` in its
own process (`test_build.py` changes `geom.ARC_TOL_MM` for good) with `PYTHONHASHSEED=0`, after replacing
these entry points with recording wrappers:

`eval_expr`, `render`, `to_json`, `Evaluator.run`, `Evaluator.rename`, `Evaluator.transform`,
`apply_changes`, `validate.validate`, `build.build`, `geom.offset_ring_area`, `geom.edge_points`.

- Only top-level calls are recorded. A call made while another recorded call is running (for example
  `eval_expr` inside `Evaluator.run`, or `validate` inside `build`) runs unrecorded.
- Inputs are copied before the call.
- Within one origin, a call whose `kind` and `input` equal an earlier record is not recorded again
  (`test_rules.py` validates its base documents once per rule).
- `test_rules.py` runs through its own `main()`. Validation of a base document has the title
  `base document`; the others carry the broken rule's code and title.

`MIN_RECORDED` in `export.py` fixes the minimum record count per test suite and kind, measured when the
fixtures were first written. A count below it fails the export (spec item S76). Today's counts:

| Suite | Kind | Records |
| --- | --- | --- |
| `test_eval` | `expr` 27, `render` 5, `to_json` 3, `rename` 1, `transform` 1, `evaluate` 40, `changes` 6, `validate` 2 | 85 |
| `test_rules` | `validate` 84 | 84 |
| `test_build` | `build` 9, `geom_offset` 1, `geom_edge_points` 1 | 11 |

## Examples

For every `spec/examples/*.yaml`, `export.py` records `evaluate` (or `changes` for
`apartment_reform.changes.yaml`). For each resolved document (the top-level examples other than
`*.src.yaml` and `*.changes.yaml`, plus `spec/examples/build/*.resolved.yaml`) it records `validate` and
`build` with `source` set to the file name, as `build.py <file>` does. It checks that each output equals
the bundled file in `spec/examples/build/` (resolved documents compared without `provenance`) and fails
otherwise. Example outputs are stored in full; the total stays under 20 MB (about 10 MB today), so they
do not refer to `spec/examples/build/` (risk R4 in the plan did not trigger).

## Random cases

Fixed seed `20261218`:

- `expr`: 400 distinct expressions over numbers, decimals, strings, booleans, names (`a`, `b`, `c`, `d`,
  `s`, `t`, `f`, `u` (null), `obj.x`, `obj.y`, `as_of`), all operators and functions, and deliberately
  broken ones (type mismatches, division by zero, unknown names and functions, syntax errors, wrong
  argument counts, null operands). `to_json` is recorded for every expression whose value is a number.
- `geom_area`: 200 rings (rectangles, L shapes, star-shaped integer polygons with and without arcs, small
  triangles with half-integer areas).
- `geom_offset`: 80 rings with per-edge wall thicknesses from {0, 100, 120, 150, 180, 200}, some with one
  arc edge; `interior_left` is the ring's counter-clockwise orientation.
- `geom_overlap`: 100 pairs of rings (shared edges, 1 mm shifts, small triangular overlaps, random).
- `geom_edge_points`: random arcs with tolerance 0.5.

## float_check

SPEC 3.6 lets the last unit of a value that involves trigonometry or square roots differ between
implementations only when the mathematical value lies within double-precision error of a rounding
boundary. `float_check` measures that distance (plan decision D9), and records where the reference's
result depends on its C library's trigonometry (`correctly_rounded`).

For `build`, `export.py` builds the document a second time with `spec/tools/geom.py` evaluated over
50-digit `mpmath` numbers (decimal inputs such as `north_deg: 157.54` are read as their decimal value)
while each unit is derived. Every call of `round_half_up` and `dir8` is a rounding site:

| Site | Rounded value | Boundary | Tolerance |
| --- | --- | --- | --- |
| `area_mm2` | space area, mm² | x.5 | 1e-6 |
| `inner_area_mm2` | net interior area, mm² | x.5 | 1e-6 |
| `bearing_tenths` | facing bearing × 10 | x.5 | 1e-8 (1e-9 degrees) |
| `exposure_bearing_deg` | outward bearing of an exterior-exposed wall, degrees | x.5 | 1e-9 |
| `exposure_length_mm` | length of that wall, mm | x.5 | 1e-6 (SPEC 3.6 names no length tolerance; this is an assumption) |
| `dir8_deg` | facing bearing, degrees | 22.5 + 45k | 1e-9 |

`geom_area` has one `area_mm2` site and `geom_offset` one `inner_area_mm2` site (the area itself).
`geom_edge_points` has no rounding site, so its `float_check` holds only `correctly_rounded`.

```json
"float_check": {
  "sites": 20,
  "exact_boundary_sites": 1,
  "min_margin": "0.45",
  "near": [],
  "reference_matches_exact": true,
  "correctly_rounded": [{"path": ["outline", 27, 0], "value": -190.3687543002461}]
}
```

- `margin` is the distance from the mathematical value to the nearest boundary, in the site's unit.
- `exact_boundary_sites`: sites whose margin is below 1e-40. The mathematical value lies on the boundary
  (for example a bearing of exactly 22.5 degrees), so the spec's rounding rule decides and no last-unit
  difference is allowed. These are not counted in `min_margin` or `near`.
- `min_margin`: the smallest margin of the other sites (6 significant digits), or `null`.
- `near`: sites whose margin is below their tolerance, as `{site, exact, margin}` (`exact` has 30
  significant digits). A mismatch in such a fixture may be accepted as `float-last-unit` (D9, "Adapters").
- `reference_matches_exact`: whether the reference's double-precision result equals the result of the
  50-digit run (for `build`, the whole output; for `geom_area` and `geom_offset`, the rounded area).
- `correctly_rounded`: the reference's C library (glibc) returns the double next to the correctly
  rounded one for some arguments of `sin`, `cos`, `asin`, `acos`, and `atan2`. `export.py` runs the same
  call again with those five functions in `spec/tools/geom.py` replaced by correctly rounded ones (`mpmath`
  at 300 bits, rounded once to the nearest double) and lists every place where that run's `expect.ok`
  differs from the reference's, as `{path, value}`: `path` is the array of keys and indices into
  `expect.ok`, `value` that run's value there (encoded as in "Values"). The list is empty when the two
  runs agree, which is almost always. Places are as deep as the two values share a shape; where the
  shapes differ (an array of another length), `value` is the whole subtree.

## Hand-written cases

`conformance/cases/*.yaml` hold the inputs of cases that the reference tests, examples, and random cases
do not cover. Expected values always come from running the reference; never write them by hand. Each
file has a `description` and a list `cases`; each case has `name` (unique in the file), `title`,
`claims`, and one input key:

| Key | Content |
| --- | --- |
| `expr` | `{src, env}`; `env` values go through `to_env` (`2.5` becomes `5/2`) |
| `render` | `{template, env}` |
| `evaluate` | `{files, entry, params, source}`. `files` are written into a copy of `spec/examples/`; `entry` defaults to `case.src.yaml`. `source: {base, patch}` instead writes `entry` as `spec/examples/<base>.yaml` with `patch` applied, dumped by `yaml.safe_dump`. `params` are raw `--param` strings |
| `changes` | `{files, entry}`; `entry` defaults to `case.changes.yaml` |
| `validate` | `{doc}` or `{base, patch}` |
| `build` | `{doc}` or `{base, patch}`, plus `source` (default `case.yaml`) and `ruleset_params` |
| `geom_area`, `geom_overlap`, `geom_edge_points`, `geom_offset` | As the fixture `input` |

In `files`, the token `@sha256:<path>@` is replaced by the SHA-256 of the file at `<path>` (relative to
the file containing the token) before the case runs.

`patch` is a list of operations on the loaded document. A path is dot-separated; a segment is a key, an
array index, or `key[field=value]`, which selects the element of array `key` whose `field` equals
`value`:

| Operation | Effect |
| --- | --- |
| `{set: path, value}` | Set the value at `path` |
| `{delete: path}` | Remove the key or array element at `path` |
| `{append: path, value}` | Append to the array at `path` |
| `{merge: path, value}` | Update the object at `path` with `value` |
| `{duplicate: path, id}` | Append a copy of the array element at `path` to the same array, with `id` replaced |

## Adapters

`scripts/conformance.ts` checks the TypeScript implementation against every fixture. For each kind it
loads `scripts/adapters/<kind>.ts`; a kind without that file counts as `unimplemented`. An adapter
default-exports one function, which may return a Promise:

```ts
import type { Value } from "../lib/fixtures.ts";

export default (input: Value): unknown => {
  // call the TypeScript implementation and return the fixture's `expect` shape
};
```

- `input` is the fixture's `input` decoded by `decode` in `scripts/lib/fixtures.ts`. Numbers are `Num`
  (exact `bigint` numerator and denominator, reduced), `$date` and `$datetime` are `DateValue`, and
  everything else is plain JSON. The adapter converts these into whatever the implementation takes.
- The result has the shape of `expect`: `{"ok": <value>}`, `{"error": {"kind": "eval", "code", "path"}}`
  (`message` allowed and ignored), or `{"error": {"kind": "rejected"}}` when `build` returns
  `{ok: false}`. Values use the encoding in "Values"; a number may also be a JS `number`, a `bigint`, or
  a `Num`.
- An adapter lets implementation bugs throw; "Divergences" says how such a case counts.
- `compareExpect` in `scripts/lib/fixtures.ts` decides what is compared, not the adapter, so an adapter
  returns every field, the ones the comparison ignores included.

The runner decodes both sides and compares them in the units of decision D14:

| Kind | Compared |
| --- | --- |
| `validate` | The set of `(severity, code)` |
| `build` | The output as data without `build.generator`; `issues` as the set of `(severity, code)` |
| `evaluate`, `changes` | The resolved document as data without `provenance.evaluator` |
| Others | The value as data |
| Any, `eval` error | `code` and `path` |
| Any, `rejected` error | That the result is a `rejected` error |
| Any, `crash` error | Never matches; only an entry in `conformance/divergences.yaml` accepts it |

"As data" ignores object key order, compares array order, and compares numbers by rational value (`1`,
`1.0`, and `{"$frac": "1/1"}` are equal). Messages are never compared.

A case of a kind that carries `float_check` (see "Layout") whose only differences are accepted by one of
these rules also passes, and counts as `floatLastUnit` (D9):

- A fixture whose `float_check.near` is non-empty accepts differences in numbers or strings. `near` does
  not say where a rounding site lands in the output, so the whole case is accepted, but a difference in
  shape (a missing key, a different array length, a number against `null`) still fails.
- A difference at or under a `float_check.correctly_rounded` path is accepted when the result's value at
  that path equals the listed `value`. A value equal to neither the reference's nor the listed one still
  fails.

## Report

`npx tsx scripts/conformance.ts [--json] [--require]` prints `checked`, `passed`,
`failed` (mismatches, adapter exceptions, and `unimplemented`), `unimplemented`, `divergences` (entries
in the file), `diverged` (cases those entries accepted), `floatLastUnit`, `stale`, `incomplete`,
`byKind`, and `failures` (the first 50, stale and incomplete entries first). With `--require` it exits 1
when any case of any kind is failed, stale, or incomplete; without it, it exits 0. It exits 2 when it
cannot run (a fixture or `divergences.yaml` that does not parse, an adapter without a default export)
or when `--require` is given a value.
`--fixtures`, `--adapters`, and `--divergences` replace the default paths.
`scripts/test-conformance-runner.sh` checks the runner itself on a copy of a few fixtures.

## Divergences

`conformance/divergences.yaml` lists the cases where the TypeScript implementation follows the spec
document instead of the reference, so its result differs from the fixture (D9). The file is a YAML list
of mappings:

```yaml
- case: geom_overlap/case-geom-overlap_triangle_half.json
  type: spec-governs
  spec: "8.2"
  reference: overlap false (area > 1 mm2)
  ts: overlap true (area > 0, SPEC 8.2 sets no threshold)
  test: test/geom.test.ts > a triangular overlap of 0.5 mm2 is an overlap
```

| Field | Content |
| --- | --- |
| `case` | The fixture path relative to `conformance/fixtures/` |
| `type` | `spec-governs` or `float-last-unit` |
| `spec` | The SPEC section that governs |
| `reference` | What the reference implementation does |
| `ts` | What the TypeScript implementation does |
| `test` | The TypeScript test that checks the behavior the spec requires |

- An entry of type `float-last-unit` needs only `case` and `type`; every other entry needs all six
  fields. A field counts as present only when it is a non-empty string, so a section number is written
  in quotes (`"8.2"`).
- `test` is written `<file> > <describe> > <it>`; outer `describe` blocks may be left out.
  `test/divergences.test.ts` checks that such a test exists and that its file holds the fixture path.
- A listed case passes, and counts as `diverged`, only when its adapter ran and its result differs from
  the fixture, a `crash` error included. A case whose adapter threw, or whose kind has no adapter, fails
  even when it is listed.
- A listed case that matches the fixture, by a rule in "Adapters" included, or that names no fixture, is
  `stale`.
- An entry that is not a mapping, lacks a field its type needs or has it empty, has another `type`, or
  repeats the `case` of an earlier entry is `incomplete`.
- Both fail `--require`, so the file cannot keep old exceptions.
- A last-unit difference that the rules in "Adapters" accept needs no entry; a `float-last-unit` entry is
  for one that they do not accept.
