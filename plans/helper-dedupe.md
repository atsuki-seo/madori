# Implementation plan: one copy of each small helper (helper-dedupe)

- Created: 2026-12-19
- Target: this repository, branch `helper-dedupe` from `main` at `1ddc315`. `src/core/data/`, `src/core/build/issues.ts`, `src/core/validate/{heights,model,schema}.ts`, `src/core/evaluate/imports.ts`, `src/core/changes/index.ts`
- Ground rules: the maintainer's working rules and the campaign's U3 (shared pieces sit in the lower layer). Prerequisite goals: the 17 `G-MD-*` gates (with `G-MD-IMPORT-ORDER` and `G-MD-EXACT`), the commit-time hooks, CI on pull requests. Candidate C14 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 0 decisions came from the campaign's "decide beforehand" (it has none), and 4 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: three small helpers are written more than once. `field` (read an own key of a document table) is in `build/issues.ts:19`, `validate/heights.ts:32`, and `validate/model.ts:99`; `list` in `build/issues.ts:23` and `validate/model.ts:103`. Turning a rational into the nearest double is `validate/schema.ts:47` (`nearestDouble`), reached by `build/issues.ts` and `build/ruleset.ts` across modules since `plans/exact-literals.md`. Normalizing a relative path is `evaluate/imports.ts:21` and `changes/index.ts:43`; if they drift, the same relative path names different files for an import and for a change document's base. `build/issues.ts`, despite its name, holds the data readers that five build files use. Put each helper in one place in `src/core/data/`, below every user.

### In scope

- `src/core/data/access.ts` (new): `field`, `list`
- `src/core/data/numbers.ts` (new): `nearestDouble`, `toDouble`
- `src/core/data/paths.ts` (new): `resolvePath(fromFile, rel)`, used by imports and change documents
- `build/issues.ts` keeps only the build issues (`BuildIssue`, `drv`)
- Copies found by the plan audit: `gcd` (`num/rational.ts:7`, `geom/exact.ts:19`), `sign` (`geom/exact.ts:44`, `geom/surd.ts:1`), `cross` and `qCmp` (`geom/cover.ts:22,28`, `geom/exact.ts:48,38`), `coplanar` (`validate/building.ts:267`, `validate/heights.ts:140`), `validate/ids.ts`' `elements` (a `list`), `build/ruleset.ts`' `real` (through `toDouble`), and `bitLength` moving with `nearestDouble`
- No behavior change, no version change

### Out of scope (with reasons)

- **Helpers that look alike but differ**: `cover.ts`' `q` (it does not reduce, `exact.ts`' does), `validate/plane.ts`' box helpers (other types than `geom/box.ts`), and the two `namesIn` (different results); inline `(x.key ?? []) as readonly DataMap[]` reads in validate (same result, a style the next review may take up)

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `helper-dedupe` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.6). (2026-12-19, decided on the recommendation: the campaign marks C14 "version: unchanged".)

### D3. Where the helpers live [Decided]

- **Decision:** `src/core/data/` (rank 3), next to the document's data types they read. `nearestDouble` may not live in `num` because `G-MD-EXACT` forbids `Number(` there. (2026-12-19, decided on the recommendation: every user — validate 4, build 5, evaluate 6, changes 7 — sits above `data`, so `G-MD-IMPORT-ORDER` allows each import.)

### D4. One `field` signature [Decided]

- **Decision:** `field(d: DataMap | undefined, key)` (the widest of the three); `model.ts`' callers pass a `DataMap`, which fits. (2026-12-19, decided on the recommendation.)

---

## 3. Current state (2026-12-19, on `1ddc315`)

- `field` three times, `list` twice (§1). `build/issues.ts` is imported by `exterior.ts`, `facing.ts`, `features.ts`, `index.ts`, `layout.ts`, `spaces.ts`, `unit.ts`.
- `nearestDouble` is exported by `validate/schema.ts` and imported by `build/issues.ts` and `build/ruleset.ts`.
- `evaluate/imports.ts:21` `normalize` and `changes/index.ts:43` `resolvePath` give the same result for every input (both drop `.` and empty parts, fold `..` against a preceding name, keep leading `..` of a relative path, drop `..` at the root of an absolute path); the plan audit compared 335,241 combinations and found none that differ, and their callers take the directory the same way. SPEC 5.10 says an import is relative to the document; SPEC 7 does not say what a base path is relative to (this implementation and README say the change document), a question for the spec's author.
- Behavior is pinned by `test/changes.test.ts`, `test/evaluate.components.test.ts`, `test/build.test.ts`, the fixtures, and the examples.

