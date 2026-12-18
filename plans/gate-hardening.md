# Implementation plan: close the ways the gates pass without checking (gate-hardening)

- Created: 2026-12-19
- Target: this repository, branch `gate-hardening` from `main` at `36ff1b1`. Node 24, TypeScript, vitest; Python venv `.venv` for the fixture export
- Ground rules: the maintainer's working rules (scope of autonomous work, Git, document language). Prerequisite goals: `G-MD-*` from `plans/ts-conformant-impl.md` §5.1, as `scripts/gates.sh` runs them. This plan is candidate C1 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every task's done condition is a command that decides pass or fail. Human checks go to §8.
- Done conditions cite the prerequisite goals `G-MD-*` and this plan's goals `G-GH-*` (§5).
- Routine run, no individual confirmation: 0 decisions came from the campaign's "decide beforehand" (it has none), and 5 were decided on the recommendation (§2).
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: make every gate in `scripts/gates.sh` fail when it did not check what it names. Today a gate passes when its command errors (`git grep` that cannot run), when its input is gone (deleted fixtures, an empty `rules.json`, a missing export script), when every test is skipped, and when its exclusions are wider than the files they need to skip. Add a self-test that runs each gate against a broken input and expects it to fail, and run it as a gate.

### In scope

- `scripts/gates.sh`: status-aware grep gates, the fixture count, the test report check, the code count, a fixed gate list, narrower ENGLISH exclusions with untracked files, calling single gates by name, and removal of stale comments and branches
- `scripts/conformance.ts`: `--require` becomes a flag meaning every kind (D3); `scripts/test-conformance-runner.sh` follows
- `scripts/check-codes.ts`: compares the generated codes with `spec/definitions/rules.yaml`
- `scripts/test-gates.sh` (new): the gate self-test, run as `G-MD-GATES-SELFTEST`
- `test/divergences.test.ts`: an entry's named test must read the entry's fixture; `test/geom.test.ts` and `test/evaluate.test.ts` follow (§4.4)

### Out of scope (with reasons)

- **Commit-time hooks**: candidate C3. This plan only makes gates callable one by one, which C3 builds on
- **CI triggers, version pinning, duplicate runs**: candidate C4
- **Behavior of the evaluator, validator, or builder**: no `src/` change

---

## 2. Design decisions

### D1. Working branch [Decided]

- **Decision:** branch `gate-hardening` from `main`; merge into `main` with `--no-ff` once every goal passes, then push `main`. (2026-12-19, decided on the recommendation: the maintainer's rules and the earlier plan's practice.)
- Recommendation as above. Alternative: commit on `main` directly; rejected because the phase gate push would then publish half-done gate changes on the default branch.

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.0). (2026-12-19, decided on the recommendation: the campaign marks C1 "version: unchanged"; no shipped behavior changes.)

### D3. Form of `--require` [Decided]

- **Decision:** `--require` becomes a boolean flag meaning "every kind in `KINDS`"; the kind list goes away. (2026-12-19, decided on the recommendation.)
- Recommendation: the only caller with a kind list is the runner self-test (`scripts/test-conformance-runner.sh:173-174`, case 5a); it can get the same effect with a fixture directory holding one kind. A flag removes a value (`"all"`) and the unknown-kind error path.
- Alternative: keep the list. Rejected: it exists for phased rollout, which ended at P5-G.

### D4. What the test gates require [Decided]

- **Decision:** a vitest JSON report passes only when `numFailedTests == 0`, `numPendingTests == 0`, `numTodoTests == 0`, `numPassedTests == numTotalTests > 0`, the report was written by this run (the file is removed first), and the set of test files in the report equals the set of files the run was asked for (for `G-MD-TEST`, `git ls-files --cached --others --exclude-standard 'test/*.test.ts'`, so an untracked but not ignored test file counts, as for ENGLISH; `test/readme.test.ts` for `G-MD-README`). (2026-12-19, decided on the recommendation.)
- Recommendation: a fixed lower bound on the test count breaks on every test change; comparing with the tracked files catches a deleted or unloaded file without a number to maintain, and the pending/todo counts catch `skip`.
- Alternative: a minimum count; rejected for the reason above.

