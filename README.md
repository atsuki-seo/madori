# madori (TypeScript)

A TypeScript implementation of madori 1.0, a standard for describing the floor plans, equipment, and listing terms of Japanese homes in YAML.
It has three parts:

- The evaluator turns a source document into a resolved document, and applies change documents.
- The validator checks a resolved document against the bundled JSON Schemas and the rules of SPEC chapter 8.
- The builder derives areas, layout names, bearings, and other values from a resolved document.

Together they report all 98 rule codes in `spec/definitions/rules.yaml`.

## The spec bundle

`spec/` is the madori 1.0 spec bundle, extracted from `madori-spec-1.0.zip` and imported unchanged in commit `b6ef7b1`.
It is written in Japanese.
The bundle names no author and no license.
The MIT license in `LICENSE` covers the rest of this repository, not `spec/`.

- `spec/SPEC.md` is the spec document. It is normative. SPEC 2.2 says that where the spec document and the reference implementation disagree, the spec document governs.
- `spec/tools/*.py` is the Python reference implementation. This repository uses it only to generate the expected outputs in `conformance/fixtures/`. The TypeScript code is written from the spec document. It follows the Python only on details that the spec document leaves open.
- `spec/examples/` holds the example documents. `spec/examples/build/` holds their bundled outputs.

The `G-MD-SPEC-UNCHANGED` goal fails if anything under `spec/` changes.

## Requirements

- Node.js 24 or later, with npm.
- Python 3.14, for `npm run gates` and to regenerate the fixtures.

Install the dependencies from the repository root:

```sh
npm ci
```

## Command line

The CLI is the `madori` command in `package.json`.
Run it with `npx madori` from anywhere inside the repository.
It has four usages:

```
madori evaluate <src> [out] [--param name=value ...]
madori evaluate --changes <changes> [out]
madori validate <doc> [<doc> ...]
madori build <doc> [out]
```

- `madori evaluate` evaluates a source document and writes the resolved document. Each `--param name=value` replaces the default value of one parameter. The value is read as YAML, so `top=5` gives the number 5 and `name='"5"'` gives the string `5`. Give `--param` once for each parameter; the same name twice is an error.
- `madori evaluate --changes` applies a change document to its base document and writes the resolved document. `--changes` comes right after `evaluate`, and it takes no `--param`.
- `madori validate` validates resolved documents and prints each issue with its severity and rule code.
- `madori build` validates a resolved document and writes its build output. It uses the bundled ruleset `spec/rulesets/jp-fair-display.yaml`.

Options come after the command.
After the command, every argument that starts with `-` is an option, and an option the command does not take is an error, so write a path that starts with `-` as `./-name`.
A lone `-` is not standard input or standard output, and `--` does not end the options; both are errors.
`--param name=value` is two arguments; the name runs up to the first `=`, and the rest is the value, so `a=b=c` gives `a` the value `b=c`.
`--help` or `-h` anywhere on the command line prints the usage and exits 0 without running the command.

### Output paths

Give `[out]` to choose the output file.
Without it, the CLI writes next to the input:

| Command | Default output |
| --- | --- |
| `madori evaluate <dir>/<name>.yaml` | `<dir>/build/<name>.resolved.yaml`, with `.src` removed from `<name>` |
| `madori evaluate --changes <dir>/<name>.yaml` | `<dir>/build/<name>.resolved.yaml`, with `.changes` removed from `<name>` |
| `madori build <dir>/<name>.yaml` | `<dir>/build/<name>.build.yaml`, with `.resolved` removed from `<name>` |

When the input of `madori build` is already inside a directory named `build`, the output goes into that same directory.
So `build/mansion.resolved.yaml` builds to `build/mansion.build.yaml`.
The CLI creates the output directory when it is missing.
The output path cannot be an input of the command: the source, a library it imports, a change document, or its base document, also through a symbolic link.

### Exit codes

- `0`: the command succeeded. For `madori validate`, no document has an error. Warnings do not change the exit code.
- `1`: anything failed. This includes an evaluation error, a change document that does not apply, a document with validation errors, an input that cannot be read, an output path that cannot be written, and wrong arguments. Wrong arguments print the usage to stderr.

When `madori evaluate` or `madori build` fails, it writes no output file and leaves no new directory.
An error in a document prints its rule code, such as `EVL-02` or `CHG-02`.
Wrong arguments and an output path that cannot be written print a message without a rule code, since no rule of the spec covers them.
All messages are in English.

