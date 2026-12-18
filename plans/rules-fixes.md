# Implementation plan: fix two errors in applying rules (rules-fixes)

- Created: 2026-12-19
- Target: this repository, branch `rules-fixes` from `main` at `685fb8c`. `src/core/evaluate/rules.ts`
- Ground rules: the maintainer's working rules. Prerequisite goals: the 16 `G-MD-*` gates, the commit-time hooks, CI on pull requests (`plans/ci-tidy.md`), and the limits of `plans/api-errors.md`. Candidate C6 of the maintainer's structure-review campaign, which fixed part of the design beforehand (D3)

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D3), and 3 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: two defects in `src/core/evaluate/rules.ts`. (1) The rules check reads every key of a rule's added content as a template, so a key such as `note{unit.floor}` that the walk keeps as written is rejected with EVL-13. (2) The unit type a rule set creates is named by joining the original type and the rule ids with `__`, so a rule id containing `__`, or two rules with the same id, make two different rule sets produce the same type id and silently share a type.

### In scope

- The rules check reads as templates exactly the keys the walk expands (`KEY_TEMPLATE_FIELDS`, D4)
- Rule ids that contain `__`, and repeated rule ids, are rejected with EVL-12 (D3)
- Version 0.1.2 (D2)

### Out of scope (with reasons)

- **Sharing the walk's expression extraction with the rules check**: candidate C12 makes the walk's extractor the one the rules check uses; this plan only imports the walk's key set, the smallest change that makes both agree today

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `rules-fixes` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation, as in `plans/api-errors.md`.)

### D2. Version number [Decided]

- **Decision:** 0.1.1 → 0.1.2 in `package.json`, `package-lock.json`, and README's "The version is 0.1.2." (2026-12-18, the campaign: "patch +1".)

### D3. Rule ids that would clash [Decided]