### D5. How a divergence entry proves its test reads the case [Decided]

- **Decision:** the test file an entry names must contain the entry's fixture path without `.json` (for example `geom_overlap/random-0013`). Tests that today check a different input than the fixture change to read the fixture. (2026-12-19, decided on the recommendation.)
- Recommendation: a text check is cheap and catches the observed defect (four geom entries name a test that reads only `random-0006`). The test then has to load the fixture to run it, which the coverage table's breakage check confirms.
- Alternative: run the TS adapter on each divergence fixture inside `divergences.test.ts` and compare with a value written in the entry; rejected because entries hold prose (`ts:`), not values, and `G-MD-CONFORMANCE` already runs every fixture.

---

## 3. Current state (2026-12-19)

### 3.1 Foundation

- `scripts/gates.sh` runs 13 gates in a fixed array plus `G-MD-FIXTURES-FRESH` and `G-MD-MODEL-FRESH` only if their scripts exist (`gates.sh:126-127`). It takes no arguments.
- `expect_empty` (`gates.sh:9-16`) looks at stdout only; `git grep` exits 0 on a match, 1 on none, and 128 on an error, so an error with no stdout passes. `gate_exact` discards the status with `|| true` (`gates.sh:87`). Affected: EXACT, LAYER, ENGLISH, MODEL-FRESH, FIXTURES-FRESH. Reproduced with `GIT_DIR=/nonexistent` and a banned word (rc=0; control rc=1).
- `gate_test` (`gates.sh:26-30`) checks `numFailedTests===0 && numTotalTests>0`; skipped tests count in `numTotalTests`. `gate_readme` runs vitest on one file and checks only the exit status.
- `gate_conformance_report` passes `--require all`; `scripts/conformance.ts` counts `checked` from the files it loads, so deleting fixture files lowers `checked` and still passes (741 deleted: `checked=654 failed=0`, rc=0).
- `scripts/check-codes.ts` iterates `src/core/generated/rules.json`; an empty array passes as "0 of 0".
- ENGLISH excludes `spec`, `conformance/fixtures`, `conformance/cases`, and `src/core/generated`. Japanese text exists today only in `spec/`, `conformance/fixtures/`, and the four generated JSON files `src/core/generated/{model,rules,ruleset-jp-fair-display,schemas}.json`; `conformance/cases` and `src/core/generated/README.md` have none. The first `git grep` has no `--untracked`.
- Fixture files: 1,395 tracked JSON files under `conformance/fixtures/`, 13 kinds (`build` 64, `changes` 19, `evaluate` 146, `expr` 469, `geom_area` 208, `geom_edge_points` 66, `geom_offset` 85, `geom_overlap` 106, `rename` 1, `render` 25, `to_json` 97, `transform` 1, `validate` 108).
- `conformance/divergences.yaml` has 25 entries. The entries for `geom_overlap/random-{0013,0029,0044,0063}` name `test/geom.test.ts > an overlap of 1000/1001 mm2 is an overlap`, which reads only `random-0006` (`test/geom.test.ts:121-128`). The entry for `evaluate/case-evaluate-yaml_anchor_alias` has an anchor on a table (`site: {a: &x {v: 1}, b: *x}`); the named test puts it on a scalar (`site: {a: &x 1, b: *x}`, `test/evaluate.test.ts:101`). `test/divergences.test.ts` checks only that a test of that name exists. Only 2 of the 25 entries name a test file that contains the entry's fixture path (`geom_overlap/random-0006` and `evaluate/case-components-at_one_coordinate`); the other 23 fail S21 until their tests read the fixture. The named files also include `test/expr.test.ts`, `test/validate.units.test.ts`, and `test/evaluate.rules.test.ts`.
- `test/readme.test.ts:71` requires a README line with `--require all`, and `test/readme.test.ts:76-91` runs README's sh blocks; `conformance/FORMAT.md:309-312` documents `--require <kind,...>|all`. Changing `--require` therefore changes README, FORMAT.md, and the README test in the same task.
- Further holes found by the plan audit: `G-MD-SPEC-UNCHANGED` passes when `git status` fails (`gates.sh:34`); `layer_hits` and `english_hits` run two `git grep` each and return only the last status; the second ENGLISH grep (paths) has no `--untracked`; a grep gate whose paths no longer exist passes (git grep exits 1); `G-MD-EXAMPLES` passes on 0 files (`compare-examples.ts:23,49`); `scripts/test-conformance-runner.sh` ignores a failure of its node set-up step (`:10-30`).
- Stale text: the comments at `gates.sh:69-72` ("Report only until the adapters exist", "Extended at each phase gate"), `REQUIRED_KINDS="all"`, and the `[ -f ... ]` branches.

