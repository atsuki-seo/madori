# Implementation plan: one description of each thing, and no number that drifts (docs-agree)

- Created: 2026-12-19
- Target: this repository, branch `docs-agree` from `main` at `0653813`. `README.md`, `conformance/FORMAT.md`, `conformance/divergences.yaml`'s header, `src/core/generated/README.md`, `scripts/adapters/README.md`, `scripts/lib/fixtures.ts`' header, `plans/ts-conformant-impl.md`'s header, `test/readme.test.ts`
- Ground rules: the maintainer's working rules. Prerequisite goals: the 17 `G-MD-*` gates, the commit-time hooks, CI on pull requests. Candidate C15 of the maintainer's structure-review campaign, which fixed part of the design beforehand (D3)

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D3), and 4 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: the same thing is described in three places, and the copies already disagree. The fields of a divergence entry are described in `README.md`, `conformance/FORMAT.md`, and the header of `conformance/divergences.yaml` (README lists one type and makes every field required; the others allow `float-last-unit` with `case` only). The fixture regeneration is described in README, `FORMAT.md`, and `src/core/generated/README.md` (only the last pins `pyyaml==6.0.5` by hand). The adapter contract is in `FORMAT.md`, `scripts/adapters/README.md`, and the header of `scripts/lib/fixtures.ts`. `FORMAT.md` calls itself "the only description". README also states a count of fixtures, which has drifted before (1388 against 1395 in the review; it says 1438 today because the last plan fixed it by hand). Keep one description of each, let the others point to it, and keep no count in prose that a test does not compare with the repository.

### In scope

- One owner per description (D4); the other places point to it in one sentence
- README states no count of fixtures, tests, or divergences in prose; a count it does state (the 98 rule codes, the limits table) is compared with the repository by `test/readme.test.ts`
- `plans/ts-conformant-impl.md` gets one line at the top that the plan is complete and README describes the current layout (D3)
- No code change except two in the conformance runner that the coverage audit found (a divergence whose case names no kind was not counted stale, S9; a missing `--divergences` file read as no entries and now exits 2), no version change

### Out of scope (with reasons)

- **Rewriting finished plans**: D3; they are records
- **The counts inside finished plans' logs**: records of their time

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `docs-agree` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.6). (2026-12-19, decided on the recommendation: the campaign marks C15 "version: unchanged".)

### D3. Finished plans [Decided]

- **Decision:** the finished plan `plans/ts-conformant-impl.md` is a record and is not corrected; one line at its top says it is complete and README describes the current layout. (2026-12-18, decided by the maintainer in the campaign.)

### D4. Who owns which description [Decided]

- **Decision:** `conformance/FORMAT.md` owns the fixture format, the divergence entries (a new `## Divergences` section, written from `scripts/lib/fixtures.ts` and `scripts/conformance.ts`, which govern), the acceptance of last-unit differences, the runner's report and `--require`, and the adapter contract; README owns the commands that run and regenerate things (it is what a user reads first, and `test/readme.test.ts` runs its commands). Each other place replaces only the duplicated text with one sentence naming the owner's section; a fact found only there moves to the owner first; no file is deleted (`scripts/test-gates.sh` appends to `scripts/adapters/README.md` and `src/core/generated/README.md` to test `G-MD-ENGLISH`). `FORMAT.md` no longer says "the only description" of its own; it says it is the description of the format. (2026-12-19, decided on the recommendation.)

### D5. Numbers in README [Decided]

- **Decision:** README states no count of repository contents except the rule codes (compared with `spec/definitions/rules.yaml` by a new test), the exported functions and classes, the limits table, the pinned versions, and the version, each compared by `test/readme.test.ts`; the fixture count goes. Constants of the spec or the code that README quotes (2^53, 4,300, 400 m, 0.5 mm, 1 mm²) are not counts and stay. The plan audit found `FORMAT.md`'s "Today's counts" and "about 10 MB today"; they go too (the minimums are `MIN_RECORDED` in `conformance/export.py`). (2026-12-19, decided on the recommendation: a test is cheaper than a count that drifts, and the count tells a user nothing they need.)

---

## 3. Current state (2026-12-19, on `0653813`)