- **Decision:** evaluation rejects the rule ids that let two rule sets create the same unit type id (an id containing `__`, the same id on two rules); the code comes from the spec's table. (2026-12-18, decided by the maintainer in the campaign.)
- The code is **EVL-12**: SPEC 3.2 (`SPEC.md:113`) says the evaluator creates ids containing `__` in 5.11 and that writing an id equal to a created one is EVL-12 (it does not forbid `__` in a rule id, so S4 and S5 are this implementation's tightening, with D3's reason: provenance's `rules_applied` is a table by rule id, so ids must be distinct), and the existing check of a written type id equal to a created one already uses EVL-12 (`rules.ts:78`). The repeated id gets EVL-12 too, at the second rule's path: the spec is silent on repeated rule ids (decided on the recommendation).

### D4. Which keys are templates [Decided]

- **Decision:** the rules check expands a key as a template only under the fields whose keys the walk expands, by importing the walk's `KEY_TEMPLATE_FIELDS` (`walk.ts:14`; today `nodes` and `heights`). (2026-12-19, decided on the recommendation: one set, so the two cannot drift again until C12 merges the extractors.)

---

## 3. Current state (2026-12-19)

- `rules.ts:142-195` (the check that added content reads parameters only, S38 of `plans/ts-conformant-impl.md`) calls `templateParts(k)` on every key (`rules.ts:163`), while the walk treats keys as templates only under `KEY_TEMPLATE_FIELDS` (`walk.ts:88`). Reproduction: a rule adding `{note{unit.floor}: x}` under a level's `ext` is rejected with EVL-13; the walk would keep the key as written. The comment at `rules.ts:162` ("Every expression the walk would evaluate") says the check should match the walk.
- `rules.ts:75` joins `[original, ...hits.map((r) => r.id)].join("__")`. With rules `a`, `b`, and `a__b`, a unit hit by `a` and `b` and a unit hit by `a__b` alone both get `type_1k__a__b`; the second uses the first's derived type, evaluation exits 0, validation reports 0 errors, and provenance records `a__b: [u102]` (campaign reproduction `rules/clash.yaml`). Two rules with id `r` give `type_1k__r__r` (`rules/dupid.yaml`).
- The id pattern (`SPEC.md:113`) is `^[a-z][a-z0-9_]*$`, which allows `__`.

---

## 4. Behavior specification

### 4.1 Keys

- **S1** A rule that adds, under a field outside `KEY_TEMPLATE_FIELDS` and outside `ext` (for example an equipment's `mount`), a key containing `{unit.floor}` passes the rules check; the key appears in the result as written, and validation then reports SCH-01 for the undefined field. (A level's `ext` cannot be added by a rule, and `ext` is skipped by the check already, so neither reproduces the defect.)
- **S10** The rules check passes the enclosing key down through lists, repeat bodies, and `cases`' `then`/`else` as the walk does (`walk.ts:143,145`): `"=unit.floor"` in the `then` of a text field's `cases` is accepted as text, and a key `p{unit.floor}` in the `then` of a `nodes` `cases` is rejected with EVL-13.
- **S2** A rule that adds a `nodes` (or `heights`) key containing `{unit.floor}` is still rejected with EVL-13, because the walk expands that key.
- **S3** A rule that adds a `nodes` key containing only `{param}` templates evaluates, with the key expanded.

### 4.2 Rule ids

- **S4** A rule id containing `__` is rejected with EVL-12 at that rule (`["rules", i]`, as the id-format error), before any rule applies; the message says it is a limit of this implementation, which the spec does not state.
- **S5** A rule id equal to an earlier rule's id is rejected with EVL-12 at the later rule, with the same note.
- **S9** Created unit types are keyed by the original type and the set of matching rules; when two different keys produce the same id (an original type id that contains `__`, such as `type_1k__b` hit by `c` next to `type_1k` hit by `b` and `c`), evaluation fails with EVL-12 at `["rules"]`, in one building or across buildings.
- **S11** A created id equal to any id in the document scope (units, buildings, building floors, the site, parking, roof faces), not only unit types, is rejected with EVL-12 (SPEC 3.2, `SPEC.md:113`).
- **S6** For a valid rule list, distinct (original type, set of matching rules) pairs never share a created type: over all subsets of a small rule list and original types with and without `__`, each pair either gets its own type or evaluation stops with EVL-12.
- **S7** The divergence entry `evaluate/case-rules-rule_type_id_clash_other_building` and its test still pass; no fixture changes.

### 4.3 Version

- **S8** `package.json` and `package-lock.json` have version 0.1.2, and README says "The version is 0.1.2.".

### 4.4 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/evaluate/rules.ts` (and the export of `KEY_TEMPLATE_FIELDS` from `walk.ts`) |
| Tests | `test/evaluate.rules.test.ts` |
| Version | `package.json`, `package-lock.json`, `README.md` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `685fb8c`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-RF-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 16 `PASS G-MD-*` lines; 25 divergences |
| `G-RF-PR` | the pull request's run | both jobs succeed |
| `G-RF-MAIN` | the push run of `main` after the merge | one run, success |
| `G-RF-NO-SPEC` | `git diff --exit-code 685fb8c -- spec conformance` | no diff |

### 5.2 Tests

Expected codes and paths are written by hand from SPEC.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/evaluate.rules.test.ts` | S1–S7 through `evaluate` | P1-1 |
| `test/readme.test.ts` | S8 (the existing version check) | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `evaluate.rules.test.ts` a key template under an equipment's `mount` | expand every key | P1-1 |
| S2 | boundary | `evaluate.rules.test.ts` a `nodes` key with `{unit.floor}` | expand no key | P1-1 |
| S3 | normal | `evaluate.rules.test.ts` a `nodes` key with `{param}` | expand no key | P1-1 |
| S4 | normal | `evaluate.rules.test.ts` rule id `a__b` | allow `__` | P1-1 |
| S5 | normal | `evaluate.rules.test.ts` two rules `r` | check only `__` | P1-1 |
| S6 | data | `evaluate.rules.test.ts` every subset of rules `a`, `b`, `c`, `ab`, with original types `type_1k` and `type_1k__b` | join with `_` or with nothing | P1-1 |
| S9 | normal | `evaluate.rules.test.ts` the `type_1k__b` case in one building and across two | key created types by the joined id only | P1-1 |
| S10 | boundary | `evaluate.rules.test.ts` `cases` under a text field and under `nodes` | replace the key with `then`/`else` | P1-1 |
| S11 | boundary | `evaluate.rules.test.ts` a unit id and a building id equal to the created id | collect written ids from unit types only | P1-1 |
| S7 | side effects | `G-MD-CONFORMANCE`, `test/divergences.test.ts` | — (no fixture is meant to change) | P1-1 |
| S8 | document | `test/readme.test.ts` | bump only `package.json` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/rules-fixes.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/rules-fixes.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/rules-fixes.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (8): tests added for a roof face id (S11), the `when` of a text field's `cases` (S10), both unit orders (S9), the message of S4 and S5, and `package-lock.json`'s version (S8); each was broken once and failed. Not taken: a unit that uses another building's unit type makes `build` throw a TypeError (`src/core/build/unit.ts:127`) — outside this plan, recorded for the next review; the kind of the clashing element in the EVL-12 message.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): the shared type when an original type id contains `__` (S9), ids of other kinds in the scope (S11), the key passed through `cases` (S10), the reproduction of S1, the breakage of S6, the path of S4 and S5, and the reading of SPEC 3.2 (S4 and S5 are this implementation's tightening, R2) were taken. Not taken: differences only in which code an invalid document gets (`repeat` ranges with `{unit.floor}`, an include argument inside equipment) — the documents are rejected either way, and candidate C12 merges the two extractors.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D4 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/rules-fixes.md` is 4 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main rules-fixes` |
| P1-1 | §4 | the tests of §5.2 pass with 0 skipped; `G-RF-ALL`; `G-RF-NO-SPEC`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-RF-PR` |
| P1-3 | Merge into `main`, push | `G-RF-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `src/core/evaluate/rules.ts`, `src/core/evaluate/walk.ts` (export only), `test/evaluate.rules.test.ts`, `package.json`, `package-lock.json`, `README.md` |
| P1-2 | P1-1 | `plans/rules-fixes.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `685fb8c` on `main`; 16 gates pass, 2,369 tests
- Phase gates:
  - P1-G — pull request #4, run `50408614446` on `860036f` (success, both jobs)
- Changed outputs: none
- End: every goal passes on `main` after the merge: 16 gates; 25 divergences; version 0.1.2

---

## 10. Risks

- **R2. A difference from the reference that no fixture records**: the reference accepts a rule id `x__y` that clashes with nothing; this implementation rejects it (S4). There is no fixture for it, so `conformance/divergences.yaml` cannot list it; this risk entry records it.
- **R1. A document in use has a rule id with `__`**: it is now rejected. The spec reserves `__` for the evaluator's ids (3.2), so such a document already relied on an id the spec gives to the evaluator.