---

## 4. Behavior specification

- **S1** `field` and `list` are defined once, in `src/core/data/access.ts`; `git grep -nE 'function (field|list)\b' -- src/core` lists only that file.
- **S2** `nearestDouble` and `toDouble` are defined once, in `src/core/data/numbers.ts`; nothing under `src/core` imports `nearestDouble` from `validate/schema.ts`.
- **S3** One `resolvePath` in `src/core/data/paths.ts` resolves a relative path against a file for both an import and a change document's base; `normalize` in `imports.ts` and `resolvePath` in `changes/index.ts` are gone.
- **S4** `resolvePath` folds the path by its text (no file system): for a table written by hand (`a/b.yaml` + `c.yaml`, `../c.yaml`, `./c.yaml`, `x//y`, `../../c.yaml` from a shallow file, an absolute `rel`, `/../c.yaml`, `a/../../c.yaml`, `d.yaml` + `x/..` giving `""`, `/d.yaml` + `../c.yaml` giving `/c.yaml`, a trailing `/` dropped) it gives the listed result; node's `path.posix` differs on the empty and trailing cases, so it is not the oracle.
- **S5** An import and a change document's base that name the same relative path from the same file ask `readFile` for the same path (the test records the requested paths through `evaluate` and `applyChanges`).
- **S8** `gcd` is defined once (in `num/rational.ts`), `sign`, `cross`, and `qCmp` once (in `geom/exact.ts`), and `coplanar` once in validate.
- **S9** `validate/ids.ts` uses `list` (no `elements`), and `build/ruleset.ts`' `real` converts through `toDouble`; only `validate/schema.ts` imports `nearestDouble`.
- **S10** A permanent test (`test/paths.test.ts`) finds every top-level `function`, `const`, or `let` of the blanked source under `src/core`, exported or not, and fails when a helper of S1–S3 or S8 is declared outside its home or `elements`/`normalize` comes back.
- **S6** `build/issues.ts` exports only build-issue things (`BuildIssue`, `drv`).
- **S7** No behavior changes: all tests, fixtures, examples, determinism give the same results as at `1ddc315`.