### Try it on the examples

The default outputs go into `build/` next to the input.
Copy the examples first, so that the outputs do not land in `spec/`:

```sh
cp -r spec/examples scratch
cd scratch
npx madori evaluate mansion.src.yaml --param top=5 --param kitchen=gas
npx madori evaluate --changes apartment_reform.changes.yaml
npx madori validate build/mansion.resolved.yaml apartment.yaml
npx madori build build/mansion.resolved.yaml
npx madori build cottage.yaml
```

The commands write `scratch/build/mansion.resolved.yaml`, `scratch/build/apartment_reform.resolved.yaml`, `scratch/build/mansion.build.yaml`, and `scratch/build/cottage.build.yaml`.
Delete `scratch/` when you are done.

## Library API

`src/core/index.ts` exports four functions and two error classes:

- `evaluate(entryPath, { readFile, params })` evaluates a source document. `params` maps parameter names to raw `--param` values. It returns `{ ok: true, doc }` or `{ ok: false, error }`, where `error` is an `EvalError` with `code`, `path`, and `message`.
- `applyChanges(changesPath, { readFile })` applies a change document. It returns the same result shape as `evaluate`.
- `validate(doc)` validates a resolved document. It returns `{ items }`, a list of `{ severity, code, message }`.
- `build(doc, { source, ruleset })` validates a resolved document and derives its build output. It returns `{ ok: true, result }`, or `{ ok: false, items }` with the validation errors. `source` is the file name written into the output. `ruleset` replaces the bundled ruleset. A `ruleset` that is malformed makes `build` throw a `RulesetError`; no rule code covers the caller's configuration, and the bundled ruleset is valid.
- `EvalError` is the class of `error` in the results above, and `RulesetError` the class `build` throws.

`evaluate` and `applyChanges` never throw for any input document, and `validate` and `build` never throw for any document; every failure has a rule code.

The core never reads files by itself.
`evaluate` and `applyChanges` read the entry, the external libraries, and the base document through `readFile(path)`.
It returns the file's bytes as a `Uint8Array`, or `undefined` when the file does not exist.
A file that cannot be read, because it is missing, because `readFile` throws, or because `readFile` returns something other than bytes, is an error with a rule code: `EVL-09` for the entry and for a library, `CHG-01` for a change document, and `CHG-02` for its base.
The core resolves relative paths with `/`.

The core in `src/core/` uses no Node.js API, so it also runs in a browser.
In a browser, pass a `readFile` that returns bytes you already hold in memory.
`test/layer.test.ts` bundles the core for the browser with esbuild and runs it in a context without Node.js globals.

The package is not published, so import the core by its path.
Save this file as `example.ts` in the repository root:

```ts
import { readFileSync } from "node:fs";
import { applyChanges, build, evaluate, validate } from "./src/core/index.ts";

const readFile = (path: string) => {
	try {
		return readFileSync(path);
	} catch {
		return undefined;
	}
};

const evaluated = evaluate("spec/examples/mansion.src.yaml", { readFile, params: { top: "5" } });
if (!evaluated.ok) throw evaluated.error;

const report = validate(evaluated.doc);
console.log(`${report.items.length} issues`);

const built = build(evaluated.doc, { source: "mansion.resolved.yaml" });
if (!built.ok) throw new Error(`${built.items.length} validation errors`);
console.log(`${built.result.units.length} units built`);

const changed = applyChanges("spec/examples/apartment_reform.changes.yaml", { readFile });
if (!changed.ok) throw changed.error;
console.log("applied the change document");
```

Run it from the repository root:

```sh
npx tsx example.ts
```

## Limits of this implementation

SPEC 2.2 has an evaluator reject a document by naming a rule code.
SPEC sets one limit itself, the elements of a document; this implementation adds the others, so that no input fails without a code before JavaScript runs out of stack, memory, or `BigInt` size.
They are limits of this implementation, not of SPEC, and each message that reports one says so.
`src/core/expr/limits.ts` holds them, and `test/readme.test.ts` checks this table against it.

