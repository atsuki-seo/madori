# Implementation plan: read YAML numbers exactly from their text (exact-literals)

- Created: 2026-12-19
- Target: this repository, branch `exact-literals` from `main` at `bb9a675`. `src/core/evaluate/load.ts`, `src/core/num/`
- Ground rules: the maintainer's working rules and the campaign's U1 (a difference from the reference is one divergence entry and one test) and U5 (exact computation). Prerequisite goals: the 16 `G-MD-*` gates, the commit-time hooks, CI on pull requests, and the limits of `plans/api-errors.md`. Candidate C10 of the maintainer's structure-review campaign, which fixed the design beforehand (D3); it revises D7 of `plans/ts-conformant-impl.md`

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 2 decisions came from the campaign's "decide beforehand" (D2, D3), and 3 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: SPEC 5.2 (`SPEC.md:992`) says numbers are rationals, and 3.1 (`SPEC.md:107`) that a document is YAML 1.2 read as the same data as JSON. Today a YAML decimal goes through a JavaScript double before it becomes a rational (`plans/ts-conformant-impl.md` D7, which followed the reference's `Fraction(repr(v))`), so long decimals are rounded: `12345678901234567890.5` becomes `12345678901234567000`, and evaluating an output again changes it (`12345678901234567.89` → `12345678901234568`), against SPEC 6.4's idempotence (`SPEC.md:1259`). Read every YAML number straight from its text into a rational.

### In scope