### 4.1 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/data/access.ts`, `numbers.ts`, `paths.ts` (new); `build/issues.ts`, `build/ruleset.ts`, the build files that import the readers, `validate/heights.ts`, `validate/model.ts`, `validate/schema.ts`, `evaluate/imports.ts`, `changes/index.ts` |
| Tests | `test/paths.test.ts` (new, S4), `test/changes.test.ts` (S5) |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `1ddc315`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-HD-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 17 `PASS G-MD-*` lines; 68 divergences |
| `G-HD-PR` | the pull request's run | both jobs succeed |
| `G-HD-MAIN` | the push run of `main` after the merge | one run, success |
| `G-HD-ONCE` | `git grep -nE 'function (field|list|nearestDouble|toDouble|normalize|resolvePath|bitLength|gcd|sign|coplanar)\b' -- src/core`; `git grep -nE 'Object\.hasOwn\(\w+, \w+\) \? \w+\[\w+\]' -- src/core`; `git grep -nE 'split\("/"\)|lastIndexOf\("/"\)' -- src/core` | `field`, `list`, `nearestDouble`, `toDouble`, `resolvePath`, `bitLength` once each in `src/core/data/`, `normalize` none, `gcd`, `sign`, `coplanar` once each; the `hasOwn` read once in `data/access.ts`, besides `evaluate/walk.ts:321` (a missing key reads `[]` but `null` is EVL-12, not `field`'s reading) and `expr/eval.ts:115` (the function table; `expr` ranks below `data`); path splitting only in `data/paths.ts` |
| `G-HD-SAME` | `git diff --exit-code 1ddc315 -- spec conformance src/core/generated` | no diff |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/paths.test.ts` | S4, expected values by hand | P1-1 |
| `test/changes.test.ts` | S5 | P1-1 |
| `G-HD-ONCE` and a test that `build/issues.ts` exports only `BuildIssue` and `drv` | S1–S3, S6 | P1-1 |
| the full suite, conformance, examples, determinism | S7 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `G-HD-ONCE` | keep `field` in `heights.ts` | P1-1 |
| S2 | normal | `G-HD-ONCE`; a test that `validate/schema.ts` imports `nearestDouble` from `../data/numbers.ts` and no file imports it from `schema.ts` | re-export it from `schema.ts` and import it from there in `ruleset.ts` | P1-1 |
| S3 | normal | `G-HD-ONCE` | keep `normalize` in `imports.ts` | P1-1 |
| S4 | boundary | `test/paths.test.ts` | stop keeping leading `..` of a relative path; return `"."` for an empty result | P1-1 |
| S5 | real path | `test/changes.test.ts` the paths `readFile` is asked for, an import and a base through `../`, an empty result (`../..`), a trailing `/` | resolve the base with a different rule | P1-1 |
| S8 | normal | `G-HD-ONCE` | keep `sign` in `surd.ts` | P1-1 |
| S9 | normal | `test/paths.test.ts` (S10's scan; the `nearestDouble` importers) | bring `elements` back; import `nearestDouble` in `ruleset.ts` | P1-1, P1-4 |
| S10 | boundary | `test/paths.test.ts` the top-level scan | add a private arrow `const field = …` to `heights.ts` | P1-4 |
| S6 | normal | the export test | export `field` from `issues.ts` again | P1-1 |
| S7 | side effects | the suite, conformance, examples, determinism | — (no output is meant to change) | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/helper-dedupe.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/helper-dedupe.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/helper-dedupe.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (8): the "one copy" claims were held only by a one-time grep and by exports, so a private or arrow copy passed (S10, a permanent scan of top-level declarations, which also holds `cross` and `qCmp`); `real` could bypass `toDouble` (S9's import rule); S5 lacked the empty and trailing-slash cases; `validate/plane.ts:137` was another `field` (now `field`). Kept: the inline sign comparisons in `validate/model.ts:194` and `validate/heights.ts:131` (expressions, not helpers) and `validate/plane.ts`' point-based `onSegment` (a different point type from `geom/exact.ts`' homogeneous one). Every reachable input behaves as before.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): `G-HD-ONCE`'s contradiction about `normalize` and its blind spots (arrow functions, other names), the further copies (S8, S9), the path rules' equality for all inputs (§3), S4's text-folding rule, S5 as recorded requests (the existing tests already cover `../` for each side), S2's breakage, and `bitLength` were taken. Not taken: placing `resolvePath` in `evaluate/load.ts` instead of `data/` (both are allowed by the module order; `data/` keeps the helpers together).

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D4 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/helper-dedupe.md` is 4 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main helper-dedupe` |
| P1-1 | §4 | the tests pass with 0 skipped; `G-HD-ALL`; `G-HD-ONCE`; `G-HD-SAME`; the §5.3 breakages fail (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-HD-PR` |
| P1-3 | Merge into `main`, push | `G-HD-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.1 |
| P1-2 | P1-1 | `plans/helper-dedupe.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `1ddc315` on `main`; 17 gates pass; 68 divergences
- Phase gates:
  - P1-G — pull request #12, run `50466768341` on `40eac67` (success, both jobs)
- End: every goal passes on `main` after the merge: 17 gates; 68 divergences
- Changed outputs: none. The two path rules agreed on all 1,243,398 inputs the implementation compared, and the two `coplanar`s on 300,000 random point sets; `validate/ids.ts`' own helper named `list` became `quoted`; `toDouble` takes `unknown`, so `real` calls it without a cast; the placement tests live in `test/paths.test.ts`

---

## 10. Risks

- **R1. A path folded by text differs from the file system's resolution through symbolic links**: both rules always did this; it stays, and README's "resolves relative paths with `/`" says so.
