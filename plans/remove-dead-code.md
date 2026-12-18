# Implementation plan: remove dead code and needless exports (remove-dead-code)

- Created: 2026-12-19
- Target: this repository, branch `remove-dead-code` from `main` at `e221a5b`. Node 24, TypeScript 7.1 (no JavaScript compiler API: `node_modules/typescript/lib` holds only the native `tsc`), vitest
- Ground rules: the maintainer's working rules. Prerequisite goals: the `G-MD-*` gates in `scripts/gates.sh` (16 after `plans/gate-hardening.md`). Candidate C2 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 0 decisions came from the campaign's "decide beforehand" (it has none), and 5 were decided on the recommendation (§2).
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: delete code that only tests reach, drop `export` from names no other file imports, and add a gate that keeps both from coming back.

### In scope

- `src/core/geom/transform.ts`: delete `transformFrontDeg` (a floating-point copy of the facing-direction turn; the evaluator turns `front_deg` exactly in `src/core/evaluate/components.ts`). Its property test moves to the real path
- Drop `export` from the 6 values and 29 types listed in §3.1
- `scripts/check-exports.ts` (new) and the gate `G-MD-EXPORTS`, with a vitest self-test

### Out of scope (with reasons)

- **`src/core/evaluate/seam.ts`**: its `Expansion` interface has one implementation and exists to avoid a type-only cycle between `walk.ts`, `components.ts`, and `rules.ts`. Removing it is a layering decision that candidate C11 makes (D3)
- **Commit-time hooks**: candidate C3 decides which gates run at commit time; this plan only adds the gate to `scripts/gates.sh`
- **Behavior changes**: none; no output changes

---

## 2. Design decisions

### D1. Working branch [Decided]

