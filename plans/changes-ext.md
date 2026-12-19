# Implementation plan: change targets are never looked up inside ext (changes-ext)

- Created: 2026-12-19
- Target: this repository, branch `changes-ext` from `main` at `a9f2763`. `src/core/changes/apply.ts`
- Ground rules: the maintainer's working rules and the campaign's U1 (a difference from the reference is one divergence entry and one test). Prerequisite goals: the 16 `G-MD-*` gates, the commit-time hooks, CI on pull requests. Candidate C8 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D2, the version), and 2 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: a change document names its target by id (SPEC 7, `SPEC.md:1285`). The lookup walks the whole document, `ext` included, so a table inside `ext` with an `id` key can be removed or replaced as if it were an element, and it can make a real element's address "not unique" (CHG-01). SPEC 11 (`SPEC.md:1603`) says the contents of `ext` are free and the spec's computations do not use them. The lookup must skip `ext`.

### In scope

- `findTarget` (`apply.ts:141`) and every other id lookup of the change application skip `ext` subtrees
- A conformance case and a divergence entry if the reference behaves differently (U1)
- Version 0.1.4

### Out of scope (with reasons)

- **`set` paths that go into `ext`** (`path: ext.acme.x`): `set` addresses a field of a found element, and writing into `ext` through `set` is allowed; only the search for elements skips `ext`

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `changes-ext` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** 0.1.3 → 0.1.4 in `package.json`, `package-lock.json`, and README. (2026-12-18, the campaign: "patch +1".)

### D3. What the search skips [Decided]

- **Decision:** the search for a target or a parent skips the value of every `ext` key, at any depth, and nothing else. (2026-12-19, decided on the recommendation: SPEC 11 puts `ext` outside the spec's model; other fields are the model, and elements live only in them.)

---

## 3. Current state (2026-12-19)

- Campaign reproduction `chg3/apartment.yaml` has `{id: ghost}` in the building's `ext`; validation reports 0 errors. Applying `chg3/ghost.changes.yaml` (`remove target: ghost`) exits 0 and the output has `ext: {}`.
- In `chg2`, a table `{id: room}` inside `ext` makes `type_1k/room` CHG-01 "not unique" (`apply.ts:148` scans every value).
- The parent of `add` (`parent: type_1k/lv`) is found by the same `findTarget`.

---

## 4. Behavior specification

- **S1** `remove`, `replace`, and `set` whose target id exists only inside some `ext` fail with CHG-01 "does not exist", and the document is unchanged.
- **S2** An element whose id also appears as `id` inside an `ext` table (of any element, at any depth) is found as unique, and the change applies to the element.
- **S3** `add` whose `parent` exists only inside `ext` fails with CHG-01.
- **S4** A `set` whose `path` goes into the found element's `ext` still works.
- **S5** If the reference differs on S1–S3, hand-written cases in `conformance/cases/changes.yaml`, their regenerated fixtures, and one divergence entry each record it, with a test that reads each fixture; no existing fixture changes.
- **S6** `package.json`, `package-lock.json`, and README say 0.1.4.

### 4.1 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/changes/apply.ts` |
| Conformance | `conformance/cases/changes.yaml`, new fixtures, `conformance/divergences.yaml` (only if the reference differs) |
| Tests | `test/changes.test.ts`, `test/api.test.ts` (its fixture count, if fixtures are added) |
| Version | `package.json`, `package-lock.json`, `README.md` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `a9f2763`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-CE-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 16 `PASS G-MD-*` lines; divergences 50 plus the entries of S5 |
| `G-CE-PR` | the pull request's run | both jobs succeed |
| `G-CE-MAIN` | the push run of `main` after the merge | one run, success |
| `G-CE-FIXTURES` | `git diff --name-status --diff-filter=M a9f2763 -- conformance/fixtures; git diff --exit-code a9f2763 -- spec` | no modified fixture; no spec diff |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/changes.test.ts` | S1–S4, by hand from SPEC 7 and 11 | P1-1 |
| `test/divergences.test.ts` | S5 | P1-1 |
| `test/readme.test.ts` | S6 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `changes.test.ts` `remove`, `replace`, `set` of `ghost` | scan `ext` | P1-1 |
| S2 | normal | `changes.test.ts` `type_1k/room` with `{id: room}` in an `ext`, at two depths | scan `ext` | P1-1 |
| S3 | boundary | `changes.test.ts` `add` with a parent inside `ext` | skip `ext` for targets only | P1-1 |
| S4 | effects not wanted | `changes.test.ts` `set path: ext.acme.x` | refuse paths into `ext` | P1-1 |
| S5 | data | `test/divergences.test.ts`, `G-MD-CONFORMANCE` | drop an entry | P1-1 |
| S6 | document | `test/readme.test.ts` | bump only `package.json` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/changes-ext.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/changes-ext.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/changes-ext.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the independent audit that were not taken, and why: none yet.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D3 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/changes-ext.md` is 3 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main changes-ext` |
| P1-1 | §4 | the tests pass with 0 skipped; `G-CE-ALL`; `G-CE-FIXTURES`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-CE-PR` |
| P1-3 | Merge into `main`, push | `G-CE-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.1 |
| P1-2 | P1-1 | `plans/changes-ext.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `a9f2763` on `main`; 16 gates pass; 50 divergences

---

## 10. Risks

- **R1. A document relies on targeting inside `ext`**: such a change now fails with CHG-01, as SPEC 11 implies; the failure names the target.