| Limit | Value | Code |
| --- | --- | --- |
| Elements one document expands to (`elements`, SPEC 5.6) | 100,000 | `EVL-06` |
| Operators, calls, and parentheses nested in one expression, a chain such as `a + b + c` counting one per operator (`expressionDepth`) | 256 | `EVL-01` |
| Bits of the numerator or the denominator of a result of `+`, `-`, `*`, `/`, `//`, or `%` (`numberBits`) | 65,536 | `EVL-03` |
| Exponent of a decimal written in YAML, such as the `-3` of `1.5e-3`, in absolute value (`decimalExponent`) | 4,000 | `EVL-12` |
| Width of a template format such as `{n:02}` (`templateWidth`) | 1,000 | `EVL-07` |
| Characters one template gives (`templateLength`) | 1,000,000 | `EVL-07` |
| Includes nested inside one another (`includeDepth`) | 64 | `EVL-12` |
| Tables and lists nested in one YAML file or one resolved document (`yamlDepth`) | 256 | `EVL-12` |
| Keys in the `path` of a `set` change (`changePathKeys`) | 64 | `CHG-01` |
| Absolute value of a number outside `ext` in a document that is validated or built (`numberMagnitude`) | 9,007,199,254,740,992 | `SCH-01` |
| Points that approximate one arc edge (`arcPoints`) | 1,000 | none |

- The elements counted toward the 100,000 are the ones made by expansion, each once, where it is made: an array element made by `repeat` or `when`, anywhere in the document, and, each time a component is included, each node of its body, each entry of its body's `include`, and each element of its body's `edges`, `spaces`, `openings`, `fixtures`, and `equipment`, written there or under `cases`. Elements written outside components, and elements that rules add, count only when `repeat` or `when` makes them.
- The number limit applies to the results of arithmetic, not to numbers written in a document or in `ext`.
- Every YAML file and `--param` value is read with its numbers exact: each number is the rational its text denotes, so `0.30000000000000001` is 30000000000000001/10^17 and not the double 0.3 (SPEC 5.2). The exponent limit counts the exponent as written, so `0.001e4002` is past it although its value is 10^3999; it keeps the integers the CLI writes within the 4,300 digits that Python reads by default. A change document reports it as `CHG-01` and its base as `CHG-04`.
- The magnitude limit is 2^53, past which doubles are not exact; the validator computes geometry in doubles, and products of such numbers overflow. It compares exact values, so 2^53 + 1 is past it. It does not apply to `evaluate` without rules. Through rules it shows as `EVL-16`, and through a change document as `CHG-04`, as other validation errors do.
- An arc that needs more points to stay within the 0.5 mm of SPEC 8.2 is approximated with 1,000 points. A half circle needs that many once its radius passes about 400 m.
- Each document read and each `--param` value is checked for its YAML depth, and so is each document `evaluate` (`EVL-12`) and `applyChanges` (`CHG-04`) give, so that `validate` and `build` can read back what they write. `validate` and `build` report a document deeper than this, one that contains itself, or one that holds a value other than document data, such as a JavaScript number, as `SCH-01`.
- The CLI exits 1 with `EVL-06` when the YAML it would write is longer than a JavaScript string can be.

## Checking conformance

`conformance/fixtures/` holds 1438 fixtures.
Each fixture is one input and the output that the reference implementation gave for it.
They come from the reference implementation's own tests, from `spec/examples/`, from inputs generated with a fixed seed, and from the hand-written cases in `conformance/cases/`.
`conformance/FORMAT.md` describes their format.
The TypeScript tests never run Python. They compare against these files.

Compare the TypeScript implementation with every fixture:

```sh
npm run conformance -- --json --require
```

The report gives `checked`, `passed`, `failed`, `divergences`, `stale`, and `incomplete`, with counts for each kind of fixture.
With `--require`, it exits 1 when any case fails or any entry of `conformance/divergences.yaml` is stale or incomplete.

Run the unit tests, or every goal in `scripts/gates.sh`:

```sh
npm test
npm run gates
```