- **Decision:** branch `remove-dead-code` from `main`; merge with `--no-ff` once every goal passes; push `main`. (2026-12-19, decided on the recommendation: the maintainer's rules and the practice of `plans/gate-hardening.md`.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.0). (2026-12-19, decided on the recommendation: the campaign marks C2 "version: unchanged"; no behavior changes.)

### D3. `seam.ts` [Decided]

- **Decision:** keep it; leave its removal to C11. (2026-12-19, decided on the recommendation: the campaign item says so if C11's layering makes it unnecessary, and C11 moves the files it sits between.)

### D4. What counts as a needless export [Decided]

- **Decision:** an `export` declaration in `src/` (value or type) that no other file in `src/`, `scripts/`, or `test/` imports is needless. The public API in `src/core/index.ts` and the CLI entry `main` (loaded by `src/cli/madori.mjs`) are roots, not needless. (2026-12-19, decided on the recommendation.)
- Recommendation: types and values alike, because an export nobody imports tells the reader a contract exists where none does. Types that public types refer to (for example `AreaOutput` inside `BuildOutput`) stay reachable through the public type; nobody names them today.
- Alternative: values only; rejected because 29 of the 35 needless exports are types and they carry the same noise.

### D5. How the check is built [Decided]

- **Decision:** a dependency-free TypeScript script that reads `git ls-files` for `src/`, `scripts/`, `test/`, collects named imports and re-exports with relative specifiers (static `import {…} from`, `export {…} from`, and destructured `await import("…")`), resolves them to files, and compares with the `export` declarations of each `src/` file. (2026-12-19, decided on the recommendation.)
- Recommendation: TypeScript 7 has no compiler API, and the code base uses only named imports with relative `.ts` specifiers (no `export *`, no default exports in `src/`), so a text scan is exact here. The script fails on a construct it does not understand (`export *`, `export default` in `src/`, an import specifier it cannot resolve), so a new construct cannot hide an export.
- Alternative: add `knip` as a dev dependency; rejected because it adds a dependency tree and configuration for a check this small.

---

## 3. Current state (2026-12-19)

### 3.1 Findings (scan of `main` at `e221a5b`)

- **Dead**: `transformFrontDeg` (`src/core/geom/transform.ts:25`) is referenced only by `test/geom.test.ts` (2 tests: `:377`, `:387`). The evaluator turns `front_deg` with its own exact `angle` in `src/core/evaluate/components.ts:201`, which `test/evaluate.components.test.ts:174-192` tests for one angle.
- **Needless value exports (6)**: `GENERATOR` (`build/index.ts`), `RulesetError` (`build/ruleset.ts`; caught nowhere), `spaceArea`, `countedInFloorArea`, `innerArea` (`build/spaces.ts`), `ARC_TOL_MM` (`geom/arc.ts`).
- **Needless type exports (29)**: `Beyond`, `Exposure`, `ExteriorFrame` (`build/exterior.ts`); `FeatureInput` (`build/features.ts`); `DrvCode` (`build/issues.ts`); `KitchenType`, `KitchenOutput` (`build/layout.ts`); `JoThresholds` (`build/ruleset.ts`); `CeilingHeight`, `LevelSpaces` (`build/spaces.ts`); `LevelArea`, `AreaOutput`, `FloorsOutput`, `Connection` (`build/unit.ts`); `Component` (`evaluate/components.ts`); `RulesOutcome` (`evaluate/rules.ts`); `JsonScalar` (`expr/eval.ts`); `Kind` (`expr/value.ts`); `ArcGeometry` (`geom/arc.ts`); `Location` (`geom/exact.ts`); `NetInteriorArea` (`geom/offset.ts`); `PlaneEdge`, `Sides`, `SpaceStatus`, `SideConflict`, `IdEntry`, `LevelKind`, `RoofModel` (`validate/model.ts`); `OpeningSpan` (`validate/openings.ts`). (`EdgeKind` is imported by `test/validate.plane.test.ts` and stays.)
- Import forms in the repository: named static imports and `export {…} from` / `export type {…} from` with relative `.ts` specifiers; one destructured dynamic import in `src/cli/madori.mjs`. No `export *` and no `export default` under `src/`.

---

## 4. Behavior specification

### 4.1 The check

- **S1** `scripts/check-exports.ts` exits 1 and names `<file> <name>` for every `export` declaration in a `src/` file that no other tracked file in `src/`, `scripts/`, or `test/` imports, except the roots of D4.
- **S2** It exits 1 and names `<file> <name>` for every exported value of `src/` that only `test/` files import and that its own file never uses beyond its declaration (dead code).
- **S3** It exits 0 and prints the number of exports it checked when there is nothing to report.
- **S4** It exits 2 on `export *`, on `export default` under `src/`, and on a relative specifier it cannot resolve to a tracked file.
- **S5** It counts a name imported with `type`, renamed with `as`, re-exported with `export {…} from`, or destructured from `await import("…")` as imported.
- **S6** It exits 2 when it finds no `src/` file or no export, so an empty input cannot pass.
- **S7** `G-MD-EXPORTS` in `scripts/gates.sh` runs the check; `bash scripts/gates.sh` lists it, and the gate list in `scripts/test-gates.sh` (S20 of `plans/gate-hardening.md`) names it.
- **S12** It exits 2 on `import * as`, on an `await import("…")` that is not destructured, on `export {…}` without `from`, and on an `export` declaration with more than one name.
- **S13** A re-export `export {…} from` in a `src/` file other than `src/core/index.ts` is itself an export that must be imported, so a chain of re-exports cannot keep a name alive.
- **S14** Imports are matched by resolved file and name, so a name exported by two files counts only for the file it was imported from.
- **S15** A value whose name appears in its own file only in comments is unused there (dead when only tests import it).
- **S16** It reads untracked files that are not ignored, as the other gates do.
- **S17** It exits 2 on a `src/` file whose extension is not `.ts`, `.mjs`, `.json`, or `.md` (`.md` because of `src/core/generated/README.md`; a Markdown file is never imported).
- **S20** It reads `import` and `export` statements wherever they start in code (indented, after a comment, after another statement on the line), and exits 2 on an `export` or `import` keyword in code that it did not read as a statement (`import(` and `import.meta` aside).
- **S21** A name inside its own declaration (a recursive call), a property key or type member of that name, does not count as a use in its own file.
- **S22** An import inside a comment, a string, or a template literal does not count as a use.
- **S23** A re-export that renames (`export { f as g } from`) passes uses of `g` on to `f`.
- **S24** It exits 2 when a file imports a name that the target file's exports, as read, do not contain.
- **S25** It names `orphan <file>` for a `src/` file that no other `src/` file imports, except the entries `src/core/index.ts` and `src/cli/madori.mjs`.
- **S26** It exits 2 on `export namespace` and `export enum`.
- **S18** `tsconfig.json` sets `noUnusedLocals`, so `G-MD-TYPES` fails on an unused import or local; the unused import in `src/core/build/facing.ts:1` is removed.

### 4.2 The code

- **S8** `transformFrontDeg` no longer exists in `src/`.
- **S9** The facing direction of a fixture placed through a component follows the geometry for every mirror and quarter-turn rotation (the property that `test/geom.test.ts:382-391` checked on the copy), checked through `include`.
- **S19** The turned `front_deg` is exactly in [0, 360): mirrored 270 with rotation 0 is 270, and mirrored 90 with rotation 270 is 0.
- **S10** None of the 35 names of §3.1 is exported; each is still used where it was.
- **S11** No output changes: fixtures, examples, and the build outputs are unchanged (`G-MD-CONFORMANCE`, `G-MD-EXAMPLES`, `G-MD-DETERMINISM`).

### 4.3 What is added or changed

| Kind | ID / path |
| --- | --- |
| Gate | `G-MD-EXPORTS` (new) |
| Script | `scripts/check-exports.ts` (new), `scripts/gates.sh` |
| Tests | `test/check-exports.test.ts` (new), `test/geom.test.ts`, `test/evaluate.components.test.ts` |
| Source | the files of §3.1 |
| Docs | `README.md` (names the new goal) |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `e221a5b`, the start of scope.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-DC-ALL` | `bash scripts/gates.sh` | exit 0, last line `All gates passed.`, a `PASS` line for each of the 17 gate IDs |
| `G-DC-EXPORTS` | `npx tsx scripts/check-exports.ts` | exit 0 |
| `G-DC-GONE` | `git grep -n transformFrontDeg -- src test scripts` | exit 1 (no match; 128 would be an error) |
| `G-DC-NO-OUTPUT` | `git diff --exit-code $BASE -- spec conformance src/core/generated` | no diff |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/check-exports.test.ts` | builds small trees in a temporary git repository and runs the check on them: S1–S6 | P1-1 |
| `test/evaluate.components.test.ts` facing-direction property | S9, for both mirror values and the four rotations, angles 0, 30, 90, 135, 270 | P1-2 |

A failing test is not loosened; the cause is investigated.

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `check-exports.test.ts`: an export imported by nobody | skip the import lookup | P1-1 |
| S1 | real path | `G-DC-EXPORTS` on the repository before P1-2 lists exactly the 35 names of §3.1 | — (recorded in P1-1's report) | P1-1 |
| S2 | normal | `check-exports.test.ts`: a value only a test imports | count test imports as uses | P1-1 |
| S2 | boundary | `check-exports.test.ts`: a value a test imports and its own file calls passes | drop the own-file use | P1-1 |
| S3 | normal | `check-exports.test.ts`: a clean tree exits 0 with the count | exit 1 always | P1-1 |
| S4 | boundary | `check-exports.test.ts`: `export *`, `export default`, an unresolvable specifier | ignore unknown forms | P1-1 |
| S5 | normal | `check-exports.test.ts`: `type`, `as`, `export {…} from`, `await import` | drop one form | P1-1 |
| S6 | boundary | `check-exports.test.ts`: a tree with no `src/` file | treat empty as clean | P1-1 |
| S7 | real path | `G-DC-ALL` lists `PASS G-MD-EXPORTS` | leave the gate out | P1-1 |
| S8 | normal | `G-DC-GONE` | keep the function | P1-2 |
| S9 | normal | the property test in `test/evaluate.components.test.ts` | turn `front_deg` without the mirror in `components.ts` | P1-2 |
| S10 | normal | `G-DC-EXPORTS` | export one of the names again | P1-2 |
| S12 | boundary | `check-exports.test.ts`: each form of S12 exits 2 | count a namespace import as using every name | P2-1 |
| S13 | boundary | `check-exports.test.ts`: A exports X, B re-exports it, nobody imports B's X | count re-exports as uses only | P2-1 |
| S14 | boundary | `check-exports.test.ts`: two files export `Kind`, one is imported | match by name only | P2-1 |
| S15 | boundary | `check-exports.test.ts`: a value mentioned in a comment of its file and imported by a test only | count text occurrences | P2-1 |
| S16 | real path | `check-exports.test.ts`: an untracked file with an unused export | read `git ls-files` without `--others` | P2-1 |
| S17 | boundary | `check-exports.test.ts`: a `src/x.js` file | skip unknown extensions | P2-1 |
| S18 | normal | `test/check-exports.test.ts` reads `tsconfig.json` and expects `noUnusedLocals: true` | drop `noUnusedLocals` | P2-1 |
| S19 | boundary | exact `front_deg` cases in `test/evaluate.components.test.ts` | use a truncating remainder | P2-1 |
| S20 | boundary | `check-exports.test.ts`: indented, after-comment, and same-line `export`; a continuation line at column 0 | read only column-0 statements | P2-1 |
| S21 | boundary | `check-exports.test.ts`: a recursive test-only value; a same-named property key | count every mention | P2-1 |
| S22 | boundary | `check-exports.test.ts`: an import in a template literal and in a comment of `src/` | scan the raw text | P2-1 |
| S23 | normal | `check-exports.test.ts`: `export { f as g } from`, a test imports `g` → `dead src/x.ts f` | pass the use on under `f`'s alias | P2-1 |
| S24 | boundary | `check-exports.test.ts`: `import { nope }` from a file without `nope` | drop the check | P2-1 |
| S25 | normal | `check-exports.test.ts`: a `src/` file nobody imports | skip files with no importer | P2-1 |
| S26 | boundary | `check-exports.test.ts`: `export namespace`, `export enum` | treat them as types | P2-1 |
| S2 | boundary | `check-exports.test.ts`: a value imported by a test and by another `src/` file is not dead | change `every` to `some` | P2-1 |
| S11 | side effects | `G-MD-CONFORMANCE`, `G-MD-EXAMPLES`, `G-MD-DETERMINISM`, `G-DC-NO-OUTPUT` | — (no output is meant to change) | P1-2 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/remove-dead-code.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/remove-dead-code.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/remove-dead-code.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P2-1 (10): taken as S20–S26, a test for S18, and an `every` test for S2; the two not taken are listed below.

Findings of the independent plan audit (arrived after P1; taken in P2-1): the counts (35 names), `test-gates.sh`'s gate list, unknown import and export forms, re-export chains, matching by file, comments in the own-file use, untracked files, extensions, `noUnusedLocals` with the unused import in `facing.ts`, exact `front_deg` bounds, the base of `G-DC-NO-OUTPUT`, and the status of `G-DC-GONE`. Not taken:

- Imports inside comments or strings count as uses — the scanner reads only statements that start a line with `import` or `export`, and the self-test writes its sample trees as escaped string arrays, so neither a comment line nor a sample tree reaches it; a block comment line starting with `import {` would, which no file has.
- A same-named parameter that shadows the export counts as a use — telling it apart needs scopes, which a lexical scan does not have; the coverage audit found no case in the repository.
- `export {};`, destructuring with `...rest` or defaults, and a cycle of re-exports exit 2 — they fail loudly, no file uses them, and the error names the file.
- `RulesetError` still escapes the public `build()` — candidate C5 makes the API return `{ok:false}` there; dropping the export does not change what callers can catch today (nobody imported it).

---

## 6. Phases and tasks

The phase gate runs `bash scripts/gates.sh` on the work branch after both tasks are merged, then the final merge pushes `main` and reads that push's CI run (`gh run list --commit "$(git rev-parse HEAD)" --workflow ci.yml`).

### Phase 0 — Decisions and preparation

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/remove-dead-code.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main remove-dead-code`; `bash scripts/gates.sh` passes at the start |

### Phase 1 — Check and removal

| ID | Task | Done condition |
| --- | --- | --- |
| P1-1 | §4.1: `scripts/check-exports.ts`, `test/check-exports.test.ts`, `G-MD-EXPORTS` in `scripts/gates.sh`, a line in `README.md` | `npx vitest run test/check-exports.test.ts` passes with 0 skipped; on the unchanged source the check exits 1 and lists exactly the 35 names of §3.1 plus `transformFrontDeg`; the §5.3 breakages fail the test (noted in the commit message) |
| P1-2 | §4.2: delete `transformFrontDeg`, move the property test, drop the 35 exports | `npx tsc --noEmit` clean; `npx vitest run` passes; `G-DC-GONE`; the scan of §3.1 finds nothing; breaking `components.ts` as in §5.3 fails the property test |
| P1-G | Merge both, then the gate | `G-DC-ALL`, `G-DC-EXPORTS`, `G-DC-NO-OUTPUT` |

### Phase 2 — Finishing

| ID | Task | Done condition |
| --- | --- | --- |
| P2-1 | Take the plan audit's findings (S12–S19), then a coverage audit by an independent subagent | `npx vitest run` and `bash scripts/gates.sh` pass; the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P2-2 | Merge into `main`, push, read CI | `G-DC-ALL` on `main`; the CI run of the push succeeds |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `scripts/check-exports.ts`, `test/check-exports.test.ts`, `scripts/gates.sh`, `README.md` |
| P1-2 | P0-2 | `src/core/**` files of §3.1, `test/geom.test.ts`, `test/evaluate.components.test.ts` |
| P1-G | P1-1, P1-2 | — |
| P2-1 | P1-G | `plans/remove-dead-code.md` |
| P2-2 | P2-1 | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `e221a5b` on `main`; `bash scripts/gates.sh` passes with 16 gates, 2020 tests (2018 on `gate-hardening` plus 2 from the box index merged into `main`)
- Phase gates:
  - P1-G — push `8bf0d08`, CI run `50347740612` (success); 17 gates, 2020 tests
- Changed outputs: none
- End: every goal passes on `main` after the merge: 17 gates, 2074 tests (52 in `test/check-exports.test.ts`); the check reads 217 exports with none needless, dead, or orphaned

---

## 10. Risks

- **R1. The text scan misreads a construct**: a multi-line or unusual import could be missed and report a used export as needless (a false failure, not a silent pass). S4 makes unknown forms fail; a false report shows up as a failing gate with the name, which is fixed by teaching the scanner the form.
- **R2. A later candidate needs an export back**: C5 may catch `RulesetError` in the API (today the public `build()` lets it escape, `src/core/build/index.ts:32`). Exporting it again is one word, and the gate then requires the importer to exist.