- `README.md:193` says "`conformance/fixtures/` holds 1438 fixtures" (true now; 1388 at the review, against 1395).
- `README.md:106` says `src/core/index.ts` "exports four functions and two error classes" (true now; the C5 plan's test compares the value exports with README).
- Divergence fields: `README.md:254-` ("Reading `conformance/divergences.yaml`"), the last paragraph of `conformance/FORMAT.md`'s "Adapters" (`:303-307`; no section of its own), `conformance/divergences.yaml:1-15`. All three disagree with the code (`scripts/lib/fixtures.ts:383-407`, `scripts/conformance.ts:94-127`): README makes every field required and lists one type; the yaml header says "all required" and "needs only `case`"; none says that values must be non-empty, that an unknown type, a repeated case, or a non-mapping makes an entry incomplete, that `float-last-unit` needs `type` too, or that a listed case is accepted only when it fails (not when its adapter throws, which only `scripts/adapters/README.md:25-26` says).
- Last-unit differences: `README.md:274-276` (too broad), `FORMAT.md:293-301`, the yaml header `:13-15`. The runner's report and `--require`: `README.md:205-206` (lists fewer fields), `FORMAT.md:309-317`.
- `README.md:10` states 98 rule codes; no test compares it (it is right today).
- Regeneration: README ("Regenerate the fixtures"), `conformance/FORMAT.md:7-13`, `src/core/generated/README.md:5-11` (with `pyyaml==6.0.5` written by hand; `conformance/requirements.txt` pins it).
- Adapter contract: `conformance/FORMAT.md` ("Adapters", about line 265), `scripts/adapters/README.md`, `scripts/lib/fixtures.ts:1-9`.
- `conformance/FORMAT.md:5` says "This file is the only description of their format."
- `plans/ts-conformant-impl.md` has no completion line.

---

## 4. Behavior specification

- **S1** The divergence entries (their fields, non-empty values, the two types and what each needs, when an entry is incomplete, when a listed case is accepted, the form of `test`) and the acceptance of last-unit differences are described only in `conformance/FORMAT.md`'s `## Divergences`, which agrees with the code; README and the header of `divergences.yaml` point to it and list no field.
- **S8** The field and type names in `FORMAT.md`'s `## Divergences` are the strings of `REQUIRED_FIELDS` and `DIVERGENCE_TYPES` in `scripts/lib/fixtures.ts`.
- **S2** No Markdown file but README gives the regeneration commands (`FORMAT.md` and `src/core/generated/README.md` point to README); no file outside `conformance/requirements.txt` pins a Python package.
- **S3** The adapter contract is described only in `FORMAT.md`; `scripts/adapters/README.md` and `scripts/lib/fixtures.ts` point to it.
- **S4** `FORMAT.md` does not claim to be the only description of anything.
- **S5** README states no count of fixtures, tests, divergences, entries, or cases, and every other count it states (the rule codes, the CLI usages, the parts of the layout, the CI jobs, the tool versions, the import ranks, 2^53, 0.5 mm, about 400 m) is compared with its source by `test/readme.test.ts`.
- **S9** A divergence whose `case` names no fixture is `stale` and fails `--require`, whether or not its directory names a kind (`scripts/conformance.ts`, checked by `scripts/test-conformance-runner.sh`).
- **S10** Each statement of `FORMAT.md`'s `## Divergences` has a test that fails when the code stops doing it: empty values, non-mapping entries, unknown types, repeated cases, the fields each type needs, and acceptance only of a `failed` case (`test/fixtures-lib.test.ts`, `scripts/test-conformance-runner.sh`).
- **S11** README says what runs Python truthfully: the conformance comparison never does; `npm test` needs `.venv` (`test/ci.test.ts`, `test/hooks.test.ts`).
- **S6** `plans/ts-conformant-impl.md` begins (after its title) with one line that it is complete and that README describes the current layout; nothing else in it changes.
- **S7** `test/readme.test.ts` keeps every check it had (`numTotalTests` of its JSON report at least 31, the count after P1-1; 25 at the start), and a section it cuts out of README must exist.

### 4.1 What is added or changed

| Kind | ID / path |
| --- | --- |
| Docs | `README.md`, `conformance/FORMAT.md`, `conformance/divergences.yaml` (header comment only), `src/core/generated/README.md`, `scripts/adapters/README.md`, `scripts/lib/fixtures.ts` (header comment only), `plans/ts-conformant-impl.md` (one line) |
| Tests | `test/readme.test.ts` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `0653813`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-DA-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 17 `PASS G-MD-*` lines; 68 divergences |
| `G-DA-PR` | the pull request's run | both jobs succeed |
| `G-DA-MAIN` | the push run of `main` after the merge | one run, success |
| `G-DA-ONE` | `grep -nE '^#\s+(case|type|spec|reference|ts|test):' conformance/divergences.yaml`; ``git grep -nE '^\| `(case|type|spec|reference|ts|test)` \|' -- README.md``; `git grep -nE 'pip install|-m venv|python3 conformance/export' -- '*.md' ':!README.md' ':!plans' ':!spec'`; `git grep -niE '(pyyaml|shapely|mpmath|jsonschema|numpy|referencing|attrs|rpds-py)[=<>~]=' -- ':!conformance/requirements.txt' ':!plans' ':!spec'`; `git grep -niE 'only (description|place)|sole (description|place)' -- conformance`; `git grep -nE '\{ ?"?ok"?:|kind: ?"?(eval|rejected)|default-exports?' -- scripts/adapters/README.md` and the same grep on `sed -n '1,/^$/p' scripts/lib/fixtures.ts` | every output empty; both adapter files name `FORMAT.md`'s Adapters (since P1-3 `test/readme.test.ts` runs these checks on every tracked and untracked file, so they hold after this plan) |
| `G-DA-CODE` | `git diff --name-only 0653813 -- . ':!plans/docs-agree.md'`; `diff <(git show 0653813:conformance/divergences.yaml | grep -vE '^(#|$)') <(grep -vE '^(#|$)' conformance/divergences.yaml)`; `diff <(git show 0653813:scripts/lib/fixtures.ts | sed '1,/^$/d') <(sed '1,/^$/d' scripts/lib/fixtures.ts)` | only documents, comments, and tests changed; both diffs empty |
| `G-DA-PLAN` | `git diff --numstat 0653813 -- plans/ts-conformant-impl.md | cut -f1,2`; `sed -n 2,3p plans/ts-conformant-impl.md` | `1<TAB>0`; the line says complete and names README |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/readme.test.ts` | S5 (no fixture, test, or divergence count; the rule codes compared), S7 (the cut-out sections exist), S1 and S8 (README lists no field; `FORMAT.md`'s names match `fixtures.ts`) | P1-1 |
| `G-DA-ONE`, `G-DA-CODE`, `G-DA-PLAN` | S1–S4, S6 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | document | `G-DA-ONE`; `readme.test.ts` README lists no field names of an entry | keep the field table in README | P1-1 |
| S8 | document | `readme.test.ts` the names in `FORMAT.md`'s `## Divergences` against `fixtures.ts` | drop `test` from the section | P1-1 |
| S2 | document | `G-DA-ONE` | keep `pyyaml==6.0.5` in `generated/README.md`; keep `FORMAT.md`'s regeneration block | P1-1 |
| S3 | document | `G-DA-ONE` (the adapter greps) | keep the contract in `fixtures.ts` | P1-1 |
| S4 | document | `G-DA-ONE`; `readme.test.ts` | write "the sole description" | P1-1, P1-3 |
| S5 | document | `readme.test.ts` a scan of README for a number followed within a few words by `fixture`, `test`, `divergence`, `entry`, or `case`; the rule codes against `rules.yaml` | write "holds 1438 fixtures" again; write 97 rule codes | P1-1 |
| S6 | document | `G-DA-PLAN` | edit another line of the old plan | P1-1 |
| S9 | normal | `scripts/test-conformance-runner.sh` a case `test_rules-0001.json` without its directory | stop counting it stale | P1-3 |
| S10 | boundary | `test/fixtures-lib.test.ts`, `scripts/test-conformance-runner.sh` | accept an empty value; drop the unknown-type check; drop the duplicate check; accept a case whose adapter threw | P1-3 |
| S11 | document | `test/readme.test.ts` | write "The TypeScript tests never run Python" again | P1-3 |
| S7 | data | `numTotalTests` at least 31; `readme.test.ts` a cut-out section exists | delete a check; rename `## Limits of this implementation` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/docs-agree.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/docs-agree.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/docs-agree.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (P1-3): a case without its kind directory passed `--require` (S9, a code fix); `FORMAT.md`'s divergence rules had name checks only (S10); README said the tests never run Python (S11); "the sole description", a reworded count, a field list without backticks, and commands or pins in another Markdown file passed every permanent check, so `G-DA-ONE`'s greps moved into `test/readme.test.ts`; the yaml header could be deleted; `near` was called `float-last-unit`; and the report's exit 2 cases were missing. All were taken. No fact went missing in the move.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): `G-DA-ONE`'s first grep matched every entry of the yaml and nothing in README, `G-DA-CODE`'s unquoted globs missed `scripts/lib` and `scripts/adapters`, no test compared the 98 rule codes, `FORMAT.md` had no divergence section and disagreed with the code, S2–S4 had greps that rewording passed, deleting a file would hollow `test-gates.sh`'s English cases, S7 had no command, and more places repeated each other (last-unit differences, the runner's report). All were taken. Not taken: comparing README's layer order and hook list with `scripts/check-layers.ts` and `.githooks/pre-commit` (they agree today; left for the next review).

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/docs-agree.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main docs-agree` |
| P1-1 | §4 | `npx vitest run test/readme.test.ts` passes with 0 skipped; `G-DA-ALL`; `G-DA-ONE`; `G-DA-CODE`; `G-DA-PLAN`; the §5.3 breakages fail (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-3 | The coverage audit's fixes (S9–S11, the permanent greps) | `G-DA-ALL`; the §5.3 breakages of S9–S11 fail |
| P1-G | Pull request | `G-DA-PR` |
| P1-4 | Merge into `main`, push | `G-DA-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.1 |
| P1-2 | P1-1 | `plans/docs-agree.md` |
| P1-G | P1-3 | — |
| P1-3 | P1-2 | `scripts/conformance.ts`, `scripts/test-conformance-runner.sh`, `test/fixtures-lib.test.ts`, `test/readme.test.ts`, `README.md`, `conformance/FORMAT.md` |
| P1-4 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `0653813` on `main`; 17 gates pass; 68 divergences; 1,438 fixtures; `test/readme.test.ts` 25 tests
- Phase gates:
  - P1-G — pull request #13, run `50470403075` on `bb082c9` (success, both jobs)
  - P1-G after P1-3 — run `50473005987` on `2d7aad2` (success, both jobs)
- End: every goal passes on `main` after the merge: 17 gates; 68 divergences
- Changed outputs: none (documents, comments, and tests only). `FORMAT.md` gained `## Divergences` and `## Report`, written from the code, and names `plans/ts-conformant-impl.md` once for its decision IDs. README's prose counts that stay are compared with their sources (the rule codes, the CLI usages, the CI jobs, the tool versions, the import ranks, 2^53, 0.5 mm, about 400 m); 100,000, 1,000, 1 mm², and the export count went. Kept without a comparison: Python's 4,300 digits (the readme test does not run Python) and the exit codes (the CLI tests check them). The yaml header's pointer is checked only when the header exists, because `scripts/test-gates.sh` runs the readme test on a bare `[]`. `test/readme.test.ts` has 31 tests
- P1-3: the runner counts a case without a kind directory as stale and exits 2 on a missing `--divergences` file; `scripts/test-conformance-runner.sh` gained cases for both, for repeated and incomplete entries, a case whose adapter threw or is missing, and a malformed result; `test/fixtures-lib.test.ts` tests each rule of `parseDivergences`; `FORMAT.md`'s Report lists every exit-2 case. The readme test's file scan reads only files (the gate self-test's checkout links `.venv`)

---

## 10. Risks

- **R1. A pointer leaves a reader without what they need**: each pointer names the section it points to, and `test/readme.test.ts` keeps checking the commands README runs.
