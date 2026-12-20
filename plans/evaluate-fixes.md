# Implementation plan: fix five evaluation errors (evaluate-fixes)

- Created: 2026-12-19
- Target: this repository, branch `evaluate-fixes` from `main` at `47a8ddc`. `src/core/evaluate/{walk,params,components}.ts`
- Ground rules: the maintainer's working rules and the campaign's standards (U1: the spec governs; a difference from the reference is one line in `conformance/divergences.yaml` and one test). Prerequisite goals: the 16 `G-MD-*` gates, the commit-time hooks, CI on pull requests. Candidate C7 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D2, the version), and 4 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: five places where evaluation disagrees with the spec. (1) A parameter that calls a date function fails with EVL-11 when `as_of` sorts after it, because the evaluation order ignores the implicit reference to `as_of`. (2) Two node-table keys that a template makes equal silently overwrite each other instead of EVL-17. (3) A component parameter or a repeat variable named like a text field (`name`, `line`) keeps `=` text unevaluated. (4) An `include` chosen through a level's `cases` is rejected with EVL-12. (5) A malformed range such as `"1...3"` is EVL-01, where the spec says EVL-06. The reference makes each of the five mistakes too (found by the plan audit), so each fix gets a hand-written conformance case and a divergence entry (U1). The same roots also reach `heights` tables, component parameter defaults, `cases` around `include` at other places, and keys of node and height tables.

### In scope

- `params.ts`: the implicit dependency of the date functions on `as_of`
- `walk.ts`, `components.ts`: EVL-17 for keys a template makes equal; text fields decided by field, not by a variable's name; `cases` resolved before `include` at a level
- `walk.ts` (or the range parser): range format errors are EVL-06
- A conformance case and a divergence entry for each fix where the reference differs, each with a test that reads its fixture
- Version 0.1.3

### Out of scope (with reasons)

- **Merging the rules check's copy of the walk's extraction**: candidate C12
- **The other uses of a key-only text-field test**: the rules check copies it (`rules.ts:31`); C12 merges them, and this plan keeps the copy in step

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `evaluate-fixes` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** 0.1.2 → 0.1.3 in `package.json`, `package-lock.json`, and README. (2026-12-18, the campaign: "patch +1".)

### D3. What counts as a range format error [Decided]

