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
- No behavior change, no version change

### Out of scope (with reasons)

- **Other helpers that look alike but differ** (for example `geom`'s own point readers): they read geometry, not document tables; not copies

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
- `evaluate/imports.ts:21` `normalize` and `changes/index.ts:43` `resolvePath` give the same result for the paths they receive today (both drop `.` and empty parts, fold `..` against a preceding name, keep leading `..` of a relative path, drop `..` at the root of an absolute path).
- Behavior is pinned by `test/changes.test.ts`, `test/evaluate.components.test.ts`, `test/build.test.ts`, the fixtures, and the examples.

---

## 4. Behavior specification

- **S1** `field` and `list` are defined once, in `src/core/data/access.ts`; `git grep -nE 'function (field|list)\b' -- src/core` lists only that file.
- **S2** `nearestDouble` and `toDouble` are defined once, in `src/core/data/numbers.ts`; nothing under `src/core` imports `nearestDouble` from `validate/schema.ts`.
- **S3** One `resolvePath` in `src/core/data/paths.ts` resolves a relative path against a file for both an import and a change document's base; `normalize` in `imports.ts` and `resolvePath` in `changes/index.ts` are gone.
- **S4** `resolvePath` gives, for a table of cases written by hand (`a/b.yaml` + `c.yaml`, `../c.yaml`, `./c.yaml`, `x//y`, `../../c.yaml` from a shallow file, an absolute `rel`, `/../c.yaml`, `a/../../c.yaml`), the POSIX result.
- **S5** An import and a change document's base that name the same relative path from the same file read the same file (one test through `evaluate` and `applyChanges`).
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
| `G-HD-ONCE` | `git grep -nE 'function (field|list|nearestDouble|toDouble|normalize|resolvePath)\b' -- src/core` | each name once, in `src/core/data/` |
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
| S2 | normal | `G-HD-ONCE`; a grep that no file imports `nearestDouble` from `validate/schema.ts` | re-export it from `schema.ts` | P1-1 |
| S3 | normal | `G-HD-ONCE` | keep `normalize` in `imports.ts` | P1-1 |
| S4 | boundary | `test/paths.test.ts` | stop keeping leading `..` of a relative path | P1-1 |
| S5 | real path | `test/changes.test.ts` an import and a base through `../` | resolve the base with a different rule | P1-1 |
| S6 | normal | the export test | export `field` from `issues.ts` again | P1-1 |
| S7 | side effects | the suite, conformance, examples, determinism | — (no output is meant to change) | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/helper-dedupe.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/helper-dedupe.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/helper-dedupe.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the independent audit that were not taken, and why: none yet.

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

---

## 10. Risks

- **R1. The two path rules differ on an input no test has**: S4's table covers each branch of both functions; if they differ on a case, the change-document rule wins only if a test shows the import rule wrong, and the difference is recorded here.