### 3.2 Assumptions to check when starting

- Confirmed by the plan audit: vitest 5.1.2's JSON report has `numPendingTests`, `numTodoTests`, and `testResults[].name` (absolute file path).

---

## 4. Behavior specification

### 4.1 Grep and status gates

- **S1** A gate built on `git grep` fails when any of its `git grep` commands exits with a status other than 0 or 1, whatever it prints.
- **S2** A gate built on `git grep` fails when `git grep` finds a match (exit 0) and prints the matches.
- **S3** `G-MD-EXACT` fails on a banned token in its paths (no `|| true`).
- **S4** `G-MD-FIXTURES-FRESH` and `G-MD-MODEL-FRESH` fail when `git status` fails.
- **S5** `G-MD-FIXTURES-FRESH` and `G-MD-MODEL-FRESH` are always in the gate list; a missing export script makes the gate fail.
- **S25** `G-MD-SPEC-UNCHANGED` fails when `git status` fails.
- **S26** A grep gate fails when one of the paths it searches matches no file in `git ls-files`.
- **S27** `G-MD-EXAMPLES` fails when it compares 0 files.

### 4.2 Test gates

- **S6** `G-MD-TEST` fails when any test is skipped or todo.
- **S7** `G-MD-TEST` fails when a tracked `test/*.test.ts` file is missing from the report (not loaded, or deleted from the working tree).
- **S8** `G-MD-TEST` fails when `numPassedTests` differs from `numTotalTests` or is 0.
- **S9** `G-MD-README` applies the same report check to `test/readme.test.ts`, so `describe.skip` there fails it.

### 4.3 Conformance and codes

- **S10** `G-MD-CONFORMANCE` fails when the report's `checked` for a kind differs from the number of `*.json` files `git ls-files` lists under `conformance/fixtures/<kind>/`.
- **S11** `G-MD-CONFORMANCE` fails when any kind in `KINDS` has `checked == 0`.
- **S12** `scripts/conformance.ts --require` takes no value and blocks on failures, stale, or incomplete entries of every kind; `--require all`, `--require=all`, or `--require expr` is a usage error (exit 2).
- **S24** `README.md` and `conformance/FORMAT.md` show `--require` without a value, and `test/readme.test.ts` requires that form.
- **S28** `scripts/test-conformance-runner.sh` fails when its set-up step fails.
- **S13** `G-MD-CODES` fails when the set of codes in `src/core/generated/rules.json` differs from the set in `spec/definitions/rules.yaml`, or either is empty.

### 4.4 ENGLISH

- **S14** Both `G-MD-ENGLISH` searches (text and home paths) check untracked files that are not ignored.
- **S15** `G-MD-ENGLISH` checks `conformance/cases/` and `src/core/generated/README.md`.
- **S16** `G-MD-ENGLISH` still passes on the current tree (the generated JSON files and `spec/`, `conformance/fixtures/` stay excluded).