- **Decision:** a range string that is not `start..end` with two ends that parse as expressions (an empty end, a third `.`, an end that does not parse) is EVL-06 at the `repeat` entry, per SPEC 5.6 (`SPEC.md:1093`). An end that parses but fails to evaluate keeps its own code (an unknown name EVL-02, a non-integer EVL-06 as today). (2026-12-19, decided on the recommendation: the spec names the range's form, and the end is part of that form.)
- The reference gives EVL-01 for `"1...3"`, so a hand-written case `repeat_range_three_dots` in `conformance/cases/evaluate.yaml` records it, `conformance/export.py` regenerates the fixture, and `conformance/divergences.yaml` gets one entry naming the test (U1).

### D4. Text fields under variables [Decided]

- **Decision:** whether a value is text is decided by the field it is written in (the walk's key when it walks a document field), never by the name of a component parameter or a repeat variable. (2026-12-19, decided on the recommendation: SPEC 3.5, `SPEC.md:156`, makes text a property of fields; a variable's name is the author's choice.)

### D5. `as_of` [Decided]

- **Decision:** a parameter whose expression calls a date function depends on `as_of` for the evaluation order, as if it named `as_of`; without `as_of` it stays EVL-11. (2026-12-19, decided on the recommendation: SPEC 5.5, `SPEC.md:1076`, orders evaluation by references, and 5.3 makes the date functions read `as_of`.)

---

## 3. Current state (2026-12-19)

Reproductions from the campaign's review (`trials/2026-12-18-spec/` in the campaign folder), re-run on `47a8ddc`:

- `dt/age.yaml` (`age: =years_since("2019-12")`, with `as_of`): EVL-11 at `["params","age"]`; the same document with the parameter named `zage` evaluates. The dependency graph (`params.ts:82`) does not count the date functions' read of `as_of`.
- `nodes_tplclash.yaml` (`p1: [0,0]` and `"p{k}": [5,5]` with `k: 1`): exit 0 with only `p1: [5, 5]`. SPEC.md:1349 (EVL-17) requires node ids made by expansion or inclusion to be distinct.
- `txt/comp_param_name.yaml` and `txt/rep_var_name.yaml`: the output keeps `- =2*m`. `walk.ts:42` decides text fields by the key name, and a component parameter or repeat variable named `name` is walked under that key.
- `cases/level_cases.yaml`: EVL-12 at `[...,"levels",0,"cases",0,"then","include"]`; the same content written directly (`level_plain.yaml`) evaluates. SPEC 5.1's table (`SPEC.md:975-979`) allows `include` in a level, and 6.2 resolves `cases` first.
- `rep/dots3.yaml` (`"1...3"`): EVL-01 at `["listing","remarks",0,"repeat"]` (`".3"` does not parse); the reference gives EVL-01 too.

---

## 4. Behavior specification

### 4.1 Parameters

- **S1** A parameter that calls `years_since` (or any date function) evaluates whatever its name's order relative to `as_of`; `age` and `zage` give the same value.
- **S2** Without `as_of`, such a parameter is still EVL-11.
- **S3** A cycle through the implicit `as_of` dependency (`as_of: =years_since(...)` style) is EVL-04.
- **S16** A component parameter's default that reads another parameter of the same component (including `as_of` through a date function) uses that parameter whatever the declaration order; a cycle is EVL-04.
- **S17** `as_of` follows ordinary scoping (SPEC 5.6, the inner name wins): a repeat variable or a component parameter named `as_of` changes the date functions' reference date, and a library component without its own `as_of` gets EVL-11 from a date function even when the document has one (5.10). Kept as today, pinned by tests.

### 4.2 Node ids

- **S4** Two node-table keys equal after template expansion (`p1` and `p{k}` with `k: 1`) are EVL-17 at the table.
- **S18** The same holds for a `heights` table (a space's ceiling, a roof face): equal keys after expansion are EVL-17, since its keys are node ids.
- **S5** Keys from a `repeat` over the node table, from the array form of nodes, and from component inclusion stay EVL-17 when equal (already so at the start; regression tests); distinct keys still evaluate.

### 4.3 Text fields

- **S6** A component parameter named after a text field (`name`, `line`, …) whose value or default is `=2*m` evaluates to the number.
- **S19** A node id or a `heights` key named after a text field (`nodes: {line: [=2*m, 0]}`, `heights: {name: =m}`) is not a field: its expressions evaluate.
- **S7** A repeat variable named after a text field likewise evaluates.
- **S8** A real text field keeps `=…` as text, inside components and repeats too.
- **S9** The rules check (`rules.ts`) agrees with the walk on S6–S8 (a rule's added content uses the same rule).

### 4.4 Level `cases`

- **S10** `include` inside the branch a level's `cases` chooses is applied as if written in the level; the result equals the plain document's.
- **S11** `include` in a branch that is not chosen has no effect, even if it names a missing component.
- **S21** A node named `ext` in a `nodes` or `heights` table is a node: its expressions evaluate (the `ext` field rule applies only outside id tables), in the walk and in the rules check.
- **S22** An `include` entry's `params` written as a `cases` table is resolved first, like any value (SPEC 6.2).
- **S20** `cases` is resolved first wherever it stands (SPEC 6.2): around a building floor, as the whole value of `levels:` or `floors:`, inside another `cases`, as the value of `include:`, and as an `include` entry; the chosen side's `include` is applied. A `repeat` written in a chosen branch stays EVL-12.

### 4.5 Ranges

- **S12** Both ends are parsed before either is evaluated; `"1...3"`, `"1.."`, `"..3"`, `"1..(2"`, `"=1..3"`, `"1..2..3"`, and `"n..(2"` are EVL-06 at the `repeat` entry.
- **S13** Errors after parsing keep their codes: `"1..n"` with `n` undefined EVL-02, `"1..1/0"` EVL-03, `"1..years_since(\"2020-01\")"` without `as_of` EVL-11, `"1..min()"` EVL-01, `"1..2.5"` EVL-06. The rules check's copy of the range pattern (`rules.ts:32`, `:205`) agrees.
- **S14** Each fix where the reference differs has a hand-written case (`claims` from `plans/ts-conformant-impl.md`), its regenerated fixture, one `conformance/divergences.yaml` entry, and a test that reads the fixture; `G-MD-CONFORMANCE` reports 25 plus the number of new entries.

### 4.6 Version

- **S15** `package.json`, `package-lock.json`, and README say 0.1.3.

### 4.7 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/evaluate/params.ts`, `walk.ts`, `components.ts`, `rules.ts` (S9) |
| Conformance | `conformance/cases/evaluate.yaml` (one case), the regenerated fixture, `conformance/divergences.yaml` (one entry) |
| Tests | `test/evaluate.test.ts`, `test/evaluate.components.test.ts`, `test/evaluate.rules.test.ts`, `test/api.test.ts` (its fixture count) |
| Version | `package.json`, `package-lock.json`, `README.md` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh` (`G-MD-FIXTURES-FRESH` checks the regenerated fixture). `BASE` is `47a8ddc`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-EF-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 16 `PASS G-MD-*` lines; 25 divergences plus the new entries of S14 |
| `G-EF-PR` | the pull request's run | both jobs succeed |
| `G-EF-MAIN` | the push run of `main` after the merge | one run, success |
| `G-EF-SPEC` | `git diff --exit-code 47a8ddc -- spec` | no diff |
| `G-EF-FIXTURES` | `git diff --stat --diff-filter=M 47a8ddc -- conformance/fixtures` | empty: fixtures are only added (one per new case), none changed |

### 5.2 Tests

Expected values are written by hand from SPEC.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/evaluate.test.ts` | S1–S5, S10–S13 | P1-1 |
| `test/evaluate.components.test.ts` | S5 (inclusion), S6, S8 | P1-1 |
| `test/evaluate.rules.test.ts` | S9 | P1-1 |
| `test/divergences.test.ts` | S14 (existing checks) | P1-1 |
| `test/readme.test.ts` | S15 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `evaluate.test.ts` `age` and `zage` | drop the implicit dependency | P1-1 |
| S2 | boundary | `evaluate.test.ts` without `as_of` | use a default date when `as_of` is missing | P1-1 |
| S3 | boundary | `evaluate.test.ts` a cycle through `as_of` | skip the implicit edge in the cycle check | P1-1 |
| S4 | normal | `evaluate.test.ts` `p1` and `p{k}` | let the later key overwrite | P1-1 |
| S5 | real path | `evaluate.test.ts`, `evaluate.components.test.ts` repeat, array form, inclusion (regression; EVL-17 already at the start) | — | P1-1 |
| S6 | normal | `evaluate.components.test.ts` parameter `name` | decide text by key name | P1-1 |
| S7 | normal | `evaluate.test.ts` repeat variable `line` | decide text by key name | P1-1 |
| S8 | effects not wanted | `evaluate.components.test.ts` a text field in a component | evaluate every `=` | P1-1 |
| S9 | real path | `evaluate.rules.test.ts` a rule adding content with such names | keep the rules check's key-name test | P1-1 |
| S10 | normal | `evaluate.test.ts` `level_cases` equals `level_plain` | reject `include` under `cases` | P1-1 |
| S11 | boundary | `evaluate.test.ts` a missing component in the branch not chosen | expand every branch | P1-1 |
| S12 | boundary | `evaluate.test.ts` four malformed ranges | keep EVL-01 | P1-1 |
| S13 | boundary | `evaluate.test.ts` the five codes after parsing | map every error except EVL-02 to EVL-06 | P1-1 |
| S14 | data | `test/divergences.test.ts`, `G-MD-CONFORMANCE` | drop the entry | P1-1 |
| S16 | normal | `evaluate.components.test.ts` defaults in both orders, a cycle | evaluate defaults in written order | P1-1 |
| S17 | normal | `evaluate.test.ts`, `evaluate.components.test.ts` `as_of` as a repeat variable, a component parameter, inside a library | look the date up in the document's parameters only | P1-1 |
| S18 | normal | `evaluate.test.ts` `heights` with equal keys | check only `nodes` | P1-1 |
| S19 | boundary | `evaluate.test.ts` node id `line`, heights key `name` | exclude only variables | P1-1 |
| S20 | real path | `evaluate.test.ts` the five `cases` placements | resolve `cases` one level deep inside level lists only | P1-1 |
| S21 | boundary | `evaluate.test.ts` `nodes: {ext: [=m, 0]}`, `heights: {ext: =m}` | test `ext` before the id-table check | P1-4 |
| S22 | real path | `evaluate.components.test.ts` `params: {cases: …}` | leave `given` unresolved | P1-4 |
| S15 | document | `test/readme.test.ts` | bump only `package.json` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/evaluate-fixes.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/evaluate-fixes.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/evaluate-fixes.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (16): a node named `ext` that stayed unevaluated (S21), `params` as `cases` (S22), seven paths without a test, one fixture that could not tell the two range orders apart, and two divergence entries' wording were taken in P1-4. Not taken: an unknown key in an `include` entry (`rotaton_deg`) is ignored by both implementations and no rule code covers it — a proposal for the spec, recorded for the next review; a range written as `cases` (SPEC 5.7's value positions are unclear).

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): the reference makes all five mistakes (S14 for each), `heights` (S18), component defaults (S16), `as_of` scoping (S17, kept as today), `cases` around `include` elsewhere (S20), keys of node and height tables (S19), defaults named like text fields (S6), the parse-then-evaluate order of ranges (S12, S13), and the breakages of S2 and S5 were taken. Alternatives recorded for the maintainer:

- D3 could read a range end that does not parse as an expression error (EVL-01), which matches the reference; this plan takes SPEC 5.6's "the range's form" (EVL-06).
- D5 keeps `as_of` scoped like any name; the alternative reads only the document's parameter `as_of` (SPEC 5.3 says "the parameter as_of"), which would let a library see the document's date against 5.10's isolation.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/evaluate-fixes.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main evaluate-fixes` |
| P1-1 | §4 | the tests of §5.2 pass with 0 skipped; `G-EF-ALL`; `G-EF-SPEC`; `G-EF-FIXTURES`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-4 | The coverage audit's findings: S21, S22, and tests for P1-1's decisions and paths that no test held (a `when` in a chosen `include` entry, template and `cases` defaults, `floors:` as a whole `cases`, a depth-limited range end, an unparsable default's path, a non-table level branch, the rules check's id tables); a fixture that tells parse-first from evaluate-first ranges; the wording of two divergence entries | the tests pass; `G-EF-ALL`; the breakages the audit tried now fail the tests |
| P1-G | Pull request | `G-EF-PR` |
| P1-3 | Merge into `main`, push | `G-EF-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.7 |
| P1-2 | P1-1 | `plans/evaluate-fixes.md` |
| P1-4 | P1-2 | as P1-1 |
| P1-G | P1-4 | — |
| P1-3 | P1-G | — |

One task: the five fixes share `walk.ts`.

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `47a8ddc` on `main`; 16 gates pass; 25 divergences
- P1-4 added 5 fixtures and divergence entries (50 in all: `node_named_ext`, `include_params_cases`, `default_template_order`, `default_cases_order`, `floors_value_cases_include`) and changed 3 fixtures added in P1-1 (the `zz..(2` range, and two case titles); `src/core/evaluate/seam.ts`'s `Expansion` gained `resolve` so components can resolve `cases` (candidate C11 revisits the seam)
- Phase gates:
  - P1-G — pull request #5, run `50415440284` on `05df813` (success, both jobs)
- End: every goal passes on `main` after the merge: 16 gates, 2,528 tests; 50 divergences; version 0.1.3
- Changed outputs: 20 fixtures added (17 cases in `conformance/cases/evaluate.yaml`, 3 in `components.yaml`), none changed; 20 divergence entries added (45 in all), each a mistake the reference makes: `as_of` order 1, equal keys in `nodes` and `heights` 2, text decided by name 5, `cases` 6, ranges 5, default order 1
- Decided during P1-1 (reversible): a level with both `cases` and `include` is EVL-12 (SPEC 5.7: a `cases` table holds only `cases`); `repeat` or `when` in an `include` entry chosen by `cases` is EVL-12; a range end that hits the implementation's depth limit stays EVL-01. `components.ts` imports `expressionsIn` from `rules.ts`, which makes the file-level cycle components → rules → walk → components (safe at load; candidates C11 and C12 remove it)

---

## 10. Risks

- **R1. The fixture export changes other fixtures**: `G-EF-FIXTURES` allows only added files; any other change means the export is not deterministic or the reference moved, and stops the task.
