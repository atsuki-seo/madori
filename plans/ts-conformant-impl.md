# Implementation plan: a conformant TypeScript implementation of madori 1.0 (ts-conformant-impl)
Status: complete; README describes the current layout.

- Created: 2026-12-18
- Source: the madori 1.0 spec bundle (`spec/`, extracted from `madori-spec-1.0.zip` and imported in commit `b6ef7b1`). It contains the spec document `spec/SPEC.md` (normative) and the Python reference implementation `spec/tools/*.py` (about 3,000 lines; depends on PyYAML, shapely, jsonschema, and referencing). The bundle names no author and no license (D2). Investigation used a temporary venv outside the repository (not added to the repository)
- Target: this repository (local git, branch `main`; P0-2 creates a Public GitHub repository, D3). Node v24.22.3, npm 12.2.3, TypeScript
- Ground rules: the maintainer's working rules (scope of autonomous work, Git, document language). The project has no CLAUDE.md and no existing `plans/`

## 0. How to read this plan

- Every task's done condition is written **so that a command decides pass or fail**. Human checks are not tasks; they go to the hand-off list in §10.
- Done conditions refer to goal IDs (`G-MD-*`) defined in §5 of this plan. There are no goals from earlier plans.
- All design decisions in §2 are settled. D2–D5 were confirmed one by one with the user on 2026-12-18; the rest were decided on the recommendation, based on investigation, prototypes, and existing rules (the reason is on each "Decision:" line).
- Design decisions in §2 that investigation or prototypes can settle are decided on the recommendation (the reason is on the "Decision:" line). Only preference calls are marked [Open]; once settled, a "Decision:" line goes at the top of the section. The comparison of the recommendation and the alternatives stays as history (P0-1).
- The reference implementation's behavior and the libraries used are based on facts confirmed on 2026-12-18 by reading the primary sources in `spec/` and running the reference implementation (§3).
- **`spec/SPEC.md` is normative** (SPEC 2.2: "where the spec document and the reference implementation disagree, the spec document governs"). §4 cites SPEC sections and states each claim to verify as one item. For details (field tables, vocabularies, rule tables), SPEC and `spec/definitions/` are authoritative; §4 does not copy them.
- Each verifiable claim in §4 has a spec item ID `S1`…. The coverage table in §5.3 maps every S item to a test, or to a hand-off in §10 (with a reason).
- Terms: "reference implementation" is the Python in `spec/tools/`; "TS implementation" is what this plan builds; "fixtures" are pairs of input and expected output written out by running the reference implementation (D6).

---

## 1. Goal and scope

**Goal**: build the madori 1.0 evaluator (source document → resolved document, applying change documents), validator (98 rule codes), and builder (build output) in TypeScript. Verify mechanically, using fixtures written out from the reference implementation, that for the same input it returns resolved documents, validation results, and build outputs that are **the same as data** as the reference implementation's. Keep the core runnable in a browser (no dependency on Node APIs); the Node CLI only wraps the core.

```
spec/tools (Python, reference) ──conformance/export.py──▶ conformance/fixtures/*.json (fixtures, committed)
                                                               │
src/core (TS, pure)  ◀── compared by test/ and scripts/conformance.ts
src/cli  (TS, Node)  ── madori evaluate / validate / build
```

### In scope

- Evaluator: SPEC chapter 5 (expressions, templates, parameters, repetition, branching, the array form of nodes, components, external libraries, rules) and chapter 6 (procedure, order, idempotence)
- Applying change documents: SPEC chapter 7
- Validator: SPEC chapter 8. Schema (the bundled JSON Schema) and all 98 codes in `spec/definitions/rules.yaml` (17 evaluation, 1 schema, 71 validation, 4 change, 5 build)
- Builder: SPEC chapter 9. Takes the ruleset `spec/rulesets/jp-fair-display.yaml` as input
- The CLI (D4) and a public API usable in a browser
- Writing out fixtures (Python) and the comparison machinery (TS)
- A generator that writes out definition data (text fields, reference fields, space categories, and so on) from `spec/definitions/model.py` for TS

### Out of scope (with reasons)

- **Porting `spec/tools/gen.py` (generating the spec document and schemas)**: the source of truth stays the Python `model.py`; the TS implementation only needs to read the generated schemas and the exported definition data
- **Porting `spec/tools/from_dsl.py` (migration from the old DSL)**: it depends on an old `madori` module that is not in the bundle, and it is not part of the conformance conditions (SPEC 2.2)
- **Conversion to other standards (IFC, IndoorGML, schema.org; SPEC chapter 10)**: not requested. A separate plan can build it on top of the TS implementation
- **A UI for drawing or editing floor plans**: not requested. This plan only guarantees that the core runs in a browser (S70)
- **Rewriting `spec/`**: the spec bundle stays as imported (S73). Disagreements between the spec document and the reference implementation are not fixed; list them in §8 and report them
- **Human checks**: handed off in §10

---

## 2. Design decisions

### D1. Working branch [Decided]

- **Decision:** Branch `ts-impl` off `main`, and merge it into `main` with `--no-ff` after each phase gate passes. (2026-12-18, decided on the recommendation. Follows the maintainer's working rules ("commit to a working branch"); there is no parallel work yet)
- **Recommendation**: as above. Merging per phase keeps `main` always in a state that has passed a gate.
- Alternative: commit directly to `main`. Not chosen, because the project has not decided to commit directly.

### D2. Use of the reference implementation's code [Decided]

- **Decision:** Implement from the spec document as the primary source, and read the reference implementation only to match details the spec document leaves open. Use the reference implementation to generate fixtures. Do not port it function by function. (2026-12-18, confirmed by the user)

The bundle names no author and no license. Whether the reference implementation's code may be ported to TS depends on the author (is it the user?) and the license.

- **Recommendation**: implement from the spec document (SPEC) as the primary source, and read the reference implementation only to match details the spec document leaves open (for example, the numeric procedure for the corners of the net interior area, or per-rule messages). Use the reference implementation as much as possible to generate fixtures (as an oracle). If the user wrote the reference implementation, widen "read and match" to "port where needed".
  - Reason: the value of a second, independent implementation is in finding ambiguities in the spec document and bugs in the reference implementation. Porting copies the same mistakes.
- Alternative A: port the reference implementation function by function. Fastest, but with an unknown license it cannot be brought in, and its bugs get copied.
- Alternative B: never read the reference implementation's code (clean room). Leaves no way to match fixtures on details the spec document leaves open, and makes investigating disagreements expensive.

### D3. Remote and CI [Decided]

- **Decision:** Create a **Public** GitHub repository and run the §5 goals in GitHub Actions. Creating the repository was approved in this answer (created in P0-2). Because it is Public, the maintainer's working rules on document language require documents committed to the repository (this plan, the README, code comments, commit messages, comments in CI config) to be in English. `spec/` stays in Japanese as third-party original material. Before the first push, translate this plan into English and rewrite the messages of the existing local commits in English (P0-3). (2026-12-18, confirmed by the user)

The repository exists only locally. Pushing at phase gates and reading CI needs a GitHub repository (creating one is an operation that needs the user's confirmation).

- **Recommendation**: create a **Private** GitHub repository and run the §5 goals (both Node and Python) in GitHub Actions. Push at each phase gate, and read that run's result before moving on. Because it is Private, the plan and documents stay in Japanese (per the maintainer's working rules on document language).
- Alternative A: make it Public. Documents, code comments, and commit messages must be in English, which adds work to map them to the Japanese spec bundle.
- Alternative B: create no remote; phase gates just run all goals locally. Cannot detect environment differences (Python and shapely versions, and so on).

### D4. Scope of the CLI [Decided]

- **Decision:** Build a CLI used the same way as the reference implementation (`madori evaluate` (`--param`, `--changes`), `validate`, `build`), with the same arguments, default output paths, and exit codes. (2026-12-18, confirmed by the user)

- **Recommendation**: build one CLI used the same way as the reference implementation: `madori evaluate <src> [out] [--param k=v ...]`, `madori evaluate --changes <changes> [out]`, `madori validate <doc ...>`, `madori build <doc> [out]`. Match the reference implementation's default output paths (`build/<name>.resolved.yaml` and `.build.yaml` under the input's directory; in place if the input is already inside `build/`) and exit codes (1 on any error, with no output file written). It can replace the reference implementation in use.
- Alternative: no CLI, only a library API. Less work, but no test can exercise the real usage path other than the fixture comparison.

### D5. Package name and npm publishing [Decided]

- **Decision:** Name it `madori`, set `"private": true`, and do not publish to npm. (2026-12-18, confirmed by the user)

- **Recommendation**: set the `package.json` name to `madori` and `"private": true`, and do not publish to npm. Publishing is a separate decision.
- Alternative: use a scoped name (for example `@<own-scope>/madori`) and make it publishable. Adds publishing work (build output, shipping type definitions, choosing a license).

### D6. How fixtures are made [Decided]

- **Decision:** Write `conformance/export.py`, which runs the reference implementation and writes out inputs and outputs, and commit the results to `conformance/fixtures/`. TS tests do not call Python; they compare against this data. (2026-12-18, decided on the recommendation. All three reference test suites pass, and the example build outputs reproduce byte for byte, so the reference implementation can serve as an oracle. §3.3)
- What gets written out:
  1. **Recordings of the reference tests**: run `test_eval.py`, `test_rules.py`, and `test_build.py` with the entry points (the `evaluate` evaluation function, `eval_expr`, `render`, `apply_changes`, `validate`, `build`) swapped for recording wrappers, and write out every input passed and every result (a value or a rule code). More tests mean more fixtures.
  2. **Examples**: evaluation, validation, and build results for everything in `spec/examples/`.
  3. **Random extra cases**: expressions generated from a fixed seed (several hundred) and small planar polygons (area, net interior area, overlap tests), evaluated by the reference implementation.
  4. **Hand-written extra cases**: inputs placed in `conformance/cases/` (source documents, resolved documents, change documents, ruleset overrides). They verify claims not covered by the reference tests or the examples (such as S78 onward in §4). The reference implementation computes the expected values; never write expected values by hand.
- Keep inputs as **raw text** (to verify the provenance `source_sha256` and the YAML 1.1 vs 1.2 differences (D13)).
- Record each reference test suite in its own process (because `test_build.py` changes `geom.ARC_TOL_MM` and never restores it), deepcopy inputs before calling an entry point (because `validate` writes `geo` into its input), and replace absolute temp directory paths with `<tmp>` (so each export does not produce a diff).
- Entry points to record: `eval_expr`, `render`, `to_json`, the evaluation entry point, `Evaluator.rename`, `transform`, `apply_changes`, `validate`, `build`, `geom.offset_ring_area`, `geom.edge_points`. Measure the minimum record count per entry point in P1-1, fix it in `export.py`, and fail when a count falls below it (S76).
- Pin the reference implementation's versions in `conformance/requirements.txt` (PyYAML 6.0.5, shapely 2.2.0, jsonschema 4.26.0, referencing 0.37.0).
- Alternative: copy the Python tests into TS by hand. The expected values would come from manual work, and copying mistakes could not be detected.

### D7. Numbers [Decided]

- **Decision:** Hold rationals as a `bigint` numerator and denominator. Read YAML integers as `bigint` using `yaml`'s `intAsBigInt`; turn decimals into rationals via the shortest decimal form of the JavaScript number (`String(x)`). (2026-12-18, decided on the recommendation. The reference implementation does the same conversion for decimals with `Fraction(repr(v))` (`spec/tools/evaluate.py:321-327`), so `0.1` becomes `1/10`. Reading integers as numbers rounds them above 2^53 and disagrees with Python)
- Alternative: parse numbers directly from the YAML token strings. Equally exact, but needs custom tag handling in the `yaml` package and is more complex.

### D8. Geometric tests [Decided]

- **Decision:** Implement them ourselves. Do area and topology, overlap, and inside/outside tests for straight-edged polygons exactly, with integers and rationals; for arcs, follow SPEC 8.2 and approximate them with polylines that deviate from the arc by at most 0.5 mm. Compute areas, net interior areas, and azimuths involving arcs in double precision (SPEC 3.6). (2026-12-18, decided on the recommendation. SPEC 3.6 and 8.2 require integer-based tests, which floating-point geometry libraries (JSTS and others) cannot meet. JSTS is EPL/EDL and a heavy dependency)
- The reference implementation uses shapely (floating point), with a `buffer(0.5)` tolerance and a threshold of "overlap area greater than 1 mm²" (§8). When results disagree with the fixtures, follow D9.
- Alternative: use JSTS and mimic the reference implementation's thresholds. Easier to match the fixtures, but departs from what the spec document requires.