### 4.5 Running and structure

- **S17** `bash scripts/gates.sh <ID>...` runs only the named gates, in the order given; an unknown ID exits 2 before running anything. With no arguments it runs all of them.
- **S18** `scripts/gates.sh` contains no `REQUIRED_KINDS`, no `[ -f conformance/export`, and none of the stale comments of §3.1.
- **S19** `scripts/test-gates.sh` reproduces each defect of §3.1 in a throwaway copy of the repository and expects the gate to fail; it also expects each gate to pass on the unbroken copy. It never touches the working tree.
- **S20** `G-MD-GATES-SELFTEST` runs `scripts/test-gates.sh` as part of `bash scripts/gates.sh`.
- **S29** `scripts/test-gates.sh` tests the working tree's `scripts/gates.sh`, committed or not.
- **S30** `scripts/test-gates.sh` runs offline and without a git identity.
- **S31** `scripts/test-gates.sh` never starts `G-MD-GATES-SELFTEST` inside its copy.
- **S32** `G-MD-CONFORMANCE` fails when `scripts/conformance.ts --require` exits 1 (a fixture that no longer matches).
- **S33** `G-MD-CODES` fails when `rules.json` has a code that `spec/definitions/rules.yaml` lacks, and when a code is never emitted by the fixtures.
- **S34** `G-MD-SPEC-UNCHANGED` fails on a committed change under `spec/`.
- **S35** `scripts/test-gates.sh` fails when the set of S items it printed `ok` for differs from the list written in it, so a removed case or an early exit fails the gate.
- **S36** The vitest report check fails on a file the run was not asked for, on `numFailedTestSuites > 0` with no failing test, and on a non-zero vitest status; a report left from an earlier run is never judged.
- **S37** `bash scripts/gates.sh` exits 2 when an ID is given twice.

### 4.6 Divergence tests

- **S21** `test/divergences.test.ts` fails when an entry's named test file does not contain the entry's fixture path without `.json`.
- **S22** The geom overlap test checks every one of `random-{0006,0013,0029,0044,0063}` from its fixture (twice the area is 2000/1001 and `overlaps` is true).
- **S23** The anchor test for `case-evaluate-yaml_anchor_alias` reads that fixture's source and expects EVL-12.

### 4.7 What is added or changed

| Kind | ID / path |
| --- | --- |
| Gate | `G-MD-GATES-SELFTEST` (new) |
| Script | `scripts/test-gates.sh` (new); `scripts/gates.sh`, `scripts/conformance.ts`, `scripts/check-codes.ts`, `scripts/test-conformance-runner.sh` (changed) |
| CLI flag | `scripts/conformance.ts --require` (now boolean) |
| Tests | `test/divergences.test.ts`, `test/geom.test.ts`, `test/evaluate.test.ts` |
| Docs | `README.md` if it lists the gates or `--require` |

---

## 5. Machine-checkable goals