`npm run gates` runs every goal in `scripts/gates.sh`. They include the type check, the tests, the conformance comparison, the example and determinism checks, and a check that the fixtures are up to date.
It needs the Python virtual environment described below at `.venv/`.
To run some goals only, name them, for example `bash scripts/gates.sh G-MD-TYPES G-MD-LAYER`; an unknown name exits with status 2 before any goal runs.
To run every goal but some, name them after `--except`, for example `bash scripts/gates.sh --except G-MD-FIXTURES-FRESH`; the goals run in the usual order, and `--except` must come first.
`G-MD-GATES-SELFTEST` runs `scripts/test-gates.sh`, which breaks one input at a time in a throwaway copy of the repository and checks that the goal reading it fails.
It covers the goals other than `G-MD-TYPES`, `G-MD-RUNNER-SELFTEST`, `G-MD-DETERMINISM`, `G-MD-PYYAML`, and `G-MD-EXPORTS`; of `scripts/test-conformance-runner.sh`, it checks only that a failed set-up fails it.
`G-MD-EXPORTS` runs `scripts/check-exports.ts`, which fails on an export of `src/` that no file in `src/`, `scripts/`, or `test/` imports, other than the public API in `src/core/index.ts`, and on an exported value that only tests import and its own file does not use; `test/check-exports.test.ts` tests it.
`G-MD-IMPORT-ORDER` runs `scripts/check-layers.ts`, which reads imports with the same reader and fails on an import, a type-only one included, from a top module of `src/` to one of the same or a higher rank (`generated` and `num` 0, `expr` 1, `geom` 2, `data` 3, `validate` 4, `build` 5, `evaluate` 6, `changes` 7, `src/core/index.ts` 8, `src/cli` 9), on a file of `changes` whose value imports load `evaluate`'s `index.ts`, `walk.ts`, `rules.ts`, or `components.ts`, and on a cycle of value imports between files of `src/`; `test/check-layers.test.ts` tests it.
To use a Python elsewhere, set `PY` to its path, for example `PY=/path/to/python3 npm run gates`.

### Commit hooks

`npm ci` also installs the git hooks in `.githooks/`: its `prepare` script sets `core.hooksPath` to `.githooks` and `commit.cleanup` to `strip` in the repository's config.
The pre-commit hook, and the pre-merge-commit hook for merges, run `G-MD-SPEC-UNCHANGED`, `G-MD-EXACT`, `G-MD-LAYER`, `G-MD-IMPORT-ORDER`, `G-MD-ENGLISH`, `G-MD-MODEL-FRESH`, and `G-MD-TYPES` on the staged files, not on the working tree.
They need `node_modules/` and the `.venv/` described below, and they run npm offline.
The commit-msg hook runs `scripts/check-commit-msg.sh`: a commit message must contain no Han, Hiragana, or Katakana, except in comment lines and below the scissors line of `git commit -v`.

### CI

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests, in two jobs that run in parallel: `fixtures` runs `bash scripts/gates.sh G-MD-FIXTURES-FRESH`, the slowest goal, and `gates` runs `bash scripts/gates.sh --except G-MD-FIXTURES-FRESH`.
It pins Node 24.22.3 and Python 3.14.10, the versions the fixtures were generated and tested with; `test/ci.test.ts` fails when the local tools differ.

### Regenerate the fixtures

The fixtures and the definition data in `src/core/generated/` are generated, and committed.
Regenerate them with the pinned Python packages in `conformance/requirements.txt`:

```sh
python3 -m venv .venv
.venv/bin/pip install -r conformance/requirements.txt
.venv/bin/python3 conformance/export.py
.venv/bin/python3 conformance/export_model.py
```

`conformance/export.py` runs the reference implementation on a copy of `spec/` and rewrites `conformance/fixtures/`.
`conformance/export_model.py` rewrites `src/core/generated/` from `spec/definitions/` and `spec/schemas/`.
Both give identical files when you run them twice.
The goals `G-MD-FIXTURES-FRESH` and `G-MD-MODEL-FRESH` run them and fail when `git status` shows a change.

### Reading `conformance/divergences.yaml`

`conformance/divergences.yaml` lists the cases where the TypeScript implementation follows the spec document, and so gives a different result from the fixture.
For example, the reference implementation misses overlaps of 1 mm² or less, and SPEC 8.2 sets no such threshold.
Each entry has these fields, and all of them are required:

| Field | Content |
| --- | --- |
| `case` | The fixture path relative to `conformance/fixtures/` |
| `type` | `spec-governs` |
| `spec` | The SPEC section that governs |
| `reference` | What the reference implementation does |
| `ts` | What the TypeScript implementation does |
| `test` | The TypeScript test that checks the behavior the spec requires |

The comparison accepts a listed case only while the case still differs from the fixture.
A listed case that matches the fixture, or that does not exist, is reported as `stale`.
An entry with a missing field is reported as `incomplete`.
Both fail `--require`, so the file cannot keep old exceptions.

Differences in the last unit of a double-precision value need no entry.
SPEC 3.6 allows them when the exact value lies next to a rounding boundary.
Each such fixture carries a `float_check` record, and the comparison accepts these cases automatically as `floatLastUnit`.

## Version

The version is 0.1.6.
`package.json` sets `"private": true`, and the package is not published to npm.
Use it from a clone of this repository.