### D9. When the spec document and the reference implementation disagree [Decided]

- **Decision:** Implement what the spec document says. Do not loosen tests for cases that do not match the fixtures; instead, record each one in `conformance/divergences.yaml` as an exception with "case, spec section, reference behavior, TS behavior", and report them to the user at each phase gate. Where the spec document is silent too, match the reference implementation, and add that point to §4 as an S item. (2026-12-18, decided on the recommendation. Based on SPEC 2.2, "the spec document governs")
- Each entry in `divergences.yaml` has these required fields: case, spec section, reference behavior, TS behavior, and **the name of the TS test that checks the spec-conformant behavior**. If an exception case starts matching the reference implementation, the comparison fails (no stale exceptions are kept).
- For last-unit differences in double precision (allowed by SPEC 3.6), `export.py` computes the mathematical value with `mpmath`, and only cases whose distance to the rounding boundary lies within the 3.6 tolerance (10⁻⁶ mm², 10⁻⁹°) are automatically made exceptions of kind `float-last-unit`. In addition, `export.py` reruns the arc computations with correctly rounded trigonometry and records, in `float_check.correctly_rounded`, every site where the reference value differs; the comparison accepts the TS value at such a site only when it equals the correctly rounded value. No human judgment is needed, and no entry in `divergences.yaml` is written for these.
- Alternative: always match the reference implementation. A second implementation would cement behavior that contradicts the spec document.

### D10. SHA-256 and reading external files [Decided]

- **Decision:** The core uses `@noble/hashes` (MIT) for synchronous SHA-256, and reads files through a caller-supplied function `readFile(path): Uint8Array`. The CLI implements it with `node:fs`. (2026-12-18, decided on the recommendation. To run the core in a browser, it cannot reference `node:crypto` or `node:fs` (S70). WebCrypto is asynchronous and would prevent keeping evaluation a synchronous function)
- Alternative: make the core asynchronous and use WebCrypto. The whole API becomes Promises, and tests get harder to write.

### D11. Bringing in definition data [Decided]

- **Decision:** `conformance/export_model.py` writes text fields, reference fields, space kinds and categories, vocabularies, feature mappings, and so on from `spec/definitions/model.py` to `src/core/generated/model.json`. Do not copy them by hand. Read the JSON Schemas directly from `spec/schemas/`. (2026-12-18, decided on the recommendation. Per SPEC appendix B, `definitions/` is the single source of truth, and hand copies drift)

### D12. Project layout and test tools [Decided]

- **Decision:** One npm package (ESM). Type-check with `tsc --noEmit`, test with `vitest`, run the CLI and scripts with `tsx`. Runtime dependencies are only `yaml` (YAML 1.2), `ajv` (2020-12), and `@noble/hashes`. Add `esbuild` as a dev dependency (to check that the core bundles for the browser, S70). Do not add `ajv-formats` (the schemas contain no `format`, and the reference implementation does not check formats either). (2026-12-18, decided on the recommendation. A prototype confirmed that `ajv/dist/2020` loads all seven bundled schemas and passes all seven examples. §3.2)
- Alternative: a monorepo (core and CLI as separate packages). There is one consumer today, so splitting has no benefit.

### D13. Reading YAML [Decided]