Prerequisite goals: every `G-MD-*` gate run by `bash scripts/gates.sh`. `BASE` is `$(git merge-base HEAD main)`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-GH-ALL` | `bash scripts/gates.sh` | exit 0, last line `All gates passed.`, and the output has a `PASS` line for each of the 16 gate IDs |
| `G-GH-SELFTEST` | `bash scripts/test-gates.sh` | exit 0; no `FAIL` line; `grep -oE '^ok S[0-9]+' \| sort -u` lists every S item that §5.3 assigns to `test-gates.sh` |
| `G-GH-NO-SRC` | `git diff --exit-code $BASE -- src spec conformance/fixtures` and `git status --porcelain -- src spec conformance/fixtures` | no diff, empty status |
| `G-GH-STALE` | the command below | no output |

```bash
grep -nE 'REQUIRED_KINDS|\[ -f conformance/export|Report only until|Extended at each phase' scripts/gates.sh
```

The CI run of a push is read with `gh run list --commit "$(git rev-parse HEAD)" --workflow ci.yml --json databaseId,conclusion` and `gh run watch <id> --exit-status`.

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `scripts/test-gates.sh` | each broken input of §3.1 makes its gate fail; the clean copy passes | P1-1 |
| `scripts/test-conformance-runner.sh` | `--require` as a flag; the old value form exits 2 | P1-1 |
| `test/divergences.test.ts` | S21 | P1-2 |
| `test/geom.test.ts` overlap `it.each` | S22, against the fixtures' inputs | P1-2 |
| `test/evaluate.test.ts` anchor test | S23 | P1-2 |

A failing test is not loosened; the cause is investigated.

Machine coverage: everything in §4. §8 has nothing that a command cannot decide.

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | boundary | `test-gates.sh` git shim that fails `-P` and plain greps, for EXACT, LAYER, ENGLISH | restore stdout-only `expect_empty` | P1-1 |
| S2 | normal | `test-gates.sh` a hit for each `git grep` of each grep gate (LAYER's import and `process.` patterns) | invert the status test | P1-1 |
| S3 | normal | `test-gates.sh` `Math.` in `src/core/num` | put back `\|\| true` | P1-1 |
| S4 | boundary | `test-gates.sh` `GIT_DIR=/nonexistent` for MODEL-FRESH | drop the status check | P1-1 |
| S5 | boundary | `test-gates.sh` export script removed | put back the `[ -f ]` branch | P1-1 |
| S6 | normal | `test-gates.sh` report with a skipped test | drop the pending check | P1-1 |
| S7 | boundary | `test-gates.sh` report missing one file | drop the file-set check | P1-1 |
| S8 | boundary | `test-gates.sh` report with 0 tests | drop `> 0` | P1-1 |
| S9 | real path | `test-gates.sh` `describe.skip` in `test/readme.test.ts` of the copy | let `gate_readme` check the exit status only | P1-1 |
| S10 | boundary | `test-gates.sh` deleted `geom_area` fixtures in the copy | compare `checked` with the loaded files | P1-1 |
| S11 | boundary | `test-gates.sh` report with one kind at 0 | drop the per-kind check | P1-1 |
| S12 | normal | `test-conformance-runner.sh` cases using `--require`; `--require all` exits 2 | keep accepting a value | P1-1 |
| S13 | boundary | `test-gates.sh` `rules.json` set to `[]` in the copy | compare only the codes emitted | P1-1 |
| S14 | boundary | `test-gates.sh` untracked file with Japanese | drop `--untracked` | P1-1 |
| S15 | normal | `test-gates.sh` Japanese in `conformance/cases/` and `src/core/generated/README.md` | put back the directory exclusions | P1-1 |
| S16 | normal | `G-GH-ALL` | exclude nothing | P1-1 |
| S17 | normal | `test-gates.sh` runs two IDs in a given order, an unknown ID alone, and a known with an unknown ID (exit 2, no `== ` line) | ignore arguments; validate IDs while running | P1-1 |
| S18 | normal | `G-GH-STALE` | leave a stale comment | P1-1 |
| S19 | side effects | `test-gates.sh` compares `git status --porcelain --ignored` and a hash of `git diff` of the working tree before and after, and `find` lists no file of the working tree newer than its start marker (the copy's `node_modules` is a real directory of links, so vitest's cache stays in the copy) | write `.cache/vitest.json` or `node_modules/.vite` of the working tree | P1-1 |
| S20 | real path | `G-GH-ALL` lists `PASS G-MD-GATES-SELFTEST` | drop it from the list | P1-1 |
| S24 | document | `test/readme.test.ts` requires the flag form | put `--require all` back into README | P1-1 |
| S25 | boundary | `test-gates.sh` broken `GIT_INDEX_FILE` | drop the status check | P1-1 |
| S26 | boundary | `test-gates.sh` renames `src/core/geom/surd.ts` in the copy | drop the path check | P1-1 |
| S27 | boundary | `test-gates.sh` empties `spec/examples/build` in the copy | drop the 0-file check | P1-1 |
| S28 | boundary | `test-gates.sh` removes a fixture kind and runs the runner self-test | ignore the set-up status | P1-1 |
| S29 | real path | `test-gates.sh` copies the working tree's `gates.sh` | test the committed `gates.sh` | P1-1 |
| S30 | real path | `G-GH-SELFTEST` run with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npm_config_offline=true` | commit inside the copy | P1-1 |
| S32 | normal | `test-gates.sh` changes one fixture's `expect` in the small copy | let the gate ignore the runner's status | P2-2 |
| S33 | boundary | `test-gates.sh` adds an unknown code to `rules.json`; runs CODES on the small copy (codes never emitted) | drop the extra-code check; always return 0 | P2-2 |
| S34 | normal | `test-gates.sh` commits a change under `spec/` in the copy | drop `git diff b6ef7b1 HEAD` | P2-2 |
| S35 | boundary | `test-gates.sh` run with one case removed fails | compare only the failure count | P2-2 |
| S36 | boundary | `test-gates.sh` report cases: an extra file, a failed suite with no failed test, vitest status 1, a stale passing report with an `npx` that writes nothing | drop each check | P2-2 |
| S37 | boundary | `test-gates.sh` passes one ID twice | accept duplicates | P2-2 |
| S31 | order | `test-gates.sh` runs single gates in the copy | run `gates.sh` with no arguments in the copy (it then never ends) | P1-1 |
| S21 | normal | `test/divergences.test.ts` | stop comparing the fixture path | P1-2 |
| S22 | normal | `test/geom.test.ts` overlap `it.each` | remove `random-0013` from the list (then S21 fails) and change the expected area (then S22 fails) | P1-2 |
| S23 | normal | `test/evaluate.test.ts` anchor test | read an inline scalar anchor instead (then S21 fails) | P1-2 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/gate-hardening.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/gate-hardening.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/gate-hardening.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P2-2 (12): nine breakages of the implementation that the self-test missed (the runner's status, the extra-code and never-emitted checks of CODES, SPEC-UNCHANGED's diff, LAYER's second grep, and four parts of the report check) became S32–S37 and cases; writes into the working tree's ignored `node_modules/.vite` tightened S19; S1 and S2 now name the cases that reach them; S30's case was renamed; S10 compares per kind; README says which goals the self-test covers. None was left out.

Findings of the independent plan audit (17): taken into §3.1, §4 (S24–S31), D4, §5.1, and this table: the `--require` ordering with the README test, the 23 entries that fail S21, the Japanese middle dot in this plan that ENGLISH caught, the `\|` in the STALE command, SPEC-UNCHANGED, each grep's status, the second ENGLISH grep, vanished paths, EXAMPLES at 0, the runner set-up, how the copy is made, recursion, ignored writes, more single-gate cases, a stale report, untracked test files, `--require=all`, the `ok S<n>` output form, and reading CI by SHA. Not taken:

- S21 is a whole-file text match, so a comment with the path passes it — accepted: the check catches the observed defect cheaply, and the tests changed in P1-2 read the fixtures; a stronger check would need a value per entry (D5).
- `conformance/export_model.py` does not remove a generated file it stopped writing (`export_model.py:58-61`) — out of scope (no gate passes wrongly today); recorded for a later candidate.
- `ci.yml`'s `if [ -f conformance/requirements.txt ]` — candidate C4.
- Breakages of the implementation are checked by hand and noted in commit messages rather than scripted — the maintainer's planning rules keep them there; broken inputs are scripted cases.
- TYPES, DETERMINISM, and PYYAML get no S item: TYPES fails on any output or status, and the other two already fail on 0 files (`determinism.sh:31`, `check-pyyaml-roundtrip.sh:51`).

---

## 6. Phases and tasks

Status reports name each gate. Commits are per task or smaller. The phase gate runs `bash scripts/gates.sh`, pushes, and reads the CI run of that push.

### Phase 0 — Decisions and preparation

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/gate-hardening.md` is 5, `grep -c '\[Open\]' plans/gate-hardening.md` is 0 |
| P0-2 | Branch `gate-hardening` from `main`; record the baseline in §9 | `git merge-base --is-ancestor main gate-hardening`; `bash scripts/gates.sh` passes at the start |

### Phase 1 — Gates and tests

| ID | Task | Done condition |
| --- | --- | --- |
| P1-1 | §4.1–§4.5: `gates.sh`, `conformance.ts`, `check-codes.ts`, `compare-examples.ts`, `test-conformance-runner.sh`, new `test-gates.sh`, and the `--require` docs (S24) | `G-GH-SELFTEST`, `G-GH-STALE`, `G-GH-NO-SRC`, `bash scripts/test-conformance-runner.sh`; the breakages of §5.3 for S1–S20 and S24–S31 each make `test-gates.sh` fail (broken inputs are the self-test's cases; breakages of the implementation are noted in the commit message) |
| P1-2 | §4.6: divergence test and the geom and anchor tests | `npx vitest run test/divergences.test.ts test/geom.test.ts test/evaluate.test.ts` passes with 0 skipped; the §5.3 breakages for S21–S23 fail it |
| P1-G | Phase gate | `G-GH-ALL` locally; push `gate-hardening`; the CI run of that push succeeds |

### Phase 2 — Finishing

| ID | Task | Done condition |
| --- | --- | --- |
| P2-1 | README: mention `G-MD-GATES-SELFTEST` and single-gate runs | `G-MD-README`; `grep -c 'G-MD-GATES-SELFTEST' README.md` is at least 1 |
| P2-2 | Coverage audit by an independent subagent, and the cases it shows missing (S32–S37) (§1, §4, §8, the coverage table, the test sources) | the coverage check prints nothing and 0; the findings and their handling are at the end of §5.3 |
| P2-3 | Final gate, merge into `main` with `--no-ff`, push `main` | `G-GH-ALL` on `main`; the CI run of the push succeeds |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `scripts/gates.sh`, `scripts/test-gates.sh`, `scripts/conformance.ts`, `scripts/check-codes.ts`, `scripts/compare-examples.ts`, `scripts/test-conformance-runner.sh`, `README.md`, `conformance/FORMAT.md`, `test/readme.test.ts` |
| P1-2 | P0-2 | `test/divergences.test.ts` and the test files the 25 entries name (`test/geom.test.ts`, `test/evaluate.test.ts`, `test/expr.test.ts`, `test/validate.units.test.ts`, `test/evaluate.rules.test.ts`) |
| P2-1 | P1-G | `README.md` |
| P2-2 | P2-1 | `plans/gate-hardening.md` |
| P2-3 | P2-2 | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `36ff1b1` on `main`; `bash scripts/gates.sh` passes with 15 gates
- Phase gates:
  - P1-G — push `5752f75` (after merging `main` at `1f12843`, which added `src/core/geom/box.ts` to EXACT's paths), CI run `50336542874` (success); 16 gates, 2018 tests, 73 self-test cases
- Changed outputs: none (`src/`, `spec/`, and the fixtures are unchanged)
- End: every goal passes on `main` after the merge: 16 gates, 2018 tests, 86 gate self-test cases covering S1–S11, S13–S20, S24–S37 (S12 is in the runner self-test, S21–S23 in vitest); 25 divergences, each read by its test

---

## 10. Risks

- **R1. The self-test is slow**: copying the repository and running gates in it could add minutes. Run only the cheap gate functions on the copy (grep gates, report checks on crafted JSON, `check-codes.ts` on an edited copy); the full test and conformance runs stay in their own gates.
- **R2. The vitest report shape changes on upgrade**: the report check reads named fields. `test-gates.sh` feeds it a report from a real `vitest run` on one small test file, so a renamed field fails the self-test.
