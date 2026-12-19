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
- No code change, no version change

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

- **Decision:** `conformance/FORMAT.md` owns the fixture format, the divergence entry's fields, and the adapter contract; README owns how to run and regenerate things (it is what a user reads first, and `test/readme.test.ts` runs its commands). `divergences.yaml`'s header, `scripts/adapters/README.md`, `scripts/lib/fixtures.ts`' header, and `src/core/generated/README.md` keep one sentence that points to the owner. `FORMAT.md` no longer says "the only description" of its own; it says it is the description of the format. (2026-12-19, decided on the recommendation.)

### D5. Numbers in README [Decided]

- **Decision:** README keeps a number only when `test/readme.test.ts` compares it with the repository (today: the 98 rule codes, the limits table, the pinned versions, the version); the fixture count goes. (2026-12-19, decided on the recommendation: a test is cheaper than a count that drifts, and the count tells a user nothing they need.)

---

## 3. Current state (2026-12-19, on `0653813`)

- `README.md:193` says "`conformance/fixtures/` holds 1438 fixtures" (true now; 1388 at the review, against 1395).
- `README.md:106` says `src/core/index.ts` "exports four functions and two error classes" (true now; the C5 plan's test compares the value exports with README).
- Divergence fields: `README.md:254-` ("Reading `conformance/divergences.yaml`"), `conformance/FORMAT.md` (its divergences section), `conformance/divergences.yaml:1-15`.
- Regeneration: README ("Regenerate the fixtures"), `conformance/FORMAT.md:7-13`, `src/core/generated/README.md:5-11` (with `pyyaml==6.0.5` written by hand; `conformance/requirements.txt` pins it).
- Adapter contract: `conformance/FORMAT.md` ("Adapters", about line 265), `scripts/adapters/README.md`, `scripts/lib/fixtures.ts:1-9`.
- `conformance/FORMAT.md:5` says "This file is the only description of their format."
- `plans/ts-conformant-impl.md` has no completion line.

---

## 4. Behavior specification

- **S1** The fields of a divergence entry (`case`, `type` with its two values, `spec`, `reference`, `ts`, `test`, and which are required for each type) are described only in `conformance/FORMAT.md`; README and the header of `divergences.yaml` point to it and do not list the fields.
- **S2** The regeneration commands are written only in README; `FORMAT.md` and `src/core/generated/README.md` point to README, and no file but `conformance/requirements.txt` names a package version.
- **S3** The adapter contract is described only in `FORMAT.md`; `scripts/adapters/README.md` and `scripts/lib/fixtures.ts` point to it.
- **S4** `FORMAT.md` does not claim to be the only description of anything.
- **S5** README states no count of fixtures, tests, or divergences; each number README states is one `test/readme.test.ts` compares with the repository.
- **S6** `plans/ts-conformant-impl.md` begins (after its title) with one line that it is complete and that README describes the current layout; nothing else in it changes.
- **S7** `test/readme.test.ts` still finds every command and claim it checked before (no check is removed, only moved to the owner it now points to).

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
| `G-DA-ONE` | `git grep -lE 'reference: +what the reference|^ *#? *reference:' -- README.md conformance/FORMAT.md conformance/divergences.yaml`; `git grep -lE 'pyyaml==|PyYAML==' -- ':!conformance/requirements.txt' ':!spec' ':!plans'`; `git grep -n 'the only description' -- conformance` | the field list in `FORMAT.md` only; no pinned version outside `requirements.txt`; no "only description" |
| `G-DA-CODE` | `git diff --exit-code 0653813 -- src spec conformance/fixtures conformance/cases scripts/*.ts scripts/*.sh` and the diff of `conformance/divergences.yaml` touches only lines starting with `#` | no code change |
| `G-DA-PLAN` | `git diff 0653813 -- plans/ts-conformant-impl.md` | one added line, nothing removed |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/readme.test.ts` | S5 (no fixture, test, or divergence count; each stated count compared), S7 (every check kept), S1–S3 (README points to `FORMAT.md` and lists no divergence field) | P1-1 |
| `G-DA-ONE`, `G-DA-CODE`, `G-DA-PLAN` | S1–S4, S6 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | document | `G-DA-ONE`; `readme.test.ts` README lists no field names of an entry | keep the field list in README | P1-1 |
| S2 | document | `G-DA-ONE` | keep `pyyaml==6.0.5` in `generated/README.md` | P1-1 |
| S3 | document | a grep that `scripts/adapters/README.md` and `fixtures.ts`' header do not describe the return shape (`{ok:`) | keep the contract in `fixtures.ts` | P1-1 |
| S4 | document | `G-DA-ONE` | keep "the only description" | P1-1 |
| S5 | document | `readme.test.ts` a scan of README for a number followed by `fixtures`, `tests`, or `divergences` | write "holds 1438 fixtures" again | P1-1 |
| S6 | document | `G-DA-PLAN` | edit another line of the old plan | P1-1 |
| S7 | data | `readme.test.ts` (the count of `it` cases does not drop; the README commands still run) | delete a check | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/docs-agree.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/docs-agree.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/docs-agree.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the independent audit that were not taken, and why: none yet.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/docs-agree.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main docs-agree` |
| P1-1 | §4 | `npx vitest run test/readme.test.ts` passes with 0 skipped; `G-DA-ALL`; `G-DA-ONE`; `G-DA-CODE`; `G-DA-PLAN`; the §5.3 breakages fail (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-DA-PR` |
| P1-3 | Merge into `main`, push | `G-DA-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.1 |
| P1-2 | P1-1 | `plans/docs-agree.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `0653813` on `main`; 17 gates pass; 68 divergences; 1,438 fixtures

---

## 10. Risks

- **R1. A pointer leaves a reader without what they need**: each pointer names the section it points to, and `test/readme.test.ts` keeps checking the commands README runs.