- **Decision:** Read YAML 1.2 (core schema). (2026-12-18, decided on the recommendation. SPEC 3.1 specifies "YAML 1.2 that yields the same data as JSON". The reference implementation reads with PyYAML's `safe_load` (YAML 1.1), so it disagrees on values such as `yes` and `on`, unquoted dates (a date type in PyYAML), `010` (octal in 1.1), and `1e3` (a string in PyYAML). List these in §8, and verify them with TS tests that hold the spec-conformant expected values)

### D14. Units of comparison with the reference implementation [Decided]

- **Decision:** Compare in the following units. (2026-12-18, decided on the recommendation. SPEC 2.2 only requires the validator to "report what it finds along with the code"; it does not specify how many reports per location, their order, or their wording)
  - Evaluation failures: rule code and path (SPEC 6.1).
  - Validation results and the `issues` of build outputs: the **set** of `(severity, code)` (count and order are not compared). jsonschema and ajv count errors differently for SCH-01, so only its presence is compared. Message wording is not compared.
  - Everything else in resolved documents and build outputs: compare fully as data (ignore key order, compare array order). Only `provenance.evaluator` and `build.generator` are not compared. `build.source` is passed as an API argument and compared (S71).
- Alternative: compare as multisets. The spec document does not specify counts, so this would copy the reference implementation's check order and repetition, and produce a flood of exceptions.

### D15. Passing definition data to the core [Decided]

- **Decision:** The definition data the core uses at run time (the seven schemas, `model.json`, the list from `rules.yaml`, vocabulary categories, the default ruleset `jp-fair-display`) is written as JSON to `src/core/generated/` by `conformance/export_model.py`, and the core imports it. The ruleset can be overridden by an argument to `build`; when omitted, the bundled one is used. (2026-12-18, decided on the recommendation. The core cannot read files (S70), so the data must be part of the bundle)

### D16. Version numbers [Decided]

- **Decision:** The `version` in `package.json` is `0.1.0`. The generator written into build outputs is `{name: "madori-ts", version: <version from package.json>}`, and the evaluator is `{name: "madori-ts-evaluator", version: same}`. (2026-12-18, decided on the recommendation. The project has no versioning rules, and this is the first version)

### D17. Language of validation and evaluation messages [Decided]

- **Decision:** Messages from the TS implementation (validation reports, evaluation errors, CLI output) are in English. The comparison does not compare message wording (D14), so there is no need to match the reference implementation's Japanese. (2026-12-18, decided on the recommendation. With D3 making the repository Public, others read the strings in the code too. Japanese names such as space kinds are kept as data in `spec/vocab.ja.json` and can be used for display)
- Alternative: use the same Japanese messages as the reference implementation. Easier for users of the spec to read, but mixes languages with the rest of the repository.
---

## 3. Current state (2026-12-18)

### 3.1 Foundation of the target

- This repository was created for this plan. It contains only `spec/` (the spec bundle), with a single commit, `b6ef7b1 Import madori 1.0 spec bundle`.
- Node v24.22.3, npm 12.2.3 (no pnpm). Python 3.14.10 (the system has no shapely; CI and local runs install `pyyaml shapely jsonschema referencing` into a venv).

### 3.2 Libraries used (checked against the npm registry and with prototypes)

| Library | Version | License | Confirmed facts |
| --- | --- | --- | --- |
| `ajv` (`ajv/dist/2020`) | 8.20.0 | MIT | Registered the bundled `spec/schemas/*.schema.json` (`$schema` is 2020-12; they use `if`, `oneOf`, `anyOf`, `not`, `propertyNames`) with `strict: false`, and all seven resolved documents in `examples/` passed |
| `yaml` | 2.9.1 | ISC | `parse(src, {version: "1.2"})` reads YAML 1.2 |
| `@noble/hashes` | — | MIT | Check in §3.4 |
| `typescript` | 7.0.2 | — | Latest is the 7 line. Check in §3.4 |
| `vitest` | 5.1.2 | MIT | — |
| `tsx` | 4.23.16 | MIT | — |
| `esbuild` | — | MIT | Check in §3.4 |

### 3.3 Reference implementation behavior (confirmed by running it in a venv)

- `test_eval.py`: 90 passed, 0 failed, rule-code checks 98 / 98. `test_rules.py`: 80/80 detected as expected. `test_build.py`: 31/31 matched.
- Regenerating `examples/build/` with the appendix B commands gives a **byte-for-byte match** with the bundled files. Running `gen.py` produces no diff in `spec/`.
- Validating `examples/house.yaml` and `examples/1r.yaml` gives 0 errors and one warning `EDG-02` (what lies beyond a wall is unknown) each.
- Validation reports are a list of `(severity, code, message)` with no location (path) (`validate.py:35-47`). Evaluation errors carry a code, a path, and a message (`EvalError` in `evaluate.py`).
- Build outputs have `build` (generator, ruleset, source file, version), `units`, and `issues` (`build.py:379-388`).
- Numbers become rationals via `Fraction(repr(float))` (`evaluate.py:321-327`).
- `EDG-02` and `EQP-02` have severity error in `rules.yaml`, but are reported as warnings in their parenthetical cases (what lies beyond the wall is unknown; height is unknown so the check cannot be decided) (`validate.py:599`, `:350`).
- SCH-01 reports every error from jsonschema's `iter_errors`, one by one, in path order (`validate.py:554-556`).
- `--param` values are parsed as YAML (`evaluate.py:904`). `per_floor=8` becomes a number.
- Template formatting uses Python's `format(int(v), fmt)`: `{n:3}` pads with spaces, and a negative number in `{n:03}` becomes `-03` (`evaluate.py:365`).
- The reference tests use absolute temp directory paths (`test_eval.py:49`), leave `geom.ARC_TOL_MM = 0.001` unrestored (`test_build.py:79`), and write temporary files into `spec/examples/` and then delete them (`test_eval.py:216,256`).
- Geometry uses shapely: `buffer(0.5)` for inside/outside tests and "intersection area > 1" for overlap tests (`validate.py:184,297,356,516,654,672,697`).

### 3.4 Assumptions to check when starting

- **Recording by swapping functions works**: `test_rules.py` imports the function with `from validate import validate` and runs its tests at the top level. The assumption is that `export.py` can record by replacing the function in the `validate` module before importing `test_rules`. If that fails, `export.py` iterates `test_rules.CASES` (a list of `(code, title, breaking function)`) directly. `test_eval.py` writes external libraries to a temp directory, so the recording also writes out the contents of the files read.
- **`yaml`'s `intAsBigInt` reads integers as `bigint` and decimals as `number`**. If not, write a custom tag that builds numbers from the token strings.
- **`esbuild` can bundle `src/core/index.ts` with `platform: "browser"`, and the bundle runs in a `node:vm` context with no Node globals**.
- **`mpmath` installs in the venv and can compute the distance to the boundary for D9**. If not, write `float-last-unit` exceptions into `divergences.yaml` by hand and ask for confirmation in §10.
- **With TypeScript 7, `tsc --noEmit` works alongside `vitest` and `tsx`**. If not, pin the latest TypeScript 5.
- **`@noble/hashes`'s synchronous `sha256` works under ESM**. If not, write a pure TS SHA-256 and verify it with the NIST test vectors.
- **Double-precision build values** (arc areas, net interior areas, azimuths) computed with TS `Math` equal the reference implementation's (Python `math`). **Checked in P2-2: it does not hold.** Over 200,000 random arguments, V8's `Math.sin`, `asin`, `atan2`, and `hypot` differ from Python in the last unit for 3–34% of inputs. `src/core/geom/float.ts` therefore uses correctly rounded (double-double) trigonometry and CPython's `vector_norm` procedure for `hypot`/`dist` (0 mismatches with Python). A difference remains only where glibc itself is not correctly rounded (about 0.15% of arguments); the fixtures record the correctly rounded value at those sites and the comparison accepts it automatically as `float-last-unit` (D9).
- **Arc polylines in exact predicates** (P2-2): arc approximation points are snapped to a 1/1024 mm grid and fed to the exact predicates; the approximation tolerance is 0.5 − 1/1024 mm so the total stays within 0.5 mm (S55). Points are computed from the endpoint with the smaller coordinates, so the spaces on both sides of an arc edge share the same polyline and only touch (S54).
- **Expansion limit** (P3-1): repeats are generated lazily, so a large range filtered by `when` uses no memory, but a huge range that yields almost nothing (for example `1..10^12` with a false `when`) does not finish when counted after `when` as the spec requires.
- **Template width** (P3-1): `{n:007}` gives `0000007`, as in Python (the width `07` reads as 7) (S86).
- **`yaml` package** (P3-1): `mapAsMap: true` keeps non-string keys so EVL-12 can be raised; `logLevel: "error"` silences warnings about unknown tags.
- **G-MD-LAYER** (P3-1): the pattern matches the bare words `require` and `process`, so `src/core` cannot use them even in comments.
- **Change documents where the spec is silent** (P3-3): the reference raises an uncaught exception for malformed changes; the TS implementation returns a code instead. A malformed change, a negative or out-of-range array index in `set.path`, a path through a scalar, or an `add` whose `collection` is not an array gives CHG-01 at `["changes", i]`; a missing `base` field or an unreadable base file gives CHG-02 at `["base"]`; a base that is not a YAML mapping gives CHG-04; a non-mapping `replace.value` gives CHG-03. `remove` of an element held under a mapping key deletes that key (the reference silently succeeds; no fixture covers it). CHG-04 counts only errors, not warnings, as the reference does.
- **Schema stage location** (P3-3): `src/core/validate/schema.ts` (`schemaIssues`) and `src/core/validate/issue.ts` were created in P3-3 so that change documents could be checked before the validator exists; P4-1 builds on them. Until P4-G, `applyChanges` checks only the schema stage, so `changes/test_eval-0006.json` (a removal that leaves a dangling `face`, EQP-01) waits for P4-G.
- **Component transforms** (P3-2): `components.ts` transforms coordinates with exact rationals (mirror, rotate, then add `at`), because `geom/transform.ts` takes `number` and would lose decimal coordinates such as 0.5. Library paths are joined to the entry file's directory and normalized as POSIX paths before `readFile`.
- **Component details decided by the reference** (P3-2): error paths inside a component body use the name as written in the include (`["components", "lx.c", ...]`); the body is walked in the fixed order nodes, edges, spaces, openings, fixtures, equipment, include; checks run in the order name, existence, cycle, `as`, parameters, body fields, body expansion, then `at`/`rotation_deg`/`mirror`. Inputs on which the reference crashes get codes instead: a non-mapping component body is EVL-12, a malformed library or import entry is EVL-09, a missing `component` or `as` is EVL-03. The TS implementation is stricter than the reference on `at` (exactly two integers, booleans rejected) and on `rotation_deg: false` (rejected); no fixture covers these.
- **Validator plane model** (P4-1): `src/core/validate/model.ts` (`buildModel`, `Plane`, level, storey, and placement helpers) is shared by the validator groups and the builder. It is always built; elements it cannot build (missing nodes, zero-length edges, unclosed or invalid spaces) are recorded as facts, and checks that need a shape skip them. All regions are in grid units (mm × 1024).
- **REF details decided by the reference** (P4-1): references reported by a dedicated rule do not also give REF-01/REF-02 (`face` → EQP-01, `into` → OPN-04, `circuit` → ELE-01, `controls` → ELE-03, `spec.to_level` → STR-01, `spec.stairs` → STR-03, layout `level`/`space` → LAY-01). A fixture or equipment item pointing at an existing space whose ring does not close gives REF-01 (LAY-01 for furniture), as in `validate/test_rules-0025.json`. Where the TS implementation is closer to the spec than the reference (no fixture covers these): opening, fixture, and equipment references are looked up in the same plane, and a reference to another kind of element in the same scope gives REF-02 (the reference gives REF-01); `placement.floor` is always checked in buildings with floors.
- **Plane rules decided by the reference** (P4-2; all confirmed by fixtures): the EDG-02 warning (S79) is given only on storey levels, not on mezzanines, hole edges, or in buildings with floors. A node of another id at an edge endpoint's position gives GEO-03. "Other than at nodes" in GEO-04 compares endpoint positions, not ids, so two straight edges joining the same node pair give GEO-04 as well as GEO-02. A virtual edge with a space on one side only on a building floor gives BLD-08, not EDG-01. EDG-03 is given only when every adjacent space is outdoor (common areas are not outdoor). EDG-04 and EDG-05 treat common areas as outdoor.
- **Unit rules** (P4-3): positions along an edge are held as integers in half-millimetres; comparisons with a straight edge length √D and with a sloped ceiling use exact surd signs (`src/core/geom/surd.ts`); only positions on arcs use doubles (an arc length r*θ is transcendental, so it never equals a half-integer). Fixture and furniture footprints are exact on the grid when `front_deg` is a multiple of 90° (all fixtures are), otherwise corners are snapped to the 1/1024 mm grid (`src/core/geom/footprint.ts`). Decided by the reference and confirmed by fixtures: EQP-02 treats touching ends as not overlapping and includes both height ends; equipment width is `spec.width_mm`, else 0; outdoor spaces and voids without a ceiling have an unknown ceiling for OPN-06/EQP-07; MEZ-03/MEZ-04 use the highest point of a sloped ceiling. Closer to the spec than the reference (no fixture covers these): EQP-04 rejects any `quantity` on positioned equipment, including 1 (SPEC 4.12); H3D-01 to H3D-03 and OPN-06 also apply on building floors; STR-01 is checked even when the space ring does not close; ELE group ids are a separate namespace from switch ids; a non-window opening with no space on either side has an unknown bottom. Not fixed (same as the reference): H3D-03 checks sloped ceilings at vertices only, so a lower point along an arc edge is missed.
- **Placing unit shapes** (P4-4): a unit's space shapes are placed by transforming the nodes (mirror, rotate, translate; mirroring flips sagitta signs) and only then approximating arcs (`placedRegion` in `building.ts`). Moving grid points after approximation (`placeRegion` in `model.ts`) fixes the arc's starting endpoint before the transform, so an arc shared with a building floor can stop matching and touching shapes appear to overlap (S54). `placeRegion` is now used only to move a building onto the site (SITE-04); the builder (P5-1) must place unit shapes the `placedRegion` way. BLD-08 coverage is exact (`src/core/geom/cover.ts`): the virtual edge is split at every crossing with the unit outlines, and each piece's midpoint must lie inside a unit or on a unit edge running the same way. Closer to the spec than the reference (no fixture covers these): ROOF-02 also checks planes that failed ROOF-01; BLD-08 checks every building floor even with duplicate numbers; BLD-03 tells units apart by position; EXT-01 also counts the site's `fudosan_ids` (SPEC 10.3). Decided by the reference: ROOF-01 rejects heights for nodes not on the boundary; a roof plane with collinear boundary points is not a plane; a building without floors is placed on the site through its single unit, mirrored only; the roof is not part of the building's extent.
- **Change documents and the validator** (P4-G): `applyChanges` now validates with the full validator, so `changes/test_eval-0006.json` (dangling `face`, EQP-01 → CHG-04) passes.
- **Builder** (P5-1): "what lies beyond" a wall is decided by snapping the probe point to the 1/1024 mm grid and calling `locatePoint`; a point on a boundary is not inside. Other units are placed with `placedRegion`. Decided by the reference (the spec is silent): an inner outline that is not a valid polygon also gives DRV-01; a feature added without `status` blocks the same feature with a `status`; connections list each level's openings, then its virtual edges; the default ceiling height is not used for voids and outdoor spaces; `build.source` is `null` when omitted. Closer to the spec than the reference (no fixture covers these): left-behind fixtures are listed apart from features (9.7; the reference counts them as features); `common_area` is decided by the building floor's common spaces only (9.6); other units' spaces are tested with their holes. No fixture has an odd doubled area, so the half-up rounding of S56 is checked only by the TS tests. The window filter for outdoor/common spaces in 9.5 cannot affect the output (see the S95 row) and was removed.
- **Rules** (P5-2): decided by the reference (the spec is silent): each rule is checked in the order shape (EVL-12 at `["rules", i]`), `when` starting with `=` (EVL-12), condition syntax (EVL-01), unknown facts (EVL-02), then for each `add` item its shape and `level` (EVL-12), layer separation (EVL-10 at `["rules", i]`), and EVL-13; only after all rules are checked is the document without rules built (EVL-16 at `["rules"]`); then each unit's conditions are evaluated (null → EVL-15, non-boolean → EVL-03), and each new type checks id clashes (EVL-12 at `["rules"]`) and the target level (EVL-02). Facts come from a build with the default ruleset. Closer to the spec than the reference (no fixture covers these): EVL-13 also inspects templates and repeat ranges, not text fields or `ext` (the reference regex-scans a YAML dump); new type ids are checked against every building's written type ids (document scope, 3.2); inputs the reference crashes on get EVL-12. S39 and the rules part of S89 are caught only by the TS tests, not by any fixture.
- **CLI** (P5-3): `bin` points to `src/cli/madori.mjs`, which loads `src/cli/main.ts` through tsx's `register()`; Node 24's type stripping cannot run `src` because constructor parameter properties (for example in `Rational`) are not erasable syntax. The CLI reads validate and build inputs with the core's internal `parseSource`/`sourceToData` (YAML 1.2), since the public API has no document reader. YAML output uses a custom decimal tag with a `test` (so numbers never use exponent notation; a non-finite-decimal rational throws), `compat: "yaml-1.1"` (quotes values such as `yes` and dates so PyYAML reads them back the same), and `aliasDuplicateObjects: false`; short sequences are written on one line under the reference's conditions. The reference `build.py` reads the TS-written `apartment_reform.resolved.yaml` and produces the bundled build output byte for byte (apart from the header comment). Decided without the spec (overridable): stricter argument handling (extra positional arguments, `--param` without `=`, and `--changes` with `--param` print usage and exit 1); `build` creates the output directory only on success; `validate` reports unreadable files and keeps validating the rest (exit 1); `validate` prints totals per severity. `G-MD-EXAMPLES` also runs `madori validate` on every build input and requires exit 0; `determinism.sh` fails if any command fails.
- **Quarter-turn transforms** (P2-2): `transformVector` rotates by 90° multiples exactly (swap and negate); the reference uses `cos`/`sin`, which leaves a 6e-17 error. This can matter only on an exact 8-direction boundary (S62).

---

## 4. Behavior specification

Each verifiable claim is one item with one claim, prefixed with `**S<n>**`. The parenthesis in each item names the SPEC section.

### 4.1 Loading and numbers

- **S1** Read documents as YAML 1.2. The values `yes`, `no`, `on`, `off` and an unquoted `2026-12-14` are strings, `1e3` is the number 1000, and `010` is 10 (3.1, D13).
- **S2** Number literals become exact rationals. `=0.1 + 0.2 == 0.3` is true, and an integer literal of 2^53 + 1 is not rounded (5.2, D7).
- **S3** A source document with a non-string key is rejected with EVL-12 (3.1).
- **S4** A top-level key other than `madori`, `listing`, `site`, `buildings`, `params`, `components`, `imports`, `rules`, `provenance` is EVL-12 (6.2).
- **S5** Using a reserved word (`params`, `components`, `imports`, `rules`, `repeat`, `when`, `cases`, `include`) outside its allowed place is EVL-12 (5.1).
- **S6** The contents of `ext` are not evaluated and are copied as is (5.1).

### 4.2 Expressions

- **S7** Parse expressions with the SPEC 5.3 grammar; an expression that does not match the grammar is EVL-01.
- **S8** `+ - * /` are exact rational operations; `//` is floor(a÷b) and `%` is a − b×floor(a÷b) (5.3).
- **S9** Division by zero is EVL-03.
- **S10** Operations and comparisons on values of different kinds (`1 + true`, `1 == "a"`) are EVL-03.
- **S11** `and` and `or` evaluate left to right and do not evaluate the right side once the result is known. `if(c, a, b)` does not evaluate the branch not taken.
- **S12** The functions `min`, `max`, `abs`, `floor`, `ceil`, `round_half_up` compute as in the 5.3 table.
- **S13** `years_since(ym)` returns full years up to `as_of` (it increments on the same month and day; `YYYY-MM` is taken as the 1st of that month), and is EVL-11 when there is no `as_of`.
- **S14** Undefined names and functions are EVL-02.
- **S15** An expression result is written as an integer if it is an integer, as a decimal if it is a finite decimal, and otherwise (such as 1/3) is EVL-03.
- **S16** In text fields (the list in 3.5), a value starting with `=` is not an expression.

### 4.3 Templates

- **S17** Replace `{expr}` with a value (an integer or a string). Any other value is EVL-03.
- **S18** The format in `{expr:format}` is only `0?[0-9]+`; anything else, and an unclosed brace, is EVL-07. `{{` and `}}` become literal braces.
- **S19** Keys of node tables and height tables are also evaluated as templates.
- **S20** Replacement happens once; an `=` or braces appearing in the result are not evaluated.

### 4.4 Parameters, repetition, branching, the array form of nodes

- **S21** Parameters are evaluated in dependency order, independent of the order written. A cycle is EVL-04.
- **S22** If a parameter with choices has a value (including after overriding) not among its choices, it is EVL-14.
- **S23** Only parameters present in the source document can be overridden; an unknown name is EVL-02.
- **S24** Using `unit` or `building` as a parameter name is EVL-12.
- **S25** `repeat` expands earlier variables as outer loops; a range is written as `"a..b"` (inclusive at both ends; zero items if start > end) or as an array of values.
- **S26** A malformed range (not an integer, and so on), and the **running total across the whole document** of elements expanded from one source document exceeding 100,000, are EVL-06.
- **S27** `when` skips combinations where it is false; a non-boolean is EVL-03.
- **S28** `cases` takes the value of the first `then` whose condition is true; with no `else`, it is EVL-05.
- **S29** The array form of nodes is converted to a table; a duplicate id is EVL-17.

### 4.5 Components and external libraries

- **S30** Missing or extra component parameters, a nonexistent component, and an import cycle are EVL-08.
- **S31** Prefix ids defined inside a component with `{as}_`, rewrite only references that point to ids inside the component, and leave other references unchanged (5.9 item 3).
- **S32** Transform coordinates in the order mirror → rotate → `at`. Mirroring flips the sign of the sagitta and the fixture facing direction (θ → 180° − θ); rotating changes the facing direction. `offset_mm` and heights do not change (5.9 item 4).
- **S33** Elements added by components come after the including document's elements, in `include` order (6.3).
- **S34** An external library whose SHA-256 does not match, or whose file is missing, is EVL-09.
- **S35** Library components cannot reference the document's parameters (doing so is EVL-02).

### 4.6 Rules

- **S36** Build the condition facts (11 kinds, such as `unit.corner`) from the build results, and evaluate the conditions (5.11).
- **S37** A rule that adds elements of a kind used to compute the facts its own condition reads is EVL-10.
- **S38** An expression in the added content that references `unit.…` or `building.…` is EVL-13.
- **S39** A condition whose value is unknown (null) is EVL-15.
- **S40** If the document expanded without rules is not conformant under validation, it is EVL-16.
- **S41** Units with the same set of matched rules use the same new layout type `{original id}__{rule id}…`; original layout types that are no longer used disappear, and the new types are ordered by the first appearance of their units (5.11, 6.3).
- **S42** Record the unit ids per rule in the provenance `rules_applied`.

### 4.7 Provenance, idempotence, determinism

- **S43** Write `evaluator`, `source_sha256`, `params` (final values), and `imports` (SHA-256 per alias) into the provenance (4.10).
- **S44** Evaluating a conformant resolved document as a source document yields the same document except for provenance (6.4).
- **S45** Evaluating and building the same input twice yields identical output bytes (6.1).

### 4.8 Change documents

- **S46** Apply `set`, `add`, `remove`, `replace` in the order written (chapter 7).
- **S47** If the target is not uniquely determined it is CHG-01; if the base SHA-256 does not match it is CHG-02; if `replace` changes an id it is CHG-03; if the result is not conformant it is CHG-04. In every case, nothing is applied.
- **S48** Append the change document's SHA-256, in order, to the provenance `changes`.

### 4.9 Validation

- **S49** If an earlier stage (schema → validation) is not conformant, later stages do not run (8.1).
- **S50** The schema stage uses `spec/schemas/madori.schema.json`; violations are SCH-01.
- **S51** For every code in `spec/definitions/rules.yaml`, the fixtures contain at least one case where the TS implementation emits that code.
- **S52** Each code's severity (error, warning, info) is as in `rules.yaml`. Exception: EDG-02 and EQP-02 are warnings in their parenthetical cases (S79, S80).
- **S53** Validation results (the set of `(severity, code)`, D14) match the reference implementation in every fixture case (except D9 exceptions).
- **S54** Overlap and inside/outside tests are done exactly on integer-coordinate polygons; boundaries that only touch do not overlap (8.2).
- **S55** Arcs are tested via a polyline approximation that deviates from the arc by at most 0.5 mm (8.2).

### 4.10 Build

- **S56** The area of a space with only straight edges is twice the shoelace area as an integer, halved and rounded to an integer in mm² (9.1).
- **S57** For arc edges, add or subtract the segment area (r²/2)(θ − sin θ) depending on the direction of the bulge (9.1).
- **S58** Floor area is the sum excluding the outdoor and common-area categories and the kinds in `excluded_from_floor_area` (9.1).
- **S59** Net interior area follows the 9.2 procedure; if any edge has an unknown wall thickness, it is not produced and DRV-01 is reported.
- **S60** Tatami count (jo) is floor(area×10÷1,620,000)÷10, and tsubo count is floor(area×3,025÷10⁸)÷100 (3.6).
- **S61** Layout notation (madori notation, such as 2LDK) is built with the 9.4 procedure; with 0 habitable rooms it is not built and DRV-02 is reported; when a room falls short of the threshold, it is downgraded and DRV-03 is reported.
- **S62** A unit's orientation is decided by the 9.5 window selection; the azimuth is rounded half up to 0.1°, and the 8-point direction is decided from the unrounded value, with boundaries belonging to the clockwise side.
- **S63** If a habitable room's window area falls short of 1/7 of its floor area, it is DRV-05; if any window has an unknown height, the check is skipped and DRV-04 is reported.
- **S64** For buildings with building storeys, compute what lies beyond walls, exterior-exposed lengths, corner units, and top floors as in 9.6.
- **S65** For buildings without building storeys, what lies beyond walls and corner units take the input values as is.
- **S66** Features are built with the 9.7 mapping; `absent` is not counted, and `left_behind` goes into a separate list.
- **S67** Connections list, for each non-window opening and each virtual boundary, the spaces on both sides (`exterior` if none).
- **S68** Record the ruleset's id and version in the build output (9.8).
- **S69** The build output matches the reference implementation as data in every fixture case (units of comparison per D14; except D9 exceptions).

### 4.11 Wiring, API, CLI

- **S70** The core (`src/core/`) does not reference Node APIs (`node:*`, `fs`, `path`, `crypto`, `process`).
- **S71** The public API is `evaluate(source, opts)`, `applyChanges(changes, opts)`, `validate(doc)`, `build(doc, opts)` (`opts.ruleset` and `opts.source`); external files are read through `opts.readFile` (D10, D15).
- **S72** The CLI (D4) behaves like the four appendix B commands for evaluation, change documents, validation, and build, with the same arguments, default output paths, and exit codes.

### 4.12 Fixtures and invariants

- **S73** `spec/` is not changed.
- **S74** Fixtures are made only by `conformance/export.py`, and running it again produces no diff.
- **S75** The definition data `src/core/generated/model.json` is made only by `conformance/export_model.py`, and running it again produces no diff.
- **S76** The fixtures contain every input and result of the entry points (the D6 list) called by the three reference test suites (the record count per entry point is at least the minimum fixed in `export.py`).
- **S77** The comparison machinery (`scripts/conformance.ts`) fails on fixtures with one expected value changed.

### 4.13 Claims added by the audit

Claims in SPEC that affect conformance, and claims SPEC leaves open that the reference implementation decides (added to §4 per D9).

- **S78** When evaluation, a change document, or a build fails, the CLI writes no output file.
- **S79** For a wall with a space on only one side and an unknown `beyond`, EDG-02 is reported as a warning.
- **S80** When wall-mounted equipment overlaps an opening horizontally and the check cannot be decided because the height is unknown, EQP-02 is reported as a warning.
- **S81** The build uses the ruleset values (`excluded_from_floor_area`, `dk_min_jo_tenths`, `ldk_min_jo_tenths`, `daylight_ratio`, `corner_min_exposure_mm`, `corner_min_angle_deg`), and changing them changes the result (start of chapter 9).
- **S82** The builder rejects non-conformant resolved documents. The API returns an error, and the CLI exits with code 1 and writes no output file (start of chapter 9, 2.1).
- **S83** A repeat variable is usable only inside its element (including nested ones), and an inner variable with the same name takes precedence (5.6).
- **S84** Other components in the same library can be included by name alone, without an alias (5.10).
- **S85** Writing an id identical to a layout type id created by rules (one containing `__`) is EVL-12 (3.2).
- **S86** The template format `{n:3}` pads with spaces and `{n:03}` pads with zeros; negative numbers are padded after the sign (`-03`).
- **S87** A function called with the wrong number of arguments is EVL-01.
- **S88** Invalid values for an include's `rotation_deg`, `at`, or `mirror` are EVL-03.
- **S89** Fields not allowed in a component body, malformed rules, and other keys mixed into `cases` are EVL-12.
- **S90** A library file without `madori_library` is EVL-09.
- **S91** For a source document with several errors, report the same single error as the reference implementation (parameters are evaluated in name order and the first hit is reported).
- **S92** An evaluation failure returns a rule code and a path, and the path matches the reference implementation (6.1, D14).
- **S93** For the window deciding a unit's orientation, when widths are equal, choose the opening whose id comes first in lexicographic order (9.5).
- **S94** If the space in the kitchen category has no window, choose from the windows of the largest habitable room (lexicographic id order on ties) (9.5).
- **S95** A window of a habitable room that opens onto an outdoor space (such as a balcony) still counts for facing; the 9.5 exclusion applies only to windows of outdoor or common spaces, which the facing search never visits (decided by the reference; `case-build-facing_room_to_balcony_window`).
- **S96** A unit is a corner unit when at least two directions have an exterior-exposed length of 1,820 mm or more, and two of them differ by 60° or more. The difference is measured across 0° (350° and 10° differ by 20°) (9.6).
- **S97** Exterior-exposed lengths are summed per direction after rounding the outward true azimuth half up to 1° (9.6).
- **S98** `--param` values are parsed as YAML (`per_floor=8` is a number).
- **S99** The `path` of a change document's `set` can use `.`-separated nesting and array indices (chapter 7).
- **S100** A change document's `add` creates the array if the parent has none.
- **S101** Each of the 11 condition facts for rules (the 5.11 table) is built as the build results dictate.
- **S102** A level that receives a rule's additions holds all three lists (`openings`, `fixtures`, `equipment`), with an empty list for kinds the rule does not add (decided by the reference).
- **S103** `provenance.rules_applied` lists every rule, with an empty list for a rule that matches no unit (decided by the reference; `case-rules-rule_no_units_hit`).
- **S104** A source document, library, change document, or `--param` value that uses a YAML anchor, alias, or tag (standard tags such as `!!str` included) is rejected with EVL-12 at the path of the file being read (3.1; the reference expands aliases and applies tags, see `divergences.yaml`).
- **S105** A document whose `madori` major version (before the first `.`) is not `1` is rejected with EVL-12 at `["madori"]`; minor versions `1.x` are read, and a missing or non-string `madori` is left to the validator (SCH-01) (11; the reference accepts any version). Libraries still require `madori_library: "1.0"` exactly (EVL-09), as the reference does.

### 4.14 What is added or changed

| Kind | IDs and paths |
| --- | --- |
| Rule codes (to implement) | The 98 in `spec/definitions/rules.yaml`: EVL-01–17, SCH-01, 71 for ID, REF, GEO, ARC, EDG, OPN, FIX, EQP, H3D, MEZ, STR, UNT, BLD, ROOF, ELE, LAY, SITE, EXT, CHG-01–04, 5 DRV |
| CLI commands | `madori evaluate` (`--param`), `madori evaluate --changes`, `madori validate`, `madori build` (D4) |
| Public API | `evaluate`, `applyChanges`, `validate`, `build` (S71) |
| Generated data | `conformance/fixtures/**`, `src/core/generated/model.json` |
| New scripts | `conformance/export.py`, `conformance/export_model.py`, `scripts/conformance.ts`, `scripts/compare-examples.ts`, `scripts/check-codes.ts`, `scripts/determinism.sh`, `scripts/test-conformance-runner.sh` |
| Extra cases | `conformance/cases/` (D6 item 4) |
| Pinned dependencies | `conformance/requirements.txt`, `package-lock.json` |
| Documents | `README.md` |
| List of exceptions | `conformance/divergences.yaml` (D9; empty at first) |
| CI | `.github/workflows/ci.yml` (if D3 creates CI) |
| Existing files overwritten | None (`spec/` is not changed) |

### 4.15 Code layout

| Module | Contents |
| --- | --- |
| `src/core/num/` | Rationals (`bigint`), conversion from YAML numbers, output (S2, S15) |
| `src/core/expr/` | Lexer, parser, evaluator, functions (S7–S16) |
| `src/core/evaluate/` | Templates, parameters, repetition, branching, nodes, components, libraries, rules, provenance (S17–S45) |
| `src/core/changes/` | Applying change documents (S46–S48) |
| `src/core/geom/` | Exact polygon tests, arc approximation, area, net interior area, coordinate transforms, directions (S54–S57, S59, S62) |
| `src/core/validate/` | `index.ts` (stages and ordering), `schema.ts`, one file per rule group (`ids.ts`, `plane.ts`, `openings.ts`, `equipment.ts`, `heights.ts`, `building.ts`, `site.ts`, `layout.ts`) |
| `src/core/build/` | Build (S56–S69) |
| `src/core/generated/` | `model.json`, schemas, the rule list, the default ruleset (D11, D15) |
| `src/core/index.ts` | Public API (S71) |
| `src/cli/` | CLI (`node:fs` and `node:path` only here) |
| `conformance/` | Fixture export (Python), plus `fixtures/` and `divergences.yaml` |
| `scripts/` | Comparison, example comparison, code coverage check |
| `test/` | vitest tests |

---

## 5. Machine-checkable goals

There are no prerequisite goals. `BASE` below is `$(git merge-base HEAD main)`. `PY` is the venv's Python (`.venv/bin/python3`; P1-1 writes the setup steps into the `README`).
On failure, report which goal, which test, and which case failed.

### 5.1 Structure and data

| ID | Check command | Pass condition |
| --- | --- | --- |
| `G-MD-TYPES` | `npx tsc --noEmit` | Exit code 0, empty output |
| `G-MD-TEST` | `npx vitest run --reporter=json --outputFile=.cache/vitest.json && node -e 'const r=require("./.cache/vitest.json");process.exit(r.numFailedTests===0&&r.numTotalTests>0?0:1)'` | 0 failures, and the number run is not 0 |
| `G-MD-CONFORMANCE` | `npx tsx scripts/conformance.ts --json` | In the output, `failed` is 0, `checked` equals the total number of fixture cases, `divergences` equals the number of entries in `conformance/divergences.yaml`, `stale` (exception cases that match the reference implementation) is 0, and `incomplete` (exceptions missing required fields) is 0 |
| `G-MD-CODES` | `npx tsx scripts/check-codes.ts` (in `scripts/gates.sh` since P5-2) | The list of codes among the 98 in `rules.yaml` that the TS implementation has never emitted on the fixtures is empty |
| `G-MD-EXAMPLES` | `npx tsx scripts/compare-examples.ts` (copies `spec/examples/` to a temp directory and runs the CLI there) | For every example, the TS CLI output matches `spec/examples/build/` in D14 units. 0 mismatches, and `git status --porcelain -- spec/` is empty |
| `G-MD-FIXTURES-FRESH` | `$PY conformance/export.py && git status --porcelain -- conformance/fixtures` | Empty output |
| `G-MD-MODEL-FRESH` | `$PY conformance/export_model.py && git status --porcelain -- src/core/generated` | Empty output |
| `G-MD-SPEC-UNCHANGED` | `git diff --exit-code b6ef7b1 HEAD -- spec/ && test -z "$(git status --porcelain --untracked-files=all -- spec/)"` | No committed diff, no working-tree changes, and no untracked files. Keeps the spec bundle unchanged. The base is pinned to the import commit `b6ef7b1` (each phase merges into main, so a merge-base would hide past changes) |
| `G-MD-LAYER` | `git grep --untracked -nE "(from|import\\(|require\\()\\s*['\"](node:|fs|path|crypto|process|os|url|module)" -- src/core; git grep --untracked -nE '\\b(process|Buffer|__dirname|require)\\b' -- src/core` | 0 hits. So the core runs in a browser (S70). The run-time check is `test/layer.test.ts` |
| `G-MD-EXACT` | `git grep --untracked -nE 'parseFloat|parseInt|Number\(|Math\.' -- src/core/num src/core/expr src/core/geom/exact.ts src/core/geom/box.ts src/core/geom/surd.ts src/core/geom/cover.ts` | 0 hits. Keeps floating point out of exact computation (S2, S54) |
| `G-MD-DETERMINISM` | `scripts/determinism.sh` (in a temp directory, evaluates and builds every example with the CLI under both `TZ=UTC LANG=C` and `TZ=Asia/Tokyo LANG=ja_JP.UTF-8`, and compares with `cmp`) | All identical (S45) |
| `G-MD-ENGLISH` | `git grep -nP '[\p{Han}\p{Hiragana}\p{Katakana}]' -- . ':!spec' ':!conformance/fixtures' ':!conformance/cases' ':!src/core/generated'; git grep -nE '/hom[e]/|Documents/mador[i]' -- . ':!spec'` | 0 hits. Documents, code, and comments committed to the Public repository are in English, and no local paths appear (D3, D17). Excludes the third-party `spec/` and data exported from it. The brackets in `/hom[e]/` and `mador[i]` keep the pattern from matching this line itself |
| `G-MD-PYYAML` | `bash scripts/check-pyyaml-roundtrip.sh` (added after the P6-3 audit) | Every example output written by the TS CLI reads back with PyYAML `safe_load` as the same data, with the same number types, as the TS YAML 1.2 reader gives; 0 files differ |
| `G-MD-README` | `npx vitest run test/readme.test.ts` | The README's command examples run successfully in a temp directory, and the README mentions all of: the 4 public API functions, the 4 CLI usages, `--param`, `--changes`, default output paths, and how to regenerate the fixtures |
| `G-MD-RUNNER-SELFTEST` | `scripts/test-conformance-runner.sh` | `conformance.ts` fails on each of: fixtures with one expected value changed, an exception listing a case that matches, and an exception missing required fields; and passes once restored (S77) |
| `G-MD-CI` | `gh run view <run-id> --json conclusion -q .conclusion` | `success` (only if D3 creates CI) |

### 5.2 Tests

Common approach:

- Compute expected values through a path independent of the TS implementation. The main oracle is the reference implementation (`conformance/fixtures/`). In addition, the hand-computed values in `test_build.py` enter the recordings as is.
- TS tests do not call Python. Fixtures are read as JSON; one case is `conformance/fixtures/<category>/<case>.json`.
- Units of comparison follow D14. Numbers are compared as rationals.
- Tests and scripts that run the CLI copy their inputs to a temp directory first. The default output path is `build/` next to the input, so running on `spec/examples/` would overwrite the bundled results.
- For claims the reference recordings, examples, and random cases do not cover (S78 onward and others), add inputs to `conformance/cases/` and have the reference implementation compute the expected values. Only claims where the TS implementation disagrees with the reference implementation (S1 and others, §8) hold spec-conformant expected values on the TS side.

| Test | What it checks | Main tasks |
| --- | --- | --- |
| `test/num.test.ts` | Rational arithmetic, normalization, conversion from YAML numbers, output. Representative values such as `0.1`–`0.9` and 1/3, and large `bigint` values | P2-1 |
| `test/expr.test.ts` | Evaluates the fixture expressions (recorded and random, several hundred in total) and matches the value or rule code | P2-1 |
| `test/geom.test.ts` | Area, net interior area, overlap, and inside/outside for the fixture polygons (random). Straight edges match exactly; arcs follow D9 | P2-2 |
| `test/evaluate.test.ts` | For fixture evaluation cases (recorded and examples), the resolved document or rule code matches. Idempotence (S44) | P3-1, P3-2, P5-2 |
| `test/changes.test.ts` | For change document cases, the result or CHG code matches | P3-3 |
| `test/validate.test.ts` | For fixture validation cases (80+ recorded, plus examples), the multiset of severity and code matches | P4-1–P4-4 |
| `test/build.test.ts` | For fixture build cases, the build output matches | P5-1 |
| `test/cli.test.ts` | Starts the CLI as a child process and checks output paths, exit codes, and output contents for each appendix B command | P5-3 |
| `test/layer.test.ts` | Bundles `src/core/index.ts` with esbuild for `platform: "browser"`, runs it in a `node:vm` context with no Node globals, and checks that evaluating, validating, and building `minimal_1k.yaml` match the fixtures | P5-3 |
| `test/readme.test.ts` | `G-MD-README` | P6-1 |

The number of registered tests grows from 0 at the starting point (N0). The lower bound on the count is enforced by `checked` in `G-MD-CONFORMANCE`.
Do not loosen failing tests; find the cause. Disagreements between the spec document and the reference implementation go into `divergences.yaml` via the D9 procedure and are reported to the user at the phase gate.

Covered mechanically: all 98 codes, every output of every example, every input to the reference tests' entry points, the extra cases, random expressions and polygons, and the check for last-unit double-precision differences (D9). Only two things go to §10: rulings on disagreements between the spec document and the reference implementation (excluding double-precision differences), and whether the README is understandable to a newcomer.

### 5.3 Coverage table

| S item | Aspect | Test or goal | How to break it on purpose | Main tasks |
| --- | --- | --- | --- | --- |
| S1 | Normal, boundary | `test/evaluate.test.ts` (TS-side expected values: values `yes` and `on`, unquoted dates, `1e3`, `010`. They disagree with the reference implementation, see §8) | Read YAML as 1.1 | P3-1 |
| S2 | Normal, boundary | `test/num.test.ts`, `test/expr.test.ts` (`0.1 + 0.2 == 0.3`, the literal `9007199254740993`) | Add numbers as floating point; remove `intAsBigInt` | P2-1 |
| S2 | Pinning assumptions | `G-MD-EXACT` | Put `parseFloat` into `num/` | P2-1 |
| S3 | Negative | `test/evaluate.test.ts` (a case with a numeric key → EVL-12) | Remove the key type check | P3-1 |
| S4 | Negative | `test/evaluate.test.ts` (unknown top-level key → EVL-12) | Add one key to the allowed list | P3-1 |
| S5 | Negative | `test/evaluate.test.ts` (recorded EVL-12 cases) | Allow `repeat` inside tables too | P3-1 |
| S6 | Normal | `test/evaluate.test.ts` (a case with `=1+1` in `ext` stays a string) | Evaluate `ext` too | P3-1 |
| S7 | Normal, boundary | `test/expr.test.ts` (recorded and random. Chained comparison `1<2<3` is EVL-01) | Allow chained comparisons | P2-1 |
| S8 | Normal, boundary | `test/expr.test.ts` (`//` and `%` on negative numbers, all 4 sign combinations) | Make `%` JavaScript's `%` | P2-1 |
| S9 | Negative | `test/expr.test.ts` (`1/0`, `1//0`, `1%0`) | Remove the zero check | P2-1 |
| S10 | Negative | `test/expr.test.ts` (`1 + true`, `1 == "a"`) | Remove the kind check | P2-1 |
| S11 | Time and order | `test/expr.test.ts` (`false and 1/0` is false, `if(true, 1, 1/0)` is 1) | Evaluate both sides first | P2-1 |
| S12 | Normal, boundary | `test/expr.test.ts` (negative values, halves such as `round_half_up(-0.5)`) | Make `round_half_up` `Math.round` | P2-1 |
| S13 | Normal, boundary, negative | `test/expr.test.ts` (extra cases: same month and day, one day before, `YYYY-MM`, EVL-11 without `as_of`) | Make the month-day comparison `<=` | P2-1 |
| S14 | Negative | `test/expr.test.ts` (undefined name or function → EVL-02) | Treat undefined as 0 | P2-1 |
| S15 | Boundary | `test/expr.test.ts` (`=1/4` → 0.25, `=1/3` → EVL-03) | Remove the check for denominators of 2 and 5 | P2-1 |
| S16 | Negative | `test/evaluate.test.ts` (`name: "=1+1"` stays a string) | Treat text fields as expressions too | P3-1 |
| S17 | Normal, negative | `test/evaluate.test.ts` (recorded `render` cases) | Allow decimals in templates | P3-1 |
| S18 | Boundary | `test/evaluate.test.ts` (`{n:02}`, `{n:x}`, `{{`, an unclosed `{`) | Loosen the format regex | P3-1 |
| S19 | Normal | `test/evaluate.test.ts` (node table key `p{i}`) | Do not evaluate keys | P3-1 |
| S20 | Negative | `test/evaluate.test.ts` (inserting a string parameter with value `"=1"` does not produce an expression) | Evaluate again after replacement | P3-1 |
| S21 | Time and order | `test/evaluate.test.ts` (parameters written in reverse order; cycle → EVL-04) | Evaluate in written order | P3-1 |
| S22 | Negative | `test/evaluate.test.ts` (value not among choices, overridden → EVL-14) | Check choices only before overriding | P3-1 |
| S23 | Negative | `test/evaluate.test.ts`, `test/cli.test.ts` (`--param <unknown-name>=1` → EVL-02) | Add the unknown name | P3-1, P5-3 |
| S24 | Negative | `test/evaluate.test.ts` (parameter `unit` → EVL-12) | Remove the reserved-name check | P3-1 |
| S25 | Time and order, boundary | `test/evaluate.test.ts` (unit order in `mansion.src.yaml`, zero items for `"3..2"`, extra case: a range given as an array of values) | Swap inner and outer loops; reject arrays of values | P3-1 |
| S26 | Boundary, limits | `test/evaluate.test.ts` (extra cases: exactly 100,000 in one repeat succeeds, 100,001 is EVL-06, a total of 100,001 across two repeats is EVL-06, `"1..x"` is EVL-06) | Raise the limit by 1; count the limit per repeat | P3-1 |
| S27 | Negative | `test/evaluate.test.ts` (`when: =1` → EVL-03) | Remove the boolean check | P3-1 |
| S28 | Normal, negative | `test/evaluate.test.ts` (recorded `cases`; no `else` → EVL-05) | Choose the last true one | P3-1 |
| S29 | Negative | `test/evaluate.test.ts` (duplicate id → EVL-17) | Overwrite with the later value | P3-1 |
| S30 | Negative | `test/evaluate.test.ts` (the 3 kinds of recorded EVL-08 cases) | Remove the cycle check | P3-2 |
| S31 | Normal | `test/evaluate.test.ts` (`core_d` in `mansion.src.yaml`; a case where a component's door points to the including document's `kitchen`) | Prefix outside references too | P3-2 |
| S32 | Normal, boundary | `test/evaluate.test.ts` (cases combining mirroring with 4 rotations), `test/geom.test.ts` | Rotate before mirroring | P3-2 |
| S33 | Time and order | `test/evaluate.test.ts` (compare array order in the resolved document) | Put component elements first | P3-2 |
| S34 | Negative | `test/evaluate.test.ts` (recorded EVL-09 cases, with library contents) | Remove the hash comparison | P3-2 |
| S35 | Negative | `test/evaluate.test.ts` (a library component reads a document parameter → EVL-02) | Put document parameters into the environment | P3-2 |
| S36 | Normal | `test/evaluate.rules.test.ts` (the 3 types split by rules in `mansion.src.yaml`) | Make `unit.corner` always false | P5-2 |
| S37 | Negative | `test/evaluate.rules.test.ts` (adding an opening conditioned on orientation → EVL-10) | Remove openings from the layer table | P5-2 |
| S38 | Negative | `test/evaluate.rules.test.ts` (`=unit.floor` in added content → EVL-13) | Remove the name check | P5-2 |
| S39 | Negative | `test/evaluate.rules.test.ts` (`unit.top_floor` in a detached house → EVL-15) | Treat null as false | P5-2 |
| S40 | Negative | `test/evaluate.rules.test.ts` (rules on a non-conformant document → EVL-16) | Remove validation before rules | P5-2 |
| S41 | Time and order, data integrity | `test/evaluate.rules.test.ts` (matches `mansion.resolved.yaml`: type ids, order, removal of original types) | Join rule ids in lexicographic order | P5-2 |
| S42 | Normal | `test/evaluate.rules.test.ts` (compare provenance `rules_applied`) | Do not write unit ids | P5-2 |
| S43 | Normal | `test/evaluate.test.ts` (compare provenance except `evaluator`) | Write pre-override values into `params` | P3-1, P3-2 |
| S44 | Normal | `test/evaluate.test.ts` (re-evaluate the resolved document of every example; all but provenance is identical) | Output node tables in array form | P3-1 |
| S45 | Persistence | `G-MD-DETERMINISM` | Put the current time into the output | P5-3 |
| S46 | Normal, time and order | `test/changes.test.ts` (`apartment_reform.changes.yaml` and recorded cases) | Apply changes in reverse order | P3-3 |
| S47 | Negative, side effects | `test/changes.test.ts` (in each CHG-01–04 case, the original document is unchanged) | Keep changes made before the failure | P3-3 |
| S48 | Normal | `test/changes.test.ts` (provenance `changes`) | Prepend the hash | P3-3 |
| S49 | Time and order | `test/validate.test.ts` (a schema-violating document emits no validation-stage codes) | Remove stage cutoff | P4-1 |
| S50 | Normal | `test/validate.test.ts` (the 5 recorded SCH-01 cases) | Remove the schema check | P4-1 |
| S51 | Data integrity | `G-MD-CODES` | Remove detection of one code | P5-1 |
| S52 | Data integrity | `test/validate.test.ts` (compare the severity of codes emitted by TS with `rules.yaml`; EDG-02 and EQP-02 warnings are allowed only in the S79 and S80 cases) | Change the severity of one code | P4-1 |
| S53 | Normal | `G-MD-CONFORMANCE`, `test/validate.test.ts` | Make one rule's check always false | P4-1–P4-4 |
| S53 | Real path | `test/cli.test.ts` (output and exit code of `madori validate`) | Exit 0 even with errors | P5-3 |
| S54 | Boundary | `test/geom.test.ts` (two rectangles sharing an edge do not overlap; shifted 1 mm they do; a triangular overlap of 0.5 mm²) | Treat touching as overlapping | P2-2 |
| S55 | Boundary | `test/geom.test.ts`, `test/validate.plane.test.ts` (an arc with sagitta 150 mm on a 1000 mm chord: a corner 1 mm inside the arc overlaps, 1 mm outside does not) (for arcs at stepped sagittas, the maximum deviation of approximation points is at most 0.5 mm) | Halve the number of segments | P2-2 |
| S56 | Normal, boundary | `test/geom.test.ts`, `test/build.test.ts` (rounding of an odd doubled area) | Round 0.5 down | P2-2, P5-1 |
| S57 | Normal | `test/build.test.ts` (recorded arc cases) | Flip the sign of the segment | P5-1 |
| S58 | Negative | `test/build.test.ts` (excludes lofts and open voids) | Empty the list of excluded kinds | P5-1 |
| S59 | Normal, negative | `test/build.test.ts` (an edge whose wall thickness changes partway; no wall thickness → DRV-01) | Remove the step handling | P5-1 |
| S60 | Boundary | `test/num.test.ts` (step ±1 mm² across the truncation boundaries of tatami and tsubo counts) | Round half up instead | P2-1 |
| S61 | Normal, boundary | `test/build.test.ts` (exactly at the threshold and one unit below, `+S` and `+2S`, 0 habitable rooms → DRV-02) | Make the threshold comparison `>` | P5-1 |
| S62 | Boundary | `test/build.test.ts` (extra cases: an 8-point boundary at exactly 22.5° goes clockwise; 22.46°, which crosses the boundary when rounded) | Put boundaries on the counterclockwise side; decide the 8-point direction from the rounded value | P5-1 |
| S63 | Negative | `test/build.test.ts` (recorded DRV-04 and DRV-05) | Treat unknown height as 0 | P5-1 |
| S64 | Normal | `test/build.test.ts` (what lies beyond walls, corner units, and top floors in `mansion`) | Take the outward point on the inside | P5-1 |
| S65 | Negative | `test/build.test.ts` (extra case: the input `corner` of `minimal_1k` set opposite to the value computed from walls; it comes out as input) | Compute even without building storeys | P5-1 |
| S66 | Normal, negative | `test/build.test.ts` (`absent` not counted, `left_behind` in a separate list) | Count `absent` too | P5-1 |
| S67 | Normal | `test/build.test.ts` (compare the list of connections) | Include windows in connections | P5-1 |
| S68 | Data integrity | `test/build.test.ts` (`build.ruleset` is `jp-fair-display` and `1.1`) | Do not write the version | P5-1 |
| S69 | Normal | `G-MD-EXAMPLES`, `G-MD-CONFORMANCE` | Use the farthest intersection for net interior area corners | P5-1 |
| S70 | Platform path | `G-MD-LAYER`, `test/layer.test.ts` | Import `node:fs` in the core | P1-3, P5-3 |
| S71 | Real path | `test/evaluate.test.ts` (read an external library through a supplied `readFile`) | Ignore `readFile` and return a fixed empty value | P3-2 |
| S72 | Real path | `test/cli.test.ts` (in a temp directory, run the four appendix B commands for evaluation, change documents, validation, and build as child processes; check output paths (including the special case of an input inside `build/`), exit codes, and contents) | Change the default output path | P5-3 |
| S73 | Side effects | `G-MD-SPEC-UNCHANGED` | Rewrite one file in `spec/`; add a new file to `spec/`; commit a change to `spec/` and merge it into main | All tasks |
| S74 | Persistence | `G-MD-FIXTURES-FRESH` | Introduce dict iteration order instability into the export; do not replace temp directory paths; record the three test suites in one process | P1-1 |
| S75 | Persistence | `G-MD-MODEL-FRESH` | Edit the generated output by hand | P1-2 |
| S76 | Data integrity | The check at the end of `conformance/export.py` (fails unless the record count per entry point is at least the fixed minimum) | Remove one recording wrapper (it fails even for low-count entry points such as `render` and `to_json`) | P1-1 |
| S77 | Pinning assumptions | `G-MD-RUNNER-SELFTEST` | Make the comparison always succeed | P1-4 |
| S78 | Side effects | `test/cli.test.ts` (for inputs with an evaluation error, a change document error, and a validation error, no output file exists) | Write partial results on failure | P5-3 |
| S79 | Normal | `test/validate.plane.test.ts` (the EDG-02 warning in `house.yaml`) | Do not emit the warning | P4-2 |
| S80 | Normal | `test/validate.units.test.ts` (extra case: wall-mounted equipment overlapping a window horizontally with unknown height) | Make unknown height an error | P4-3 |
| S81 | Negative | `test/build.test.ts` (extra cases: builds with each of the 6 ruleset values changed; recorded by swapping the reference implementation's `build.P`) | Hard-code the thresholds | P5-1 |
| S82 | Negative, real path | `test/build.test.ts` (the API errors on a non-conformant document), `test/cli.test.ts` (exit code 1, no output) | Build without validating | P5-1, P5-3 |
| S83 | Normal | `test/evaluate.test.ts` (extra cases: outer and inner variables with the same name; a reference outside the element → EVL-02) | Give the outer variable precedence | P3-1 |
| S84 | Normal | `test/evaluate.components.test.ts` (extra case: a component includes another component of the same library by name alone) | Require an alias | P3-2 |
| S85 | Negative | `test/evaluate.rules.test.ts` (extra case: an id containing `__` → EVL-12) | Remove the `__` check | P5-2 |
| S86 | Boundary | `test/evaluate.test.ts` (extra cases: 5, -3, and 1234 in `{n:3}` and `{n:03}`) | Prepend zeros with `padStart` | P3-1 |
| S87 | Negative | `test/expr.test.ts` (extra cases: `abs(1, 2)`, `if(true, 1)`, `min()`) | Ignore extra arguments | P2-1 |
| S88 | Negative | `test/evaluate.components.test.ts` (extra cases: `rotation_deg: 45`, `at: [0]`, `mirror: 1`) | Round the rotation to a multiple of 90 | P3-2 |
| S89 | Negative | `test/evaluate.test.ts`, `test/evaluate.components.test.ts`, `test/evaluate.rules.test.ts` (3 kinds of extra cases → EVL-12) | Ignore extra fields | P3-1, P3-2, P5-2 |
| S90 | Negative | `test/evaluate.components.test.ts` (extra case: a library without `madori_library` → EVL-09) | Remove the version check | P3-2 |
| S91 | Time and order | `test/evaluate.test.ts` (extra case: two parameters, each with a different error) | Evaluate parameters in written order | P3-1 |
| S92 | Normal | `test/evaluate.test.ts` (compare paths for every evaluation error case) | Leave the path empty | P3-1 |
| S93 | Boundary | `test/build.test.ts` (extra case: two windows of equal width) | Choose the later id in lexicographic order | P5-1 |
| S94 | Negative | `test/build.test.ts` (extra case: a unit whose kitchen has no window) | Look only at kitchen windows | P5-1 |
| S95 | Negative | `test/build.test.ts` (`case-build-facing_room_to_balcony_window` and `case-build-facing_balcony_only_window`) | Exclude windows whose other side is an outdoor space | P5-1 |
| S96 | Boundary | `test/build.test.ts` (extra cases: lengths 1,820 and 1,819, differences 60° and 59°, 350° and 10°) | Make the comparison `>`; measure the difference without crossing 0° | P5-1 |
| S97 | Boundary | `test/build.test.ts` (extra case: two walls whose outward directions are off by 0.4° and 0.6°) | Sum in 0.1° units | P5-1 |
| S98 | Real path | `test/cli.test.ts` (`--param per_floor=8` changes the number of units; `--param kitchen=gas` is a string) | Pass values as raw strings | P5-3 |
| S99 | Normal | `test/changes.test.ts` (extra case: `path: spec.circuits.0.voltage`) | Interpret `path` one level only | P3-3 |
| S100 | Normal | `test/changes.test.ts` (extra case: `add` to a level with no equipment) | Error when the array is missing | P3-3 |
| S101 | Normal | `test/evaluate.rules.test.ts` (extra case: `mansion` with one rule for each of the 11 facts as its condition) | Shift `unit.floor` by 1 | P5-2 |
| S102 | Normal | `test/evaluate.rules.test.ts` (`mansion.resolved.yaml` and the rule fixtures compare the added levels exactly) | Omit empty lists for kinds a rule does not add | P5-2 |
| S103 | Normal | `test/evaluate.rules.test.ts` (`case-rules-rule_no_units_hit`) | Leave out rules that match no unit | P5-2 |
| S104 | Negative | `test/evaluate.test.ts` ("no anchors, aliases, or tags (SPEC 3.1)"; `case-evaluate-yaml_anchor_alias`, `case-evaluate-yaml_core_tag`) | Accept anchors, aliases, and tags | P6-3 |
| S105 | Negative | `test/evaluate.test.ts` ("the document version (SPEC 11)"; `case-evaluate-version_major_2`) | Ignore the version | P6-3 |

Coverage check (run after P0 and in P6-3; the output must be empty and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/ts-conformant-impl.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/ts-conformant-impl.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 10\./,/^## 11\./p' plans/ts-conformant-impl.md | grep '^- ' | grep -vc 'Why not machine-checkable:'
```

An independent audit (subagent, 2026-12-18) raised 20 findings, all incorporated. Where they went: pinning the base of the spec-unchanged goal and covering untracked files (G-MD-SPEC-UNCHANGED); running the CLI in a temp directory (§5.2, S78); EDG-02 and EQP-02 warnings (S52, S79, S80); YAML 1.1 vs 1.2 differences (D13, S1, §8); entry points to record and per-entry-point minimums (D6, S76); units of comparison (D14); `build.source` and `provenance.evaluator` (D14, S71); ruleset values (S81); the builder rejecting non-conformant documents (S82); claims from SPEC 5.6, 5.10, and 3.2 (S25, S26, S83–S85); details decided by the reference implementation (S13, S86–S92); rows that did not fail when broken (the breaking methods and cases for S44, S65, S13); the 11 rule facts (S101); build boundaries (S62, S93–S97); running in a browser (G-MD-LAYER, `test/layer.test.ts`, D15); fixture contamination (D6); stale exceptions (D9, G-MD-CONFORMANCE); the machine-checkable parts of §10 (double precision in D9, G-MD-README); inconsistencies between lists (§4.14, D12); the `--param` and change document paths (S98–S100).

Not incorporated: none.

The post-implementation audit (P6-3, subagent, 2026-12-18) raised 18 findings; 10 of the 12 mutations it tried survived every test. All 18 were handled: tests that now kill each surviving mutation for the rule facts (S101, new fixture `case-rules-facts_across_buildings`), the empty lists (S102, `case-rules-add_to_bare_level`), EVL-13 in repeat ranges and document-scope type ids (two new divergences), component inputs the reference crashes on, the P4-3/P4-1/P4-4/P5-1/P3-3 details recorded in §3.4, inputs left unmodified (`test/immutability.test.ts`), the `test` names in `divergences.yaml` (`test/divergences.test.ts`), the §8 expression rows, the CLI's own choices, and the browser-run core on the library, rule, and change paths (`test/layer.test.ts`); a new goal `G-MD-PYYAML` checks that PyYAML reads the TS output back as the same data; `surd.ts` and `cover.ts` joined G-MD-EXACT; S95 was restated so that it can fail; YAML anchors, aliases, and tags and unknown major versions are now rejected (S104, S105); and the endless huge-range repeat is recorded as R6 instead of changing the behavior the spec defines. §10 was re-examined: both items still need a person (the audit's point that the `test` names must exist is now `test/divergences.test.ts`; `vitest list` reports `it.each` tests by their template, so for those the template is checked but not the expanded argument).

Not incorporated: none.

---

## 6. Phases and tasks

Conventions:

- A **done condition** is a §5 goal ID or a command with a single pass/fail outcome. `G-MD-TYPES`, `G-MD-TEST`, `G-MD-SPEC-UNCHANGED`, `G-MD-LAYER`, and `G-MD-ENGLISH` (after P0-3) are implicitly part of every task
- Write status reports in the form "TS: type check and tests pass, N of N fixtures match, k exceptions. Python: no diff in the export"
- Commit per task, or in smaller logical units
- At each phase gate, run all goals locally, push `ts-impl` (D3), read the CI result for that push, then merge into `main` and move to the next phase. Report any new exceptions in `divergences.yaml` to the user at the gate

### Phase 0 — Decisions and preparation (no feature code changes)

| ID | Content | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D17 in §2 with the user and write them into this file | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/ts-conformant-impl.md` is 17, `grep -c '^### D[0-9]*\. .*\[Open\]' plans/ts-conformant-impl.md` is 0, `grep -c '^- \*\*Decision:' plans/ts-conformant-impl.md` is 17 |
| P0-2 | Create the working branch `ts-impl` from `main`. Per D3, create the Public repository after P0-3 and push. Create the venv, and record in §11, as the starting baseline, that the three reference test suites pass with 90, 80, and 31 | `git rev-parse --verify ts-impl` succeeds and `git merge-base --is-ancestor main ts-impl` succeeds. The three suites, such as `$PY spec/tools/test_eval.py`, have 0 failures |
| P0-3 | Before the first push, translate this plan into English (also change the Japanese terms in the coverage check command to match the English terms), and rewrite the messages of the existing local commits (`b6ef7b1` onward) in English. Remove local paths and user names from documents | `G-MD-ENGLISH`, and `git log --format=%B main | grep -cP '[\p{Han}\p{Hiragana}\p{Katakana}]'` is 0 |

### Phase 1 — Fixtures and foundation

| ID | Content | Done condition |
| --- | --- | --- |
| P1-1 | `conformance/export.py`: recording wrappers (the D6 entry points, one process per test suite, deepcopy of inputs, replacing temp paths), examples, random expressions and polygons (fixed seed), the extra cases in `conformance/cases/` (what the coverage table rows from S78 onward require), and the double-precision difference check (`mpmath`). Fix the output order. `conformance/requirements.txt` | `G-MD-FIXTURES-FRESH`. The per-entry-point count check at the end (S76) passes, and fails when one recording wrapper is removed (one line in the commit message records the result of breaking it) |
| P1-2 | `conformance/export_model.py` and `src/core/generated/model.json` | `G-MD-MODEL-FRESH` |
| P1-3 | TS foundation: `package.json` (D5, D16), `tsconfig.json`, `vitest.config.ts`, an empty public API in `src/core/index.ts`, `.gitignore`, CI (D3) | `G-MD-TYPES`, `G-MD-LAYER`, and `npx vitest run` starts |
| P1-4 | `scripts/conformance.ts` (reads fixtures, feeds them to the public API, and outputs per-category counts and failures as JSON), `scripts/test-conformance-runner.sh`, and an empty `conformance/divergences.yaml` | `G-MD-RUNNER-SELFTEST`. `G-MD-CONFORMANCE` runs, counting unimplemented cases as `failed` (passing is not required yet) |
| P1-G | Phase gate | Each goal above, `G-MD-CI` |

### Phase 2 — Pure computation (numbers, expressions, geometry)

| ID | Content | Done condition |
| --- | --- | --- |
| P2-1 | `src/core/num/`, `src/core/expr/`, `test/num.test.ts`, `test/expr.test.ts` | Both tests pass, `G-MD-EXACT`. Breaking the code with the "how to break it on purpose" methods for S2, S7–S15, and S60 in the coverage table makes the tests fail, and restoring it makes them pass (one line in the commit message records the result) |
| P2-2 | `src/core/geom/`, `test/geom.test.ts` | The test passes, `G-MD-EXACT`. The "how to break it on purpose" methods for S32 and S54–S56 make it fail |
| P2-G | Phase gate | All goals so far, `G-MD-CI` |

### Phase 3 — Evaluator (excluding rules) and change documents

| ID | Content | Done condition |
| --- | --- | --- |
| P3-1 | Loading, templates, parameters, repetition, branching, the array form of nodes, provenance (everything in `src/core/evaluate/` except components and libraries) | The cases in `test/evaluate.test.ts` for S1, S3–S6, S16–S29, S43, S44, S83, S86, S89, S91, S92 pass. Breaking with the coverage table methods makes them fail |
| P3-2 | Components and external libraries (`src/core/evaluate/components.ts`, `imports.ts`) | The cases in `test/evaluate.components.test.ts` for S30–S35, S71, S84, S88, S90 pass. Breaking makes them fail |
| P3-3 | Change documents (`src/core/changes/`). Until P4, the CHG-04 check provisionally uses only the schema check | The cases in `test/changes.test.ts` for CHG-01–03, `set`, `add`, `remove`, `replace`, S99, and S100 pass. Breaking makes them fail |
| P3-G | Phase gate | All goals so far, `G-MD-CI` |

### Phase 4 — Validator

| ID | Content | Done condition |
| --- | --- | --- |
| P4-1 | `src/core/validate/index.ts` (stages, ordering, empty functions for each group), `schema.ts`, `ids.ts` (ID, REF) | The SCH, ID, and REF cases in `test/validate.test.ts`, plus S49 and S52, pass. Breaking makes them fail |
| P4-2 | `plane.ts` (GEO, ARC, EDG) | The GEO, ARC, and EDG cases pass. Breaking makes them fail |
| P4-3 | `openings.ts`, `equipment.ts`, `heights.ts`, `layout.ts` (OPN, FIX, EQP, ELE, H3D, MEZ, STR, UNT, LAY) | The cases for those codes pass. Breaking makes them fail |
| P4-4 | `building.ts`, `site.ts` (BLD, ROOF, SITE, EXT) | The cases for those codes pass. Breaking makes them fail |
| P4-G | Phase gate. Rewire P3-3's CHG-04 to the real validation | All goals so far, CHG-04 in `test/changes.test.ts`, `G-MD-CI` |

### Phase 5 — Build, rules, CLI

| ID | Content | Done condition |
| --- | --- | --- |
| P5-1 | `src/core/build/` (chapter 9 and DRV) | `test/build.test.ts` passes, `G-MD-CODES` (all codes, including DRV). Breaking with the S56–S69 methods makes it fail |
| P5-2 | Rules (`src/core/evaluate/rules.ts`, 5.11) | The cases in `test/evaluate.rules.test.ts` for S36–S42, S85, and S101 pass, and evaluating `mansion.src.yaml` matches `mansion.resolved.yaml`. Breaking makes them fail |
| P5-3 | CLI (`src/cli/`, `bin` registration), `scripts/compare-examples.ts`, `scripts/determinism.sh`, `test/cli.test.ts`, `test/layer.test.ts` | `G-MD-EXAMPLES`, `G-MD-DETERMINISM`, and `test/cli.test.ts` (S72, S78, S82, S98) and `test/layer.test.ts` pass |
| P5-G | Phase gate | All goals (including `failed` 0 in `G-MD-CONFORMANCE`), `G-MD-CI` |

### Phase 6 — Documentation and finishing

| ID | Content | Done condition |
| --- | --- | --- |
| P6-1 | `README.md` (usage, API, CLI, setting up the venv and regenerating the fixtures, the origin of the spec bundle, how to read `divergences.yaml`) and `test/readme.test.ts` | `G-MD-README` |
| P6-2 | Handle the version as in D16 | `node -p 'require("./package.json").version'` is `0.1.0` |
| P6-3 | Coverage audit: add facts added to §3 and §4 during implementation to the coverage table. Re-judge each §10 item with post-implementation knowledge. Have an independent subagent read §1, §4, §10, the coverage table, and the test sources, and list claims without tests and items in §10 that a command could decide | The §5.3 coverage check gives empty and 0. The number of audit findings and how they were handled are at the end of §5.3 |
| P6-4 | Final check. Hand all of `divergences.yaml` and §10 to the user | All goals |

---

## 7. Task dependencies and parallelism

Within a phase, tasks whose dependencies are done and whose "files touched" do not overlap run at the same time in separate worktrees.

| ID | Depends on | Files touched |
| --- | --- | --- |
| P0-1 | — | `plans/ts-conformant-impl.md` |
| P0-2 | P0-3 | Remote settings, §11 of `plans/ts-conformant-impl.md` |
| P0-3 | — | `plans/ts-conformant-impl.md`, messages of existing commits |
| P1-1 | P0-2, D2 | `conformance/export.py`, `conformance/fixtures/`, `conformance/cases/`, `conformance/requirements.txt` |
| P1-2 | P0-2 | `conformance/export_model.py`, `src/core/generated/` |
| P1-3 | P0-2, D3, D5 | `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `src/core/index.ts`, `.gitignore`, `.github/` |
| P1-4 | P1-1, P1-3 | `scripts/conformance.ts`, `scripts/test-conformance-runner.sh`, `conformance/divergences.yaml` |
| P2-1 | P1-4, D2 | `src/core/num/`, `src/core/expr/`, `test/num.test.ts`, `test/expr.test.ts` |
| P2-2 | P1-4, D2 | `src/core/geom/`, `test/geom.test.ts` |
| P3-1 | P2-1 | `src/core/evaluate/` (except `components.ts`, `imports.ts`, `rules.ts`), `test/evaluate.test.ts` |
| P3-2 | P3-1, P2-2 | `src/core/evaluate/components.ts`, `imports.ts`, `test/evaluate.components.test.ts` |
| P3-3 | P3-1 | `src/core/changes/`, `test/changes.test.ts` |
| P4-1 | P3-1, P1-2 | `src/core/validate/index.ts`, `schema.ts`, `ids.ts`, `test/validate.test.ts` |
| P4-2 | P4-1, P2-2 | `src/core/validate/plane.ts`, `test/validate.plane.test.ts` |
| P4-3 | P4-1, P2-2 | `src/core/validate/openings.ts`, `equipment.ts`, `heights.ts`, `layout.ts`, `test/validate.units.test.ts` |
| P4-4 | P4-1, P2-2 | `src/core/validate/building.ts`, `site.ts`, `test/validate.building.test.ts` |
| P5-1 | P4-2, P4-3, P4-4 | `src/core/build/`, `test/build.test.ts`, `scripts/check-codes.ts` |
| P5-2 | P5-1, P3-2 | `src/core/evaluate/rules.ts`, `test/evaluate.rules.test.ts` |
| P5-3 | P5-1, P3-3, D4 | `src/cli/`, `scripts/compare-examples.ts`, `scripts/determinism.sh`, `test/cli.test.ts`, `test/layer.test.ts`, `bin` in `package.json` |
| P6-1 | P5-3 | `README.md`, `test/readme.test.ts` |
| P6-2 | P5-3 | `package.json` |
| P6-3 | P6-1 | `plans/ts-conformant-impl.md` |
| P6-4 | P6-3 | None |

Groups that can run in parallel: P1-1, P1-2, P1-3; P2-1, P2-2; P3-2, P3-3 (after P3-1); P4-2, P4-3, P4-4 (after P4-1); P5-2, P5-3 (after P5-1). Test files are split so that parallel tasks do not touch the same file (in the coverage table, `test/evaluate.test.ts` and similar should be read as including these split files).

---

## 8. Known reference implementation bugs (candidates) and how this plan handles them

| Reference behavior | Evidence | This plan |
| --- | --- | --- |
| The overlap test is "intersection area > 1 mm²". The spec document says "test on integer-coordinate polygons; touching does not overlap" and sets no threshold. Overlaps of 1 mm² or less are missed | `validate.py:184,516,527,654,672,697` / SPEC 8.2 | Follow the spec document (D8, D9). Pin disagreeing cases with the S54 boundary cases in `test/geom.test.ts`, list them in `divergences.yaml`, and report them |
| The inside/outside test is `buffer(0.5)` (a 0.5 mm tolerance). The spec document's 0.5 mm is the accuracy of the arc approximation; it sets no tolerance for straight-edged polygons | `validate.py:297,356,364,613,667,713,737` / SPEC 8.2 | Same as above |
| Reads YAML 1.1 (PyYAML's `safe_load`). The values `yes` and `on` become booleans, unquoted dates become a date type (giving SCH-01), `010` is octal, and `1e3` is a string | `evaluate.py:384,444,842,849`, `validate.py:757`, `build.py:395` / SPEC 3.1 | Follow the spec document and read YAML 1.2 (D13). Verify these cases with TS-side expected values (S1), and list the differences from the fixtures in `divergences.yaml` |
| Emits SCH-01 many times, once per jsonschema error | `validate.py:554-556` | Not a bug (the spec document does not fix the count). Compare only presence (D14) |
| `include` with `at: [0]` raises an uncaught `IndexError` instead of an evaluation error | fixture `case-components-at_one_coordinate` / SPEC 5.9, 2.2 (an evaluator rejects with a code) | Follow the spec document: return EVL-03 (S88). List the fixture in `divergences.yaml` |
| The repeat limit counts combinations before `when` filters them, so 100,001 combinations filtered to one element still give EVL-06 | fixtures `repeat_limit_over_filtered`, `repeat_limit_nested_over` / SPEC 5.6 ("at most 100,000 elements expanded") | Follow the spec document: count elements after `when` (S26). List the fixtures in `divergences.yaml` |
| A bearing of 359.95° rounds to `360.0` | fixture `case-build-bearing_359_95` / SPEC 3.6 | The spec document is silent on the range; rounding to 0.1° literally gives 360.0. Follow the reference implementation |
| A template `{"a:b"}` splits the format at the last colon, even inside a string literal, giving EVL-07 | fixture `render-colon_in_string_literal` / SPEC 5.4 | The spec document does not say how to find the format separator. Follow the reference implementation |
| `years_since` of a date after `as_of` returns a negative count (for example -2) | fixtures of `years_since` / SPEC 5.3 | The spec document is silent. Follow the reference implementation |
| Parameters are all parsed in written order before being evaluated in name order, so a later syntax error (EVL-01) is reported before an earlier evaluation error | fixtures for S91 / SPEC 5.5 | The spec document is silent. Follow the reference implementation (S91) |
| `to_json` returns `float(v)`, so a finite decimal with more digits than a double holds is rounded (for example 1000000000000000000876/25 becomes 40000000000000000000) | fixtures `to_json/random-0050.json`, `to_json/random-0082.json` / SPEC 5.3, 3.6 | Follow the spec document: write the exact decimal. Both fixtures are in `divergences.yaml` |
| Number literals and `years_since` accept any Unicode digit (Python's `\d`) | `evaluate.py:43` / SPEC 5.3 (`digit` in the grammar) | Follow the spec document: accept ASCII digits only. No fixture covers it |
| Equality of nested values treats `True == Fraction(1)` as equal inside lists and maps | `evaluate.py` (`==` on Python values) / SPEC 5.2 (maps are not a value kind) | Not reachable from a source document in practice; the TS implementation compares kinds strictly. No fixture covers it |
| GEO-03 uses a 0.5 mm distance: the edge (0,0)-(1000,1) and a node at (500,0), 0.4999997500001875 mm apart, give GEO-03. GEO-07 misses an overlap of 0.5 mm² (not above 1 mm²) | shapely run on these inputs in P4-2 / SPEC 8.2 | Follow the spec document (exact predicates). Checked in `test/validate.plane.test.ts`; no fixture covers them, so nothing is listed in `divergences.yaml` |
| Validation reports carry no location (path). The spec document only requires the validator to "report what it finds along with the code", not a path | `validate.py:35-47` / SPEC 2.2 | Not applicable (not a bug). The TS implementation may carry locations, but they are not used in the comparison |

---

## 9. Reference implementation evidence (main items)

Paths are relative to `spec/tools/`. Line numbers are as of commit `b6ef7b1`.

- Number conversion: `evaluate.py:321-327` (`to_env`; turns a float into `Fraction(repr(v))`)
- Evaluation errors: `evaluate.py:36-39` (`EvalError` has a code, a path, and a message)
- CLI arguments and default output paths: `evaluate.py:898-915`, `build.py:391-393`, `validate.py:754-764`
- Validation reports: `validate.py:35-47`
- Build output structure: `build.py:376-388`
- Geometry thresholds: `validate.py:184,297,356`
- Test structure: `CASES` in `test_rules.py` (`(code, title, breaking function)`), `expect_err` and `check` in `test_eval.py`, `check` in `test_build.py`

---

## 10. Checks handed off to the user

Claude is responsible up to the machine-checkable goals. The user checks the following.

- For each entry in `conformance/divergences.yaml` (except kind `float-last-unit`), decide whether to fix the spec document or the reference implementation — Why not machine-checkable: which behavior was intended is for the spec's author to decide, and the outputs of two implementations cannot settle it
- Whether the README is understandable to a first-time user (that the command examples run and the needed terms appear is checked by `G-MD-README`) — Why not machine-checkable: a reader's level of understanding cannot be measured by a command

---

## 11. Log

Write only these four kinds of entries. Facts learned during implementation go directly into §3, §4, and §5.

- Start of scope: `8966cf3` on `ts-impl` (from `main` at `f2a0247`). Reference baselines: `test_eval.py` 90 passed / 0 failed with 98/98 codes, `test_rules.py` 80/80, `test_build.py` 31/31; TS test count N0 = 0
- Phase gates:
  - P1-G — push `8a051a6`, CI run `50183437792` (success)
  - P2-G — push `d476194`, CI run `50188195383` (success). Divergences: 8
  - P3-G — push `15d3372`, CI run `50193449544` (success). Divergences: 19 entries from 5 causes
  - P4-G — push `e06d1ad`, CI run `50198343375` (success). Divergences: 20 entries from 5 causes
  - P5-G — push `12ca5e7`, CI run `50203896124` (success). Fixtures 1388/1388, rule codes 98/98, examples 9/9. Divergences: 20 entries from 5 causes
  - P6 — push `218b5ff`, CI run `50209165160` (success)
- Changed outputs: none (`spec/` is not changed)
- End: `218b5ff` — all 17 goals pass locally and in CI: fixtures 1395/1395, rule codes 98/98, examples 9/9, 2013 tests; 25 divergences from 9 causes, all listed in `conformance/divergences.yaml` for the spec author (§10)

---

## 12. Risks

- **R1. Many disagreements between the spec document and the reference implementation**: more exceptions weaken the conformance claim. Report the number of entries in `divergences.yaml` at each gate, and if the number of distinct causes exceeds 10, stop implementing and consult (changed in P3-1 from counting entries: one cause such as YAML 1.1 parsing yields several entries, and the 18 entries after P3-1 came from 4 causes, all predicted in §8). Count only entries that are real spec-versus-reference disagreements; when entries come from comparing intermediate values that the spec does not define as outputs, fix the fixtures instead (P2-2 had 53 entries, 45 of them from such values, and went down to 8 this way).
- **R2. The net interior area procedure is detailed**: SPEC 9.2 item 3 (the foot of the perpendicular when there is no intersection or it is far away) is prose only, and the numeric procedure leaves room for interpretation. Pass all fixture cases for net interior area first in P2-2, and handle mismatches via D9.
- **R3. Fluctuation in double-precision values**: the last digits of trigonometric functions in Python and JavaScript may differ for arc areas and azimuths. Handled since P2-2: the TS core uses correctly rounded trigonometry, and the fixtures carry the correctly rounded value wherever glibc is not correctly rounded, so these differences are accepted automatically (D9) and never listed by hand.
- **R4. Large fixtures**: the `mansion` build output is about 19,000 lines. Store fixtures as JSON, one file per case, to keep diffs easy to follow. If the total exceeds 20 MB, switch to reading the example outputs directly from `spec/examples/build/`.
- **R5. Recording by swapping functions depends on how the reference tests are written**: if the reference implementation changes, recording may stop working. The S76 count check detects this.
- **R6. A huge repeat range filtered almost entirely by `when` does not finish**: the spec counts the 100,000-element limit after `when` (5.6), so `1..1000000000000` with a false `when` runs for days (about 0.5 µs per combination). Kept as the spec says (counting combinations before `when` would disagree with 5.6, as the reference does); callers that evaluate untrusted documents should run the evaluator with a time limit. Found by the P6-3 audit.