- One reader of YAML scalars (`src/core/evaluate/load.ts`, used for documents, libraries, change documents, bases, `--param` values, and the CLI's `validate` and `build`) turns integer and decimal literals into exact rationals from their source text
- A bound on decimal exponents, so `1e100000000` cannot hang the reader (D5)
- Conformance cases and divergence entries for the fixtures where the reference rounds (U1)
- Version 0.1.6

### Out of scope (with reasons)

- **How integer-valued decimals are written** (`12.0` in the reference, `12` here): the campaign kept `12` (D3); YAML 1.2 and JSON read both as the same number
- **The magnitude limit on numbers**: it stays on numbers that evaluation computes, not on literals (`plans/api-errors.md` D4)

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `exact-literals` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** 0.1.5 → 0.1.6 in `package.json`, `package-lock.json`, and README. (2026-12-18, the campaign: "patch +1".)

### D3. Numbers from their text [Decided]

- **Decision:** a YAML number's literal text becomes the rational it denotes (U1; this revises D7 of `plans/ts-conformant-impl.md`). Fixtures where the reference disagrees go into `conformance/divergences.yaml`. An integer-valued decimal is written as `12`, as today. (2026-12-18, decided by the maintainer in the campaign.)

### D4. Which literals [Decided]

- **Decision:** the YAML 1.2 core schema's integer and float forms (decimal, with optional sign, fraction, and exponent; `0o` and `0x` integers), read by the `yaml` package's resolution as today, but valued from the source text: `0.1` is 1/10, `1e3` is 1000, `1.5e-3` is 3/2000, `-0.0` is 0. `.inf`, `-.inf`, and `.nan` keep their current handling. (2026-12-19, decided on the recommendation: the forms stay the ones the package already resolves, so nothing that was a string becomes a number.)

### D5. Exponent bound [Decided]

- **Decision:** a decimal literal whose written exponent exceeds 4,000 in absolute value is rejected with EVL-12 as a limit of this implementation (`BEYOND_SPEC`), like the reader's other limits; in a change document it becomes CHG-01 and in its base CHG-04, as the reader's errors do there. The bound is checked before the power is computed. README's limit table lists it. (2026-12-19, decided on the recommendation, revised after the plan audit: 10^4000 has 4,001 digits, under Python's 4,300-digit limit for reading an integer, so a bare power of ten stays readable by the reference; the first draft's 10,000 let a 6-character literal make an output PyYAML refuses. The bound counts the written exponent, so many digits before `e4000` can still pass 4,300 digits, as a long integer literal always could.)
- A long fraction without an exponent is not bounded by the reader; its denominator meets the 65,536-bit limit at the first arithmetic.

---

## 3. Current state (2026-12-19)

- `src/core/evaluate/load.ts` parses with the `yaml` package's `Parser` and `Composer` (`load.ts:64-68`, after `plans/api-errors.md`), with `intAsBigInt` (`load.ts:36`); decimals arrive as JavaScript numbers and become rationals through `String(x)`.
- Campaign reproductions (`trials/2026-12-18-spec/` in the campaign folder): `rt/cottage_bigarea.yaml` (`=1234567890123456789/100`) writes `12345678901234567.89`, which evaluates again to `12345678901234568`; `prec.yaml` turns `12345678901234567890.5` into `12345678901234567000` and `0.30000000000000001` into `0.3`.
- The reference rounds the same way, so no fixture differs today; fixtures whose inputs hold decimals that a double does not hold exactly will start to differ.

---

## 4. Behavior specification

### 4.1 Literals

- **S1** `12345678901234567890.5` reads as 24691357802469135781/2, and `0.30000000000000001` as 30000000000000001/100000000000000000.
- **S2** `0.1` reads as 1/10, `1e3` as 1000, `1.5e-3` as 3/2000, `-0.0` as 0, `+5` as 5, `0o17` as 15, `0x1F` as 31 (the forms the package resolves as numbers).
- **S14** Every YAML 1.2 core float form reads exactly: `.5` 1/2, `5.` 5, `+.5` 1/2, `-.5` -1/2, `+1.5` 3/2, `1E3` 1000, `1e+3` 1000, `5.e3` 5000, `.5e-3` 1/2000, `1.e5` 100000, `00.5` 1/2, `1e00001` 10.
- **S3** A literal that YAML 1.2 reads as a string stays a string: `1_000`, `0b101`, `1:30` (with a `%YAML 1.1` directive too), quoted `"0.1"` and `'1e400'`, and the multi-line plain scalar `1\n  .5`. A number written as a key stays EVL-12, with the key's text in the message.
- **S4** A written exponent beyond ±4,000 is EVL-12 with the limit note (CHG-01 in a change document, CHG-04 in its base, at `["params", k]` for `--param`); ±4,000 is read, and so is `1e04000`. `1e1000000000` fails with the limit, not a RangeError, and returns at once; `!!float 1e100000000` is the tag's EVL-12.
- **S11** A YAML number equals an expression's number with the same text: with `p: 0.30000000000000001`, `=p == 0.30000000000000001` is true and `=p == 0.3` false, through `--param` too.
- **S12** Values that a double would have made equal no longer are: `--param p=0.10000000000000001` against `choices: [0.1, 0.2]` is EVL-14; `offset_mm: 400.0000000000000001` is SCH-01 in validation; an include's `at: [100.00000000000000001, 0]` is EVL-03.
- **S13** Numbers outside the double range read exactly: `1e400` is 10^400 (SCH-01 in validation outside `ext`, 401 digits inside it), `1e-400` is 1/10^400, `2.5e-324` keeps its value; `.inf` and `.nan` stay EVL-12.
- **S15** A read rational whose numerator and denominator both exceed 2^1024 (`north_deg: 0.333…` with 320 digits) still builds: `build`'s conversions to doubles round exactly (`nearestDouble`), giving the same output as the nearest double, never NaN.
- **S5** The same reading applies to every YAML the core reads and to every conversion of a read value: a document's body, its parameters and their `choices`, `ext`, a library, a change document, its base, a `--param` value, and the CLI's `validate` and `build` input.

### 4.2 Round trip and output

- **S6** Evaluating `rt/cottage_bigarea.yaml`, then evaluating its output again, gives the same document (SPEC 6.4).
- **S7** Every example under `spec/examples/` still evaluates and builds to the same output as before (none of the 1,851 decimals in `spec/` changes in a double), and the determinism gate is unchanged. `G-MD-EXAMPLES` and `G-MD-PYYAML` compare through doubles and so cannot see this change; the tests of §5.2 do.
- **S8** An integer-valued decimal is an integer in the result (`12.0` and `1e3` are `bigint`), written as `12`, and passes integer fields in validation (`offset_mm: 400.0`, `at: [100.0, 0]`, `rotation_deg: 90.0`).

### 4.3 Conformance

- **S9** No existing fixture changes (none of the 82 decimals in the fixtures' inputs changes in a double, counted by the plan audit). Hand-written cases with `d.d` decimals only (other forms differ in PyYAML for other reasons) record the difference from the reference, each with a divergence entry and a test that reads it; `G-MD-CONFORMANCE` reports 66 plus the new entries, with 0 stale.

### 4.4 Version and docs

- **S10** `package.json`, `package-lock.json`, and README say 0.1.6; README's limit table lists the exponent bound; README states that numbers are read exactly from their text.

### 4.5 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/evaluate/load.ts`, `src/core/num/` (a decimal-text parser), `src/core/expr/limits.ts` (the exponent bound) |
| Conformance | `conformance/cases/*.yaml`, new fixtures, `conformance/divergences.yaml` |
| Tests | `test/num.test.ts`, `test/evaluate.test.ts`, `test/limits.test.ts`, `test/api.test.ts` (fixture count) |
| Docs and version | `README.md`, `package.json`, `package-lock.json` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `bb9a675`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-EL-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 16 `PASS G-MD-*` lines; divergences 66 plus the entries of S9, 0 stale |
| `G-EL-PR` | the pull request's run | both jobs succeed |
| `G-EL-MAIN` | the push run of `main` after the merge | one run, success |
| `G-EL-FIXTURES` | `git diff --name-status --diff-filter=M bb9a675 -- conformance/fixtures; git diff --exit-code bb9a675 -- spec` | no modified fixture; no spec diff |
| `G-EL-VERSION` | `grep -c '"version": "0.1.6"' package.json` | 1 |

### 5.2 Tests

Expected rationals are written by hand from the decimal text.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/num.test.ts` | S1–S4 on the reader, and a property: for random decimal strings (seeded), the rational times the power of ten equals the integer built from the digits | P1-1 |
| `test/evaluate.test.ts` | S5 through each entry point, S6, S8 | P1-1 |
| `test/limits.test.ts` | S4 through `evaluate` | P1-1 |
| `test/readme.test.ts` | S10 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `num.test.ts`, `evaluate.test.ts` the two long decimals | convert through `Number` | P1-1 |
| S2 | normal | `num.test.ts` each form | drop the exponent | P1-1 |
| S3 | boundary | `num.test.ts` `1_000`, `0b101`, `1:30` | accept YAML 1.1 forms | P1-1 |
| S4 | boundary | `limits.test.ts` exponent 4,000 and 4,001, both signs, `1e04000`, `1e1000000000`, the change-document and base codes | compute before checking; compare the exponent's text length | P1-1 |
| S5 | real path | `evaluate.test.ts` a long decimal through parameters, `choices`, `ext`, a library, a change document, its base, `--param`, and `validate` | fix only `parseSource`, not `parseSourceText` | P1-1 |
| S6 | real path | `evaluate.test.ts` evaluate twice (the document is embedded in the test) | convert through `Number` | P1-1 |
| S7 | side effects | `G-MD-EXAMPLES`, `G-MD-DETERMINISM` | — (no output is meant to change) | P1-1 |
| S8 | effects not wanted | `evaluate.test.ts` `12.0` and `1e3` are `bigint`; validation passes the integer fields | keep integer-valued decimals as rationals | P1-1 |
| S9 | data | `test/divergences.test.ts`, `G-MD-CONFORMANCE` | drop an entry | P1-1 |
| S11 | normal | `evaluate.test.ts` the comparison, also through `--param` | fix only the YAML side or only the expression side | P1-1 |
| S12 | real path | `evaluate.test.ts` choices, `offset_mm`, `at` | convert through `Number` | P1-1 |
| S13 | boundary | `num.test.ts`, `evaluate.test.ts` `1e400`, `1e-400`, `2.5e-324`, `.inf` | check finiteness of the text's value | P1-1 |
| S14 | boundary | `num.test.ts` each form | read with `decimal.ts`'s pattern | P1-1 |
| S15 | real path | `test/build.test.ts` the long `north_deg` against its nearest double | divide the doubles of numerator and denominator | P1-4 |
| S10 | document | `test/readme.test.ts`, `G-EL-VERSION` | bump only `package.json`; drop the limit row | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/exact-literals.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/exact-literals.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/exact-literals.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (11): a long `north_deg` made `build` return NaN (S15, fixed here, since this plan let a literal reach it; candidate C14 still merges the conversions), two divergence entries named tests that did not exist and passed only because `%s` matched across ` > ` (the match now stays inside one name part, which caught a third wrong name), and S4's order of checking had no timing test (now within 200 ms); the table's S12 row named the wrong file. Not taken: removing the explicit `Rational` cases in `sourceToData` and `sourceToValue` (`load.ts:158,172`), which say what passes through; numeric keys nested inside a key show the rational (`3/2`), and the package compares numeric keys as doubles, both still EVL-12; a message that quotes a very long literal in full.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): the core float forms (S14), equality with expression numbers (S11), choices and validation outcomes that change (S12), numbers outside the double range (S13), the exponent bound's value, code, and order of checking (D5, S4), the integer type of integer-valued decimals (S8), all the read paths (S5), that no fixture changes (S9), string forms and numeric keys (S3), and the embedded round-trip document (S6) were taken. Not taken: `G-MD-EXAMPLES` and `G-MD-PYYAML` compare through doubles (S7 says so; making them exact is beyond this candidate); `build`'s ruleset option converts numbers through doubles, but it is a JavaScript object, not YAML.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/exact-literals.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main exact-literals` |
| P1-1 | §4 | the tests pass with 0 skipped; `G-EL-ALL`; `G-EL-FIXTURES`; `G-EL-VERSION`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-4 | The coverage audit's findings: S15 (`build/issues.ts` and `build/ruleset.ts` use `nearestDouble`), two divergence entries that named missing tests and the template match that let them pass, and a timing test for S4 | the tests pass; `G-EL-ALL` |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-EL-PR` |
| P1-3 | Merge into `main`, push | `G-EL-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.5 |
| P1-2 | P1-1 | `plans/exact-literals.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `bb9a675` on `main`; 16 gates pass; 66 divergences
- Phase gates:
  - P1-G — pull request #8, run `50440974987` on `8725164` (success, both jobs)
- End: every goal passes on `main` after the merge: 16 gates; 68 divergences; version 0.1.6
- Changed outputs: no existing fixture or example; 2 hand-written cases added (`evaluate/case-evaluate-decimal_beyond_double`, `changes/case-changes-set_decimal_beyond_double`) with divergence entries (68 in all). `--param` cannot be a fixture (the export records the reference's parsed value), so `test/evaluate.test.ts` checks it

---

## 10. Risks

- **R1. The `yaml` package does not expose a scalar's source text where the numbers are resolved**: `Parser` tokens keep the source, and `Composer` nodes keep `srcToken`; if neither reaches the resolved value, compose with a custom tag for `tag:yaml.org,2002:float` and `int` whose `resolve` gets the source string, as the package's custom tags do.
- **R2. A custom tag hides duplicate numeric keys**: the plan audit saw a custom float tag stop the package's duplicate-key check; S3 keeps numeric keys EVL-12 with their text.
